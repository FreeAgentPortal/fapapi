import { NextFunction, Response } from 'express';
import TeamModel from '../../profiles/team/model/TeamModel';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { ConversationHandler } from '../handlers/Conversation.handler';
import error from '../../../middleware/error';
import { CRUDService } from '../../../utils/baseCRUD';
import { ConversationCrudHandler } from '../handlers/ConversationCrud.handler';
import { eventBus } from '../../../lib/eventBus';
import { AgentConversationService } from './AgentConversation.service';
import { RepresentativeConversationService } from './RepresentativeConversation.service';
import { changeConversationState } from './ConversationState.service';
import { messageBody } from '../utils/messageBody';

export class ConversationService extends CRUDService {
  constructor(private readonly conversationHandler: ConversationHandler = new ConversationHandler()) {
    super(ConversationCrudHandler);
    this.requiresAuth = {
      startConversation: true,
      sendMessage: true,
      getConversations: true,
      removeMessage: true,
    };
    this.queryKeys = ['participants.team', 'participants.athlete'];
  }

  public checkTeamInbox = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const teamId = req.user.profileRefs?.team;
    const service = req.headers['x-service-name'];
    // Inbox reads select a role. The shared read-receipt endpoint has no role parameter.
    const asTeam = req.query.role === 'team' || service === 'team' || !service;
    if (asTeam && teamId && await TeamModel.exists({ _id: teamId, isTestAccount: true })) {
      return res.status(403).json({ message: 'Messaging is disabled for test teams.' });
    }
    next();
  });

  public startConversation = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      if (req.body.representativeId !== undefined) {
        const role = req.query.role;
        if (role !== 'team' && role !== 'agent') return res.status(400).json({ message: 'Only teams and agents can contact representatives.' });
        const senderId = req.user.profileRefs[role];
        if (!senderId) return res.status(403).json({ message: 'A sender profile is required.' });
        const result = await new RepresentativeConversationService().start(String(senderId), role, req.body);
        if (result.newMessage) eventBus.publish('conversation.message', { message: result.newMessage });
        return res.status(result.existing ? 200 : 201).json({ success: true, payload: result.conversation, existing: result.existing });
      }
      if (req.query.role === 'agent') {
        const agentId = req.user.profileRefs.agent;
        if (!agentId) return res.status(403).json({ message: 'An agent profile is required.' });
        const result = await new AgentConversationService().start(String(agentId), req.body);
        // The legacy conversation.started event sends a team-specific welcome.
        // Agent-initiated threads use the role-aware new-message notification.
        if (result.newMessage) eventBus.publish('conversation.message', { message: result.newMessage });
        return res.status(result.existing ? 200 : 201).json({ success: true, payload: result.conversation, existing: result.existing });
      }
      if (req.query.role && req.query.role !== 'team') return res.status(400).json({ message: 'Only teams and agents can start conversations.' });
      const { athleteId, message } = req.body;
      if (!req.user.profileRefs.team) return res.status(403).json({ message: 'A team profile is required.' });
      if (typeof athleteId !== 'string' || typeof message !== 'string' || !message.trim()) return res.status(400).json({ message: 'An athlete and initial message are required.' });
      const teamId = req.user.profileRefs['team'] as any;
      const userId = req.user._id;

      const { conversation, newMessage } = await this.conversationHandler.startConversation(
        teamId, athleteId, userId, messageBody(message, req.body.format), req.body.directOnly === true
      );

      eventBus.publish('conversation.started', { conversation: conversation });
      eventBus.publish('conversation.message', { message: newMessage });

      return res.status(201).json({ success: true, payload: conversation });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public manageConversation = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    try {
      const role = req.query.role;
      if (role !== 'team' && role !== 'agent') return res.status(403).json({ message: 'Only teams and agents can manage conversations.' });
      const profile = req.user.profileRefs[role];
      if (!profile) return res.status(403).json({ message: 'A participant profile is required.' });
      const payload = await changeConversationState(req.params.conversationId, role, String(profile), req.body?.action);
      return res.json({ success: true, payload });
    } catch (err) {
      return error(err, req, res);
    }
  });

  public sendMessage = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const { conversationId } = req.params;
      const { message } = req.body;
      const userId = req.user._id;
      const profileId = req.user.profileRefs[req.query.role as string];
      const role = req.query.role as 'team' | 'athlete' | 'agent';

      if (!conversationId || typeof message !== 'string' || !message.trim() || !userId || !profileId || !['team', 'athlete', 'agent'].includes(role)) {
        return res.status(400).json({ message: 'Missing required fields' });
      }

      const sentMessage = await this.conversationHandler.sendMessage(conversationId, userId, String(profileId), role, messageBody(message, req.body.format));
 
      eventBus.publish('conversation.message', { message: sentMessage });

      return res.status(201).json({ success: true, payload: sentMessage });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public getConversations = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const userId = req.user._id;
      const profileId = req.user.profileRefs[req.query.role as string];
      const role = req.query.role as 'team' | 'athlete' | 'agent';

      if (!userId || !profileId || !['team', 'athlete', 'agent'].includes(role)) {
        return res.status(400).json({ message: 'Missing required fields' });
      }

      const conversations = await this.conversationHandler.getConversationsForUser(userId, profileId, role, req.query.history === 'true');
      return res.status(200).json({ success: true, payload: conversations });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public getUnreadConversationCount = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const role = req.query.role;
      if (role !== 'team' && role !== 'athlete' && role !== 'agent') {
        return res.status(400).json({ message: 'role must be team, athlete, or agent' });
      }

      const profileId = req.user.profileRefs[role];
      if (!profileId) {
        return res.status(403).json({ message: `Authenticated user does not have a ${role} profile.` });
      }

      const unreadConversationCount = await this.conversationHandler.getUnreadConversationCount(profileId, role);
      return res.status(200).json({ success: true, payload: { count: unreadConversationCount } });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public getConversation = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const { conversationId } = req.params;

      const role = req.query.role;
      if (role !== 'team' && role !== 'agent' && role !== 'athlete') return res.status(400).json({ message: 'Invalid role.' });
      const profileId = req.user.profileRefs[role];
      if (!conversationId || !profileId) {
        return res.status(400).json({ message: 'Missing required fields' });
      }

      const response = await this.conversationHandler.getConversation(conversationId, role, profileId, req.imposter?.teamId);
      return res.status(200).json({ success: true, payload: { ...response, viewerProfileId: String(profileId) } });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public removeMessage = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const { id } = req.params;
      await this.handler.archiveMessage(id, req.query.messageId as string);
      return res.status(200).json({ success: true, message: 'Message archived successfully' });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });
}

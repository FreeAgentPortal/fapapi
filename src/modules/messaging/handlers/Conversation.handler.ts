import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { adminVisible, ConversationModel, IConversation, openThread } from '../models/Conversation';
import { MessageModel, IMessage } from '../models/Message';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { Types } from 'mongoose';
import TeamModel from '../../profiles/team/model/TeamModel';
import { AgentProfileModel } from '../../profiles/agent/model/AgentProfile';
import logger from '../../../utils/logger';
import { getAthleteRepresentative } from '../utils/athleteRepresentation';
import { messageBody, MessageBody } from '../utils/messageBody';
import { ConversationRole, participantFilter, teamAthleteKey } from '../services/ConversationState.service';

type ConversationListMessage = Pick<IMessage, 'receiver' | 'read' | 'status'>;

type ConversationListItem = Record<string, any> & {
  lastMessage?: ConversationListMessage | null;
  hasUnreadMessages: boolean;
};

export class ConversationHandler {
  async startConversation(teamId: string, athleteId: string, userId: string, initialMessage: string | MessageBody, directOnly = false) {
    logger.debug({ teamId, athleteId, userId }, 'startConversation: initiated');

    const team = await TeamModel.findById(teamId);
    if (!team) {
      logger.debug({ teamId }, 'startConversation: team not found');
      throw new ErrorUtil('Team profile not found', 404);
    }
    if (team.isTestAccount) throw new ErrorUtil('Messaging is disabled for test teams.', 403);
    logger.debug({ teamId }, 'startConversation: team found');

    const athlete = await AthleteModel.findById(athleteId);
    if (!athlete || athlete.isActive === false) {
      logger.debug({ athleteId }, 'startConversation: athlete not found');
      throw new ErrorUtil('Athlete profile not found', 404);
    }
    logger.debug({ athleteId }, 'startConversation: athlete found');

    const representative = getAthleteRepresentative(athlete.agent);
    if (directOnly && (!athlete.userId || representative)) {
      throw new ErrorUtil('Direct messaging is no longer available. Review the athlete profile before sending.', 409);
    }
    if (representative && (representative.status !== 'active' || !representative.profile)) {
      throw new ErrorUtil('This athlete has an external representative. Contact their representative directly.', 403);
    }
    const activeAgentProfileId = athlete.agent?.status === 'active' && athlete.agent?.profile ? athlete.agent.profile.toString() : null;
    logger.debug({ athleteId, activeAgentProfileId }, 'startConversation: resolved active agent');

    const existingConversationFilter: Record<string, any> = {
      ...openThread,
      'participants.team': teamId,
      'participants.athlete': athleteId,
    };
    if (activeAgentProfileId) {
      existingConversationFilter['participants.agent'] = activeAgentProfileId;
    } else {
      existingConversationFilter['participants.agent'] = { $exists: false };
    }
    logger.debug({ existingConversationFilter }, 'startConversation: querying for existing conversation');

    let conversation = await ConversationModel.findOne(existingConversationFilter);

    if (conversation) {
      logger.debug({ conversationId: conversation._id }, 'startConversation: conversation already exists');
      throw new ErrorUtil('Conversation already exists', 400);
    }
    logger.debug({ teamId, athleteId }, 'startConversation: no existing conversation found, creating new');

    const agent = activeAgentProfileId ? await AgentProfileModel.findById(activeAgentProfileId) : null;
    logger.debug({ activeAgentProfileId, agentFound: !!agent }, 'startConversation: agent lookup result');
    if (activeAgentProfileId && (!agent || agent.isActive === false)) {
      throw new ErrorUtil('Representative profile unavailable. Review the athlete’s representative details.', 403);
    }

    conversation = new ConversationModel({
      directKey: teamAthleteKey(teamId, athleteId, activeAgentProfileId),
      participants: {
        team: teamId,
        athlete: athleteId,
        ...(agent ? { agent: agent._id } : {}),
      },
      messages: [],
    });

    const receiverRole: ConversationRole = agent ? 'agent' : 'athlete';
    const receiverProfile = agent ? agent._id : conversation.participants.athlete;
    logger.debug({ receiverRole, receiverProfile }, 'startConversation: resolved receiver for initial message');

    const newMessage = new MessageModel({
      conversation: conversation._id,
      sender: {
        profile: teamId,
        role: 'team',
      },
      receiver: {
        profile: receiverProfile,
        role: receiverRole,
      },
      ...(typeof initialMessage === 'string' ? messageBody(initialMessage) : initialMessage),
    });

    conversation.messages.push(newMessage._id as Types.ObjectId);
    conversation.lastMessage = newMessage._id as any;
    await ConversationModel.db.transaction(async session => {
      await conversation.save({ session });
      await newMessage.save({ session });
    });
    logger.debug({ conversationId: conversation._id }, 'startConversation: conversation saved');

    return { conversation, newMessage };
  }

  async sendMessage(conversationId: string, senderId: string, senderProfileId: string, senderRole: ConversationRole, content: string | MessageBody, outer?: import('mongoose').ClientSession): Promise<IMessage> {
    logger.debug({ conversationId, senderId, senderProfileId, senderRole }, 'sendMessage: initiated');

    const scope = { _id: conversationId, ...participantFilter(senderRole, senderProfileId) };
    const conversation = await ConversationModel.findOne(scope);
    if (!conversation) {
      logger.debug({ conversationId }, 'sendMessage: conversation not found');
      throw new ErrorUtil('Conversation not found', 404);
    }
    logger.debug({ conversationId }, 'sendMessage: conversation found');

    if (conversation.status !== 'active' || conversation.inboxState !== 'open') throw new ErrorUtil('This conversation is read-only.', 403);
    const athlete = conversation.participants.athlete ? await AthleteModel.findById(conversation.participants.athlete).lean() : null;
    if (conversation.participants.athlete && (!athlete || athlete.isActive === false)) throw new ErrorUtil('Conversation unavailable.', 403);
    const athleteHasActiveAgent = !!athlete?.agent?.profile && athlete?.agent?.status === 'active';
    logger.debug({ athleteId: conversation.participants.athlete, athleteHasActiveAgent }, 'sendMessage: athlete agent status resolved');

    logger.debug({ conversationId, senderProfileId, senderRole }, 'sendMessage: asserting sender authorization');
    this.assertAuthorizedSender(conversation, senderProfileId, senderRole);
    const teamId = conversation.participants.team;
    if (teamId && await TeamModel.exists({ _id: teamId, isTestAccount: true })) {
      throw new ErrorUtil('Messaging is disabled for test teams.', 403);
    }
    if (conversation.participants.team && conversation.participants.athlete && conversation.participants.agent &&
        (!athleteHasActiveAgent || String(athlete?.agent?.profile) !== String(conversation.participants.agent))) {
      throw new ErrorUtil('The representative for this athlete has changed. Start a new conversation with the current representative.', 403);
    }
    logger.debug({ senderProfileId, senderRole }, 'sendMessage: sender authorized');

    const representative = getAthleteRepresentative(athlete?.agent);
    const communicatingThroughRepresentative = representative?.status === 'active' && !!representative.profile &&
      (senderRole === 'agent' ? String(representative.profile) === senderProfileId : String(representative.profile) === String(conversation.participants.agent));
    if ((senderRole === 'team' || senderRole === 'agent') && representative && !communicatingThroughRepresentative) {
      throw new ErrorUtil('This athlete is represented. Contact their representative instead.', 403);
    }

    if (senderRole === 'team' && athleteHasActiveAgent && !conversation.participants.agent) {
      logger.debug({ conversationId, senderRole, athleteHasActiveAgent }, 'sendMessage: team blocked — athlete has active agent not on conversation');
      throw new ErrorUtil('This athlete is represented by an agent. Start or continue the conversation with the agent instead.', 400);
    }

    if (senderRole === 'athlete' && conversation.participants.team && (conversation.participants.agent || athleteHasActiveAgent)) {
      logger.debug({ conversationId, senderRole, athleteHasActiveAgent }, 'sendMessage: athlete blocked — active representation in place');
      throw new ErrorUtil('Teams must communicate with the athlete agent while representation is active.', 400);
    }

    const receiver = this.resolveReceiver(conversation, senderRole, senderProfileId);
    logger.debug({ receiver }, 'sendMessage: receiver resolved');

    const message = new MessageModel({
      conversation: conversationId,
      sender: {
        profile: senderProfileId,
        role: senderRole,
      },
      receiver,
      ...(typeof content === 'string' ? messageBody(content) : content),
    });

    // The state can change during the profile checks above. Claim the still-open
    // thread and insert the message together, before publishing notifications.
    const persist = async (session: import('mongoose').ClientSession) => {
      const result = await ConversationModel.updateOne(
        { ...scope, ...adminVisible, ...openThread },
        { $push: { messages: message._id }, $set: { lastMessage: message._id } },
        { session }
      );
      if (!result.matchedCount) throw new ErrorUtil('This conversation is read-only.', 403);
      await message.save({ session });
    };
    if (outer) await persist(outer);
    else await ConversationModel.db.transaction(persist);
    logger.debug({ conversationId }, 'sendMessage: conversation updated with new message');

    return message;
  }

  async getConversationsForUser(userId: string, profileId: string, role: ConversationRole, includeHistory = false): Promise<ConversationListItem[]> {
    logger.debug({ userId, profileId, role }, 'getConversationsForUser: initiated');

    // Profile contact buttons use the default (open only). The inbox opts in
    // to history so a previous thread never intercepts a fresh start.
    const query = ConversationModel.find({
      ...participantFilter(role, profileId), ...adminVisible, ...(includeHistory ? {} : openThread),
    }).select('participants inboxState status createdAt updatedAt lastMessage')
      .populate({ path: 'lastMessage', match: adminVisible, select: '-moderationActions -richContent' });
    if (role !== 'team') query.populate('participants.team', 'name logos');
    // The inbox menu uses the same representation check as the thread before offering Reopen.
    if (role !== 'athlete') query.populate('participants.athlete', role === 'agent' || includeHistory ? 'fullName profileImageUrl agent' : 'fullName profileImageUrl');
    if (role === 'agent') query.populate('participants.agents', 'displayName agencyName avatarUrl');
    else query.populate('participants.agent', role === 'team' ? 'displayName agencyName email contactNumber' : 'displayName agencyName avatarUrl');
    const conversations: Record<string, any>[] = await query.lean();

    // The latest message may be outgoing or read while an older incoming message
    // is still unread. Use the same message filter as the navigation badge.
    const unreadConversationIds = conversations.length
      ? await this.getUnreadConversationIds(profileId, role, conversations.map((conversation) => conversation._id))
      : [];
    const unreadIds = new Set(unreadConversationIds.map(String));

    await this.inflateSenderProfiles(conversations);

    return conversations.map((conversation) => ({
      ...conversation,
      viewerProfileId: String(profileId),
      hasUnreadMessages: (conversation.inboxState ?? 'open') === 'open' && unreadIds.has(String(conversation._id)),
    }));
  }

  async getUnreadConversationCount(profileId: string, role: ConversationRole): Promise<number> {
    const unreadConversationIds = await this.getUnreadConversationIds(profileId, role);

    if (unreadConversationIds.length === 0) {
      return 0;
    }

    return await ConversationModel.countDocuments({
      _id: { $in: unreadConversationIds },
      ...participantFilter(role, profileId), ...adminVisible, ...openThread,
    });
  }

  private async getUnreadConversationIds(profileId: string, role: ConversationRole, conversationIds?: Types.ObjectId[]) {
    return await MessageModel.distinct('conversation', {
      'receiver.profile': profileId,
      'receiver.role': role,
      read: false,
      status: 'active',
      ...(conversationIds && { conversation: { $in: conversationIds } }),
    });
  }

  async getConversation(conversationId: string, role: ConversationRole, profileId: string, teamId?: string) {
    logger.debug({ conversationId }, 'getConversation: initiated');

    const conversation = await ConversationModel.findOne({
      _id: conversationId, ...participantFilter(role, profileId), ...adminVisible,
      ...(teamId && { 'participants.team': teamId }),
    })
      .select('participants inboxState status createdAt updatedAt')
      .populate('participants.athlete', 'fullName profileImageUrl agent')
      .populate('participants.team', 'name logos')
      .populate('participants.agent', 'displayName agencyName email contactNumber')
      .populate('participants.agents', 'displayName agencyName avatarUrl')
      .lean();
    if (!conversation) {
      logger.debug({ conversationId }, 'getConversation: conversation not found');
      throw new ErrorUtil('Conversation not found', 404);
    }

    // Messages can persist even when the conversation's reference list is incomplete.
    const messages = await MessageModel.find({ conversation: conversation._id, ...adminVisible })
      .select('-moderationActions')
      .sort({ createdAt: 1, _id: 1 })
      .lean();

    logger.debug({ conversationId, messageCount: messages.length }, 'getConversation: conversation retrieved');
    return { ...conversation, messages };
  }

  private resolveReceiver(conversation: IConversation, senderRole: ConversationRole, senderProfileId: string): { profile: Types.ObjectId; role: ConversationRole } {
    const { team, athlete, agent, agents } = conversation.participants;
    if (senderRole === 'agent' && agents?.length) {
      const recipient = agents.find(id => String(id) !== senderProfileId);
      if (recipient) return { profile: recipient, role: 'agent' };
    }
    if (senderRole === 'team' && agent) return { profile: agent, role: 'agent' };
    if (senderRole === 'team' && athlete) return { profile: athlete, role: 'athlete' };
    if (senderRole === 'agent' && team) return { profile: team, role: 'team' };
    if (senderRole === 'agent' && athlete) return { profile: athlete, role: 'athlete' };
    if (senderRole === 'athlete' && !team && agent) return { profile: agent, role: 'agent' };
    if (senderRole === 'athlete' && team) return { profile: team, role: 'team' };
    throw new ErrorUtil('Conversation recipient unavailable.', 400);
  }

  /**
   * Batch-inflates lastMessage.sender for a list of conversations.
   * Attaches { _id, name } to sender.senderProfile for each conversation
   * that has a populated lastMessage with a resolvable sender role.
   */
  private async inflateSenderProfiles(conversations: Record<string, any>[]): Promise<void> {
    // Collect sender IDs grouped by role
    const sendersByRole = new Map<string, Set<string>>();

    for (const conv of conversations) {
      const sender = conv.lastMessage?.sender;
      if (!sender?.profile || !sender?.role) continue;

      if (!sendersByRole.has(sender.role)) {
        sendersByRole.set(sender.role, new Set());
      }
      sendersByRole.get(sender.role)!.add(sender.profile.toString());
    }

    // Batch fetch names per role and build a keyed lookup map
    const profileNameMap = new Map<string, string>();

    for (const [role, ids] of sendersByRole) {
      const idArray = Array.from(ids);

      try {
        if (role === 'athlete') {
          const profiles = await AthleteModel.find({ _id: { $in: idArray } }, { _id: 1, fullName: 1 }).lean();
          for (const p of profiles as any[]) {
            profileNameMap.set(`athlete:${p._id.toString()}`, p.fullName ?? null);
          }
        } else if (role === 'team') {
          const profiles = await TeamModel.find({ _id: { $in: idArray } }, { _id: 1, name: 1 }).lean();
          for (const p of profiles as any[]) {
            profileNameMap.set(`team:${p._id.toString()}`, p.name ?? null);
          }
        } else if (role === 'agent') {
          const profiles = await AgentProfileModel.find({ _id: { $in: idArray } }, { _id: 1, displayName: 1, agencyName: 1 }).lean();
          for (const p of profiles as any[]) {
            profileNameMap.set(`agent:${p._id.toString()}`, p.displayName || p.agencyName || null);
          }
        }
      } catch (error) {
        logger.error({ err: error, role }, '[ConversationHandler] Failed to inflate sender profiles for role.');
      }
    }

    // Attach resolved name to each sender
    for (const conv of conversations) {
      const sender = conv.lastMessage?.sender;
      if (!sender?.profile || !sender?.role) continue;

      const key = `${sender.role}:${sender.profile.toString()}`;
      const name = profileNameMap.get(key);
      if (name !== undefined) {
        sender.senderProfile = { _id: sender.profile, name };
      }
    }
  }

  private assertAuthorizedSender(conversation: IConversation, senderProfileId: string, senderRole: ConversationRole): void {
    if (senderRole === 'agent' && conversation.participants.agents?.some(id => String(id) === senderProfileId)) return;
    const participant = conversation.participants[senderRole];
    if (!participant || participant.toString() !== senderProfileId.toString()) {
      throw new ErrorUtil('Unauthorized to participate in this conversation.', 403);
    }
  }
}

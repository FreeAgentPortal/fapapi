import { Types } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { adminVisible, ConversationModel, IConversation, InboxState, openThread } from '../models/Conversation';

export type ConversationRole = 'team' | 'agent' | 'athlete';

export function participantFilter(role: ConversationRole, profileId: string) {
  if (role === 'agent') return { $or: [{ 'participants.agent': profileId }, { 'participants.agents': profileId }] };
  if (role === 'team') return { 'participants.team': profileId };
  // A represented athlete is the subject of a team/agent thread, not a reader.
  if (role === 'athlete') return {
    'participants.athlete': profileId,
    $or: [{ 'participants.agent': { $exists: false } }, { 'participants.team': { $exists: false } }],
  };
  throw new ErrorUtil('Invalid conversation role.', 403);
}

export function teamAthleteKey(team: string, athlete: string, agent?: string | null) {
  return ['team', String(team).toLowerCase(), 'athlete', String(athlete).toLowerCase(), agent || 'direct'].join(':');
}

function reopenKey({ team, athlete, agent, agents }: IConversation['participants']) {
  if (team && athlete) return teamAthleteKey(String(team), String(athlete), agent?.toString());
  if (agents?.length === 2) return 'agent:' + agents.map(String).sort().join(':agent:');
  if (agent && team) return 'agent:' + agent + ':team:' + team;
  if (agent && athlete) return 'agent:' + agent + ':athlete:' + athlete;
  throw new ErrorUtil('Conversation participants unavailable.', 409);
}

export async function changeConversationState(id: string, role: 'team' | 'agent', profile: string, action: unknown) {
  if (role !== 'team' && role !== 'agent') throw new ErrorUtil('Only teams and agents can manage conversations.', 403);
  if (!Types.ObjectId.isValid(id)) throw new ErrorUtil('Invalid conversation.', 400);
  const scope = { _id: id, ...participantFilter(role, profile), ...adminVisible };
  const conversation = await ConversationModel.findOne(scope).select('participants inboxState').lean();
  if (!conversation || conversation.inboxState === 'deleted') throw new ErrorUtil('Conversation not found.', 404);

  const current = conversation.inboxState ?? 'open';
  let inboxState: InboxState;
  if (action === 'close' && current === 'open') inboxState = 'closed';
  else if (action === 'archive' && current !== 'archived') inboxState = 'archived';
  else if (action === 'reopen' && current !== 'open') inboxState = 'open';
  else if (action === 'delete') inboxState = 'deleted';
  else throw new ErrorUtil('Invalid action for this conversation.', 400);

  const managedBy = { role, profile };
  // Release the unique key for a fresh conversation. Reclaiming it on
  // reopen also protects against a concurrent start or another reopen.
  const update = inboxState === 'open'
    ? { $set: { inboxState, managedBy, directKey: reopenKey(conversation.participants) } }
    : { $set: { inboxState, managedBy }, $unset: { directKey: 1 } };
  try {
    const result = await ConversationModel.updateOne(
      { ...scope, ...(current === 'open' ? openThread : { inboxState: current }) },
      update, { runValidators: true }
    );
    if (!result.matchedCount) throw new ErrorUtil('Conversation changed. Refresh and try again.', 409);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      throw new ErrorUtil('An open conversation already exists. Close it before reopening this one.', 409);
    }
    throw error;
  }
  return { _id: id, inboxState };
}

import mongoose, { ClientSession, Types } from 'mongoose';
import { ConversationModel } from '../models/Conversation';
import { MessageModel } from '../models/Message';
import { TeamMessageReminderModel } from '../models/TeamMessageReminder';
import { ErrorUtil } from '../../../middleware/ErrorUtil';

// Isolate deleted users' conversations from inbox, unread, notification and moderation queries.
const threads = () => mongoose.connection.collection('deleted_account_conversations');
const messages = () => mongoose.connection.collection('deleted_account_messages');

export async function archiveAthleteThreads(athleteId: Types.ObjectId, session: ClientSession) {
  const conversations = await ConversationModel.collection.find({ 'participants.athlete': athleteId }, { session }).toArray();
  const ids = conversations.map(c => c._id);
  if (ids.length) {
    const archivedAt = new Date();
    await threads().insertMany(conversations.map(c => ({ ...c, archivedAt })), { session });
    await ConversationModel.deleteMany({ _id: { $in: ids } }, { session });
    await TeamMessageReminderModel.deleteMany({
      _id: { $in: ids.map(id => new RegExp('^' + String(id) + ':')) },
    }, { session });
  }
  // Some messages are absent from the parent document's reference list.
  const filter = { $or: [
    { conversation: { $in: ids } }, { 'sender.profile': athleteId }, { 'receiver.profile': athleteId },
  ] };
  const history = await MessageModel.collection.find(filter, { session }).toArray();
  if (history.length) {
    await messages().insertMany(history, { session });
    await MessageModel.deleteMany(filter, { session });
  }
  // Reminder notifications can point to individual messages as well as threads.
  return [...ids, ...history.map(message => message._id)];
}

export async function listArchive(page: number) {
  const [payload, totalCount] = await Promise.all([
    threads().find({}, { projection: { participants: 1, archivedAt: 1, updatedAt: 1 } })
      .sort({ archivedAt: -1, _id: -1 }).skip((page - 1) * 20).limit(20).toArray(),
    threads().countDocuments(),
  ]);
  return { payload, metadata: { totalCount, page, pages: Math.ceil(totalCount / 20) } };
}

export async function readArchive(id: string) {
  if (!Types.ObjectId.isValid(id)) throw new ErrorUtil('Invalid conversation', 400);
  const conversation = new Types.ObjectId(id);
  if (!await threads().findOne({ _id: conversation }, { projection: { _id: 1 } })) {
    throw new ErrorUtil('Archived conversation not found', 404);
  }
  return messages().find({ conversation }, { projection: { sender: 1, content: 1, createdAt: 1 } })
    .sort({ createdAt: 1, _id: 1 }).toArray();
}

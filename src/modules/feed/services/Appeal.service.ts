import mongoose, { isObjectIdOrHexString, Types } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { notifyAppeal } from '../../notification/services/ModerationNotifications.service';
import { ModerationAction } from '../model/ModerationAction.model';
import { PostModel } from '../model/Post.model';
import { PostCommentModel } from '../model/PostInteraction.model';
import { recordDecision } from './ModerationAction.service';
import { originalReports } from '../util/reportLookup';
import { adjustComments } from '../util/moderationTarget';
import type { Moderator } from '../util/moderationPolicy';

const unavailable = () => new ErrorUtil('This decision is no longer available for appeal.', 409);

function mine(authorId: string) {
  return { authorId: new Types.ObjectId(authorId), $or: [{ appealable: true }, { 'appeal.status': { $exists: true } }] };
}

export async function hasAppeals(authorId: string) {
  return !!await ModerationAction.exists(mine(authorId));
}

export async function listAppeals(page: number, authorId?: string, actionId?: unknown) {
  if (!Number.isSafeInteger(page) || page < 1 || (actionId !== undefined && !isObjectIdOrHexString(actionId))) {
    throw new ErrorUtil('Invalid page or decision.', 400);
  }
  const limit = 10;
  const filter = authorId ? {
    ...mine(authorId),
    ...(actionId !== undefined && { _id: new Types.ObjectId(String(actionId)) }),
  } : { 'appeal.status': 'pending' };
  // Never expose staff names, report data or other participants to the author.
  const fields = { action: 1, createdAt: 1, appealable: 1, 'appeal.status': 1, 'appeal.message': 1,
    'appeal.submittedAt': 1, 'appeal.reviewedAt': 1, 'appeal.reply': 1,
    kind: { $cond: ['$commentId', 'comment', 'post'] }, body: { $ifNull: ['$item.body', '$item.content'] },
    publishedAt: '$item.createdAt' };
  const [entries, total] = await Promise.all([
    ModerationAction.aggregate([
      { $match: filter },
      { $sort: authorId ? { createdAt: -1, _id: -1 } : { 'appeal.submittedAt': 1, _id: 1 } },
      { $skip: (page - 1) * limit }, { $limit: limit },
      { $lookup: { from: PostModel.collection.name, localField: 'postId', foreignField: '_id',
        pipeline: [{ $project: { body: 1, createdAt: 1, media: 1 } }], as: 'post' } },
      { $lookup: { from: PostCommentModel.collection.name, localField: 'commentId', foreignField: '_id',
        pipeline: [{ $project: { content: 1, createdAt: 1 } }], as: 'comment' } },
      { $set: { item: { $cond: ['$commentId', { $first: '$comment' }, { $first: '$post' }] } } },
      ...(authorId ? [] : originalReports()),
      { $project: authorId ? fields : { ...fields, postId: 1, commentId: 1, moderatorName: 1, reports: 1, media: '$item.media' } },
    ]),
    ModerationAction.countDocuments(filter),
  ]);
  return { entries, pages: Math.ceil(total / limit), total };
}

export async function submitAppeal(id: string, authorId: string, message: unknown) {
  if (!isObjectIdOrHexString(id) || typeof message !== 'string' || !message.trim() || message.length > 1500) {
    throw new ErrorUtil('Explain your appeal in up to 1,500 characters.', 400);
  }
  const result = await ModerationAction.updateOne({ _id: id, authorId, appealable: true, appeal: { $exists: false } }, {
    $set: { appeal: { status: 'pending', message: message.trim(), submittedAt: new Date() } },
  }, { runValidators: true });
  if (!result.modifiedCount) throw unavailable();
}

export async function reviewAppeal(id: string, status: unknown, reply: unknown, actor: Moderator) {
  if (!isObjectIdOrHexString(id) || (status !== 'accepted' && status !== 'denied')
    || typeof reply !== 'string' || !reply.trim() || reply.length > 500) {
    throw new ErrorUtil('Choose a decision and enter a response of up to 500 characters.', 400);
  }
  await mongoose.connection.transaction(async session => {
    const entry = await ModerationAction.findOneAndUpdate({
      _id: id, appealable: true, 'appeal.status': 'pending', authorId: { $ne: actor.moderatorId },
    }, { $set: {
      appealable: false, 'appeal.status': status, 'appeal.reviewedAt': new Date(),
      'appeal.reviewedBy': actor.moderatorId, 'appeal.reviewerName': actor.moderatorName, 'appeal.reply': reply.trim(),
    } }, { session, runValidators: true });
    if (!entry) throw unavailable();
    const comment = !!entry.commentId;
    const deleted = entry.action === 'delete';
    if (status === 'accepted' && !deleted) {
      const model = comment ? PostCommentModel : PostModel;
      const previousStatus = entry.action === 'limited' ? 'limited' : 'removed';
      const item = await model.findOneAndUpdate({
        _id: entry.commentId ?? entry.postId, userId: String(entry.authorId),
        isDeleted: { $ne: true }, 'moderation.status': previousStatus,
      }, {
        $set: { 'moderation.status': comment ? 'approved' : 'clean',
          [comment ? 'moderation.moderatedAt' : 'moderation.updatedAt']: new Date() },
        $unset: { reportEscalation: 1 },
      }, { session, timestamps: false, runValidators: true });
      if (!item) throw unavailable();
      if (comment) await adjustComments(String(entry.postId), previousStatus, 'approved', session);
      await recordDecision({ postId: entry.postId, commentId: entry.commentId, action: 'clean',
        previousStatus, ...actor }, item, session, true);
    }
    await notifyAppeal(entry, status, session);
  });
}

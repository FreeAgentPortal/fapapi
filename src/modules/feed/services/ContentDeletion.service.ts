import mongoose, { isObjectIdOrHexString } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import Notification from '../../notification/model/Notification';
import { ActivityModel } from '../model/Activity.model';
import { PostModel } from '../model/Post.model';
import { recordDecision, retireDecisions } from './ModerationAction.service';
import { CommentReportModel, PostReportModel } from '../model/PostReport.model';
import { PostCommentModel, PostReactionModel, PostShareModel, PostViewModel } from '../model/PostInteraction.model';
import { postCollection } from '../util/postVisibility';
import { queuePostMedia } from './PostMediaCleanup.service';
import type { Moderator } from '../util/moderationPolicy';
import { adjustComments, parentId } from '../util/moderationTarget';

// Both activity IDs (current clients) and post IDs (legacy records) can own
// interactions. Never follow a client-supplied repostId to delete another post.
export async function deletePost(id: string, scope: object, actor?: Moderator) {
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid post ID.', 400);
  await mongoose.connection.transaction(async session => {
    const post = await PostModel.findOneAndDelete({ _id: id, ...scope }, { session }).select('+activityIds');
    if (!post) throw new ErrorUtil('Post unavailable.', 404);
    await queuePostMedia(post, session);
    const references = { 'object.collection': postCollection, 'object.id': new RegExp('^' + post._id + '$', 'i') };
    const activities = await ActivityModel.distinct('_id', references).session(session);
    const ids = { $in: [post._id, ...activities, ...(post.activityIds ?? [])] };
    const commentIds = await PostCommentModel.distinct('_id', { postId: ids }).session(session);
    await CommentReportModel.deleteMany({ commentId: { $in: commentIds } }, { session });
    if (actor) await recordDecision({ postId: post._id, ...actor, action: 'delete',
      previousStatus: post.moderation?.status }, post, session);
    else await retireDecisions({ postId: id }, session);
    await PostCommentModel.deleteMany({ postId: ids }, { session });
    await PostReportModel.deleteMany({ postId: post._id }, { session });
    await PostReactionModel.deleteMany({ postId: ids }, { session });
    await PostViewModel.deleteMany({ postId: ids }, { session });
    await PostShareModel.deleteMany({ $or: [{ postId: ids }, { repostId: ids }] }, { session });
    await Notification.deleteMany({ entityId: ids, notificationType: { $in: ['post.comment', 'post.reaction'] } }, { session });
    await ActivityModel.deleteMany(references, { session });
  });
}

export async function deleteComment(id: string, scope: object, actor?: Moderator) {
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid comment.', 400);
  await mongoose.connection.transaction(async session => {
    const item = await PostCommentModel.findOneAndDelete({ _id: id, ...scope, isDeleted: false }, { session });
    if (!item) throw new ErrorUtil('Comment unavailable.', 404);
    const postId = await parentId(String(item.postId), session);
    await adjustComments(postId, item.moderation.status, 'removed', session);
    if (actor) await recordDecision({ postId, commentId: id, ...actor, action: 'delete',
      previousStatus: item.moderation.status }, item, session);
    else await retireDecisions({ commentId: id }, session);
    await CommentReportModel.deleteMany({ commentId: item._id }, { session });
    await Notification.deleteMany({ notificationType: 'post.comment', dedupeKey: 'post.comment:' + item._id }, { session });
  });
}

import { isObjectIdOrHexString, type ClientSession } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { ActivityModel } from '../model/Activity.model';
import { PostModel } from '../model/Post.model';
import { PostCommentModel } from '../model/PostInteraction.model';
import { CommentReportModel, PostReportModel } from '../model/PostReport.model';
import { postCollection } from './postVisibility';
import type { Target } from './moderationPolicy';

export function targetModels({ id, comment }: Target) {
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Content unavailable.', 404);
  return comment
    ? { content: PostCommentModel, reports: CommentReportModel, scope: { commentId: id } }
    : { content: PostModel, reports: PostReportModel, scope: { postId: id } };
}

export async function parentId(activityId: string, session: ClientSession) {
  const activity = await ActivityModel.findById(activityId).select('object').session(session);
  return activity && postCollection.test(activity.object.collection) ? activity.object.id : activityId;
}

export async function adjustComments(postId: string, before: string, after: string, session: ClientSession) {
  const listed = (status: string) => ['approved', 'pending'].includes(status);
  const delta = Number(listed(after)) - Number(listed(before));
  if (!delta) return;
  await PostModel.updateOne({ _id: postId, ...(delta < 0 && { 'counts.comments': { $gt: 0 } }) },
    { $inc: { 'counts.comments': delta } }, { session, timestamps: false });
}

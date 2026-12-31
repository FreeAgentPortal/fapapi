import { Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { isObjectIdOrHexString } from 'mongoose';
import { ActivityModel } from '../model/Activity.model';
import { deleteComment, deletePost } from '../services/ContentDeletion.service';
import { authorScope, canManagePosts, moderator } from '../util/postAccess';
import { postCollection } from '../util/postVisibility';

export const adminDelete = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  if (req.params.commentId) await deleteComment(req.params.commentId, {}, moderator(req));
  else await deletePost(req.params.id!, {}, moderator(req));
  return res.json({ success: true });
});

export const ownerDelete = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await deletePost(req.params.id!, authorScope(req));
  return res.json({ success: true });
});

export const deleteActivity = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const id = req.params.id;
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid activity ID.', 400);
  const activity = await ActivityModel.findById(id).select('object actorId');
  if (!activity) throw new ErrorUtil('Activity unavailable.', 404);
  const admin = !req.imposter && req.user?._id && await canManagePosts(String(req.user._id), ['content.delete']);
  if (postCollection.test(activity.object.collection)) {
    await deletePost(activity.object.id, admin ? {} : authorScope(req), admin ? moderator(req) : undefined);
  } else {
    // An event card can be taken down without deleting the event or registrations.
    const teamId = req.imposter?.teamId ?? req.user.profileRefs?.team;
    if (!admin && !(teamId && activity.actorId === 'team:' + teamId)) throw new ErrorUtil('Activity unavailable.', 403);
    await ActivityModel.deleteOne({ _id: id, actorId: activity.actorId, 'object.collection': { $not: postCollection } });
  }
  return res.json({ success: true });
});

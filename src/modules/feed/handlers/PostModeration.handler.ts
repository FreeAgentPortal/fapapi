import { NextFunction, Response } from 'express';
import { isObjectIdOrHexString, Types } from 'mongoose';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { ActivityModel } from '../model/Activity.model';
import { canManagePosts, deletePost, listPosts, moderatePost } from '../services/PostModeration.service';
import { postCollection, visibleActivityStages } from '../util/postVisibility';
import { ActivityInflationHandler } from './ActivityInflation.handler';

export function authorScope(req: AuthenticatedRequest) {
  if (req.imposter) return { 'profile.type': 'team', 'profile.id': req.imposter.teamId };
  if (!req.user?._id) throw new ErrorUtil('Authentication required.', 401);
  return { userId: String(req.user._id) };
}

export const requireModerator = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const allowed = !req.imposter && req.user?._id && await canManagePosts(String(req.user._id),
    req.method === 'DELETE' ? ['content.delete'] : req.method === 'PATCH' ? ['content.moderate'] : ['content.moderate', 'content.delete']);
  if (!allowed) throw new ErrorUtil('Content management permission required.', 403);
  next();
});

export const moderationList = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const page = Number(req.query.page ?? 1);
  const { status = 'all', search = '' } = req.query;
  if (!Number.isSafeInteger(page) || page < 1 || typeof status !== 'string' || typeof search !== 'string' || search.length > 160) {
    throw new ErrorUtil('Invalid search or page.', 400);
  }
  const { posts, metadata } = await listPosts(page, status, search.trim());
  await new ActivityInflationHandler().inflateObjectProfiles(posts);
  return res.json({ success: true, payload: posts, metadata });
});

export const updateModeration = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await moderatePost(req.params.id!, req.body?.status);
  return res.json({ success: true });
});

export const adminDelete = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await deletePost(req.params.id!, {});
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
    await deletePost(activity.object.id, admin ? {} : authorScope(req));
  } else {
    // An event card can be taken down without deleting the event or registrations.
    const teamId = req.imposter?.teamId ?? req.user.profileRefs?.team;
    if (!admin && !(teamId && activity.actorId === 'team:' + teamId)) throw new ErrorUtil('Activity unavailable.', 403);
    await ActivityModel.deleteOne({ _id: id, actorId: activity.actorId, 'object.collection': { $not: postCollection } });
  }
  return res.json({ success: true });
});

export const requireVisibleActivity = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const id = req.params.postId;
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid activity ID.', 400);
  const [activity] = await ActivityModel.aggregate([
    { $match: { _id: new Types.ObjectId(id) } }, ...visibleActivityStages(false),
  ]);
  if (!activity) throw new ErrorUtil('Post unavailable.', 404);
  if (postCollection.test(activity.object.collection)) res.locals.sourcePostId = activity.object.id;
  next();
});

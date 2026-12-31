import { NextFunction, Response } from 'express';
import { isObjectIdOrHexString, Types } from 'mongoose';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { ActivityModel } from '../model/Activity.model';
import { postCollection, visibleActivityStages } from '../util/postVisibility';
import { canManagePosts } from '../util/postAccess';

export const requireModerator = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const allowed = !req.imposter && req.user?._id && await canManagePosts(String(req.user._id),
    req.method === 'DELETE' ? ['content.delete'] : req.method === 'PATCH' ? ['content.moderate'] : ['content.moderate', 'content.delete']);
  if (!allowed) throw new ErrorUtil('Content management permission required.', 403);
  next();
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

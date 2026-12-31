import { Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { submitContentReport } from '../services/PostReport.service';

export const submitReport = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?._id) throw new ErrorUtil('Authentication required.', 401);
  const target = req.params.commentId ? { id: req.params.commentId, comment: true } : { id: res.locals.sourcePostId, comment: false };
  const created = await submitContentReport(target, req.params.postId, String(req.user._id), req.user.profileRefs ?? {},
    req.body?.reason, req.body?.details);
  return res.status(created ? 201 : 200).json({ success: true, created });
});

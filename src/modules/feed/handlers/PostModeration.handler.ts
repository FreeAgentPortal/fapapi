import { Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { countAwaitingReview, listPosts, moderationHistory } from '../services/ModerationQueue.service';
import { decide } from '../services/PostModeration.service';
import { moderator } from '../util/postAccess';
import { ActivityInflationHandler } from './ActivityInflation.handler';

export const pendingModerationCount = asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  const payload = await countAwaitingReview();
  return res.set('Cache-Control', 'private, no-store').json({ success: true, payload });
});

export const moderationList = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const page = Number(req.query.page ?? 1);
  const { status = 'all', search = '' } = req.query;
  if (!Number.isSafeInteger(page) || page < 1 || typeof status !== 'string' || typeof search !== 'string' || search.length > 160) {
    throw new ErrorUtil('Invalid search or page.', 400);
  }
  const kind = req.query.kind ?? 'post';
  if (typeof kind !== 'string') throw new ErrorUtil('Invalid content type.', 400);
  const { posts, metadata } = await listPosts(page, status, search.trim(), kind);
  await new ActivityInflationHandler().inflateObjectProfiles(posts.filter(item => item.kind === 'post'));
  return res.json({ success: true, payload: posts, metadata });
});

export const history = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const payload = await moderationHistory(req.params.id!, Number(req.query.page ?? 1));
  if (payload.post) await new ActivityInflationHandler().inflateObjectProfiles([payload.post]);
  return res.set('Cache-Control', 'private, no-store').json({ success: true, payload });
});

export const markReportsReviewed = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await decide({ id: req.params.id!, comment: false }, 'none', req.body?.reportIds, moderator(req), true);
  return res.json({ success: true });
});

export const updateModeration = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const target = { id: req.params.commentId ?? req.params.id, comment: !!req.params.commentId };
  await decide(target, req.body?.status, req.body?.reportIds ?? [], moderator(req));
  return res.json({ success: true });
});

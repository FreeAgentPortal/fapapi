import { Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { isObjectIdOrHexString } from 'mongoose';
import { hasAppeals, listAppeals, reviewAppeal, submitAppeal } from '../services/Appeal.service';
import { moderator } from '../util/postAccess';

function appellant(req: AuthenticatedRequest) {
  if (req.imposter || !isObjectIdOrHexString(req.user?._id)) throw new ErrorUtil('Personal account required.', 403);
  return String(req.user._id);
}

export const myAppeals = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const payload = req.query.summary === 'true' ? await hasAppeals(appellant(req))
    : await listAppeals(Number(req.query.page ?? 1), appellant(req), req.query.actionId);
  return res.set('Cache-Control', 'private, no-store').json({ success: true, payload });
});

export const appealDecision = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await submitAppeal(req.params.id!, appellant(req), req.body?.message);
  return res.status(201).json({ success: true });
});

export const appealQueue = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const payload = await listAppeals(Number(req.query.page ?? 1));
  return res.set('Cache-Control', 'private, no-store').json({ success: true, payload });
});

export const resolveAppeal = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await reviewAppeal(req.params.id!, req.body?.status, req.body?.reply, moderator(req));
  return res.json({ success: true });
});

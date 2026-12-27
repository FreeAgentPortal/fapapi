import { Response } from 'express';
import { Types } from 'mongoose';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { getPreferences, updatePreferences } from '../services/NotificationPreferences.service';

function owner(req: AuthenticatedRequest) {
  const id = req.user?._id?.toString();
  if (req.imposter || !req.headers.authorization?.startsWith('Bearer ') || !id || !Types.ObjectId.isValid(id)) {
    throw new ErrorUtil('Sign in to manage your notification preferences.', 403);
  }
  return id;
}

export const readPreferences = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, payload: await getPreferences(owner(req)) });
});

export const savePreferences = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, payload: await updatePreferences(owner(req), req.body) });
});

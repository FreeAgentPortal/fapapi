import { NextFunction, Response } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import asyncHandler from '../../../middleware/asyncHandler';
import User from '../model/User';
import { resolveSupport, supportPrefix } from './sessions';

export const supportAccess = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ' + supportPrefix)) return next();
  res.set('Cache-Control', 'private, no-store');
  if (req.headers['x-service-name'] !== 'team') throw new ErrorUtil('Team session required.', 403);
  const context = await resolveSupport(auth.slice(7));
  req.imposter = context;
  const body = req.body ?? {};
  if (Array.isArray(body) || Object.keys(body).some(key => key.includes('.') || key.startsWith('$'))) {
    throw new ErrorUtil('Invalid team request.', 403);
  }
  const owner = await User.findById(context.actorId).select('_id fullName acceptedPolicies isActive').lean();
  if (!owner) throw new ErrorUtil('Session ended.', 401);
  // This projection exists for this request only. Do not mutate a User document.
  req.user = { ...owner, id: context.actorId, role: ['team'], roles: ['team'],
    permissions: ['teams.members'], supportTeamId: context.teamId,
    profileRefs: { team: context.teamId } } as unknown as AuthenticatedRequest['user'];
  next();
});

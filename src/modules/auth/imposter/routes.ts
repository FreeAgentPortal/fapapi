import { ordinaryOnly } from './policy';
import Admin from '../../profiles/admin/model/AdminModel';
import express, { NextFunction, Response } from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { end, exchange, extend, history, start, requireOwner, launchGrant, historyGrant } from './sessions';

const reply = (action: (req: AuthenticatedRequest) => Promise<unknown>) =>
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const payload = await action(req);
    return res.set('Cache-Control', 'no-store').json({ success: true, payload });
  });

// Initial owner grants are provisioned out of band. Generic Admin editors
// must not grant themselves access, even through a wildcard or user reassignment.
export const protectSupportGrants = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const body = req.body || {};
  if (
    Array.isArray(body) ||
    Object.keys(body).some((key) => key.includes('.') || key.startsWith('$')) ||
    ('permissions' in body && (!Array.isArray(body.permissions) || body.permissions.some((item: unknown) => typeof item !== 'string')))
  ) {
    throw new ErrorUtil('Invalid admin changes.', 400);
  }
  const existing = req.params.id ? await Admin.findById(req.params.id).lean() : null;
  if (existing && 'user' in body && String(body.user?._id ?? body.user) !== String(existing.user)) {
    throw new ErrorUtil('An admin profile cannot change accounts.', 403);
  }
  if ('permissions' in body && [launchGrant, historyGrant].some((key) => Boolean(body.permissions?.includes(key)) !== Boolean(existing?.permissions.includes(key)))) {
    await requireOwner(req, launchGrant, 'Only an owner with Launch Team Imposter can change these permissions. A database operator must grant access to the first owner.');
  }
  const roles = body.roles ?? existing?.roles;
  if ((body.permissions ?? existing?.permissions)?.includes(launchGrant) && (!Array.isArray(roles) || !roles.some((role) => role === 'admin' || role === 'developer'))) {
    throw new ErrorUtil('Team Imposter requires an admin or developer role. Remove launch access before changing roles.', 400);
  }
  next();
});

export const readHistory = reply(history);
const router = express.Router();
router.post(
  '/extend',
  AuthMiddleware.protect,
  reply((req) => {
    if (!req.imposter) throw new ErrorUtil('Session required.', 403);
    return extend(req.imposter.sessionId, req.imposter.expiresAt);
  })
);
router.post(
  '/end',
  AuthMiddleware.protect,
  reply(async (req) => {
    if (!req.imposter) throw new ErrorUtil('Session required.', 403);
    await end(req.imposter.sessionId, 'exit');
    return { ended: true };
  })
);
router.use(ordinaryOnly);
router.post('/start', AuthMiddleware.protect, reply(start));
router.post(
  '/exchange',
  reply((req) => exchange(req.body?.code))
);
export default router;

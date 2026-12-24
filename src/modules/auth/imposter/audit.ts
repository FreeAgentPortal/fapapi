import { NextFunction, Response } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { SupportAction } from './models';

export function supportAction(req: AuthenticatedRequest, context: NonNullable<AuthenticatedRequest['imposter']>) {
  // Capture the matched route without query values or the request body.
  const path = (req.baseUrl + req.route.path).replace(/^\/api\/v1(?=\/)/, '').replace(/\/$/, '');
  const ids = Object.values(req.params).filter(value => /^[a-f\d]{24}$/i.test(value));
  return new SupportAction({
    session: context.sessionId,
    actor: context.actorId,
    profileId: context.teamId,
    action: req.method + ' ' + path.replace(/[a-f\d]{24}|:\w+(?:\([^)]*\))?/gi, ':id'),
    resource: ids?.[ids.length - 1],
    fields: Object.keys(req.body ?? {}).filter((key) => /^[a-zA-Z]\w{0,49}$/.test(key)),
  });
}

export const auditAction = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!req.imposter) return next();
  const record = supportAction(req, req.imposter);
  // Persist intent before dispatch, including operations with external effects.
  await record.save();
  const send = res.json.bind(res);
  res.json = (body) => {
    const id = body?.payload?._id;
    if (id && /^[a-f\d]{24}$/i.test(String(id))) record.resource = String(id);
    return send(body);
  };
  res.once('close', () => {
    const outcome = !res.writableFinished ? 'unknown' : res.statusCode < 400 ? 'success' : 'failed';
    void SupportAction.updateOne({ _id: record._id }, { $set: { outcome, resource: record.resource } }).catch(() =>
      console.error('Unable to finalize Imposter audit entry', record._id)
    );
  });
  next();
});

import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import error from '../../../middleware/error';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import Admin from '../../profiles/admin/model/AdminModel';
import { assertUnprotected, removalPreview, requestRemoval } from '../service/removal/AccountRemoval.service';

function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value)) throw new ErrorUtil('Invalid account reference.', 400);
  return new Types.ObjectId(value);
}

async function participants(req: Request) {
  const actor = id(String((req as AuthenticatedRequest).user._id));
  const user = id(req.params.id);
  const admin = await Admin.exists({ user: actor, $or: [{ permissions: 'users.delete' }, { roles: 'developer' }] });
  if (!admin) throw new ErrorUtil('Account deletion is restricted.', 403);
  return { user, actor };
}

// The older login-only endpoints must not bypass the admin protection or interrupt a removal.
export async function guardLoginDeletion(req: Request, res: Response, next: NextFunction) {
  try {
    const { user, actor } = await participants(req);
    const target = await assertUnprotected(user, actor) as any;
    if (target.pendingRemoval) throw new ErrorUtil('Account removal is already in progress.', 409);
    next();
  } catch (err) { error(err, req, res); }
}

export async function accountRemoval(req: Request, res: Response) {
  try {
    const { user, actor } = await participants(req);
    const athlete = id(req.params.athlete);
    const payload = req.method === 'POST'
      ? await requestRemoval(user, athlete, actor, req.body?.confirmation)
      : await removalPreview(user, athlete, actor);
    res.json({ success: true, payload });
  } catch (err) { error(err, req, res); }
}

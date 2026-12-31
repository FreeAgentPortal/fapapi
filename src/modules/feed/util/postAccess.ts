import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import AdminModel from '../../profiles/admin/model/AdminModel';
import type { Moderator } from './moderationPolicy';

type Permission = 'content.moderate' | 'content.delete';

export async function canManagePosts(userId: string, permissions: Permission[]) {
  return !!userId && !!await AdminModel.exists({
    user: userId,
    $or: [{ roles: 'admin' }, { permissions: { $in: ['*', 'admin', ...permissions] } }],
  });
}

export function authorScope(req: AuthenticatedRequest) {
  if (req.imposter) return { 'profile.type': 'team', 'profile.id': req.imposter.teamId };
  if (!req.user?._id) throw new ErrorUtil('Authentication required.', 401);
  return { userId: String(req.user._id) };
}

export function moderator(req: AuthenticatedRequest): Moderator {
  return { moderatorId: String(req.user._id), moderatorName: req.user.fullName };
}

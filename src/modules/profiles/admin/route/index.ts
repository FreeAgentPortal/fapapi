import express, { NextFunction, Response } from 'express';
import { protectSupportGrants } from '../../../auth/imposter/routes';
import AdminService from '../service/AdminService';
import { AuthMiddleware } from '../../../../middleware/AuthMiddleware';
import { RolesConfig } from '../../../../utils/RolesConfig';
import { AuthenticatedRequest } from '../../../../types/AuthenticatedRequest';

export const authorizeProfileViewAnalytics = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const hasPermission = req.user?.permissions?.includes('analytics.profileViews');
  const isExistingAdmin = req.user?.roles?.includes('admin');
  if (!hasPermission && !isExistingAdmin) {
    return res.status(403).json({ message: 'Forbidden: insufficient permissions' });
  }
  return next();
};

const router = express.Router();

const service = new AdminService();
router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'Support service is up and running',
    success: true,
  });
});

router.use(AuthMiddleware.protect);
// The Admin shell loads the signed-in user's own permission list before it
// can render the team page. A dedicated grant need not include unrelated CRUD rights.
router.get('/:id', (req, res, next) => {
  const { user } = req as AuthenticatedRequest;
  if (req.headers['x-service-name'] === 'admin' && String(user.profileRefs?.admin) === req.params.id &&
      user.permissions?.some(key => key === 'imposter.teams' || key === 'imposter.teams.history')) {
    return service.getResource(req, res);
  }
  return next();
});

router.use(AuthMiddleware.authorizeRoles(RolesConfig.getDefaultPermissionsForRole('admin')) as any);
router.route('/reports/agent-management').get(service.getAgentManagementReport);
router.route('/reports/profile-views').get(authorizeProfileViewAnalytics as any, service.getProfileViewReport);
router.route('/profile/:id').get(service.getResource);

router.route('/').post(protectSupportGrants, service.create).get(service.getResources);
router.route('/:id').get(service.getResource).put(protectSupportGrants, service.updateResource).delete(service.removeResource);

// authenticated routes
export default router;

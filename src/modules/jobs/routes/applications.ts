import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import ApplicationService from '../services/Application.service';

const router = express.Router();

const service = new ApplicationService() as any;
const team = teamRoutes(router);

router.route('/health').get((req, res) => {
  res.status(200).json({
    success: true,
    message: 'jobs service is up and running',
  });
});

router.use(AuthMiddleware.protect);
router.route('/mine/status-counts').get(service.getMyApplicationStatusCounts);
router.route('/mine').get(service.getMyApplications);

router.route('/').get(service.getResources);
router
  .route('/:id')
  .get(AuthMiddleware.authorizeRoles(['admin']) as any, service.getResource)
  .patch(AuthMiddleware.authorizeRoles(['admin']) as any, service.updateResource)
  .delete(AuthMiddleware.authorizeRoles(['admin']) as any, service.removeResource);
router.route('/:jobId').post(service.applyToJob);
router.route('/:jobId/external').post(service.confirmExternalApplication);
team.get('/:jobId/team', AuthMiddleware.protect, service.getApplicationsForJob);
router.post('/:jobId/team', service.applyToJob);
team.patch('/:id/status', AuthMiddleware.protect, service.updateApplicationStatus);
team.post('/:id/reject', AuthMiddleware.protect, service.rejectApplication);
router.route('/:id/withdraw').post(service.withdrawApplication);
team.post('/:id/notes', AuthMiddleware.protect, service.addApplicationNote);
team.patch('/:id/notes/:noteId', AuthMiddleware.protect, service.updateApplicationNote);
team.delete('/:id/notes/:noteId', AuthMiddleware.protect, service.removeApplicationNote);

export default router;

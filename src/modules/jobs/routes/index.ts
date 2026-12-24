import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import JobPostService from '../services/JobPostService';
import applicationsRoutes from './applications';
import schedulerRoutes from './scheduler';
import sourceRoutes from './sources';

const router = express.Router();
const team = teamRoutes(router);

const service = new JobPostService();

team.use('/applications', applicationsRoutes);
router.use('/scheduler', schedulerRoutes);
router.use('/sources', sourceRoutes);

router.use(AuthMiddleware.protect);
team.get('/team/mine/stats', AuthMiddleware.protect, service.getTeamStats);
team.get('/team/mine', AuthMiddleware.protect, service.getTeamJobs);
router.route('/recommended').get(service.getRecommended);
router.get('/', service.getResources);
team.post('/', AuthMiddleware.protect, service.create);
team.get('/:id([a-fA-F0-9]{24})', AuthMiddleware.protect, service.getResource);
team.patch('/:id', AuthMiddleware.protect, service.updateResource);
team.delete('/:id/archive', AuthMiddleware.protect, service.archiveResource);
router.route('/:id/force').delete(AuthMiddleware.authorizeRoles(['admin']) as any, service.removeResource);

export default router;

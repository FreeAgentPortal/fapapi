import { teamRoutes } from '../../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../../middleware/AuthMiddleware';
import ResumeService from '../services/Resume.service';
import awardsRoutes from './awards';
import experienceRoutes from './experience';
import mediaRoutes from './media';
import qaRoutes from './qa';
import referenceRoutes from './references';
import educationRoutes from './education';

const router = express.Router();
const team = teamRoutes(router);

const service = new ResumeService();

router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'Resume service is up and running',
    success: true,
  });
});

router.use('/award', awardsRoutes); 
router.use('/education', educationRoutes);
router.use('/experience', experienceRoutes);
router.use('/media', mediaRoutes);
router.use('/qa', qaRoutes);
router.use('/reference', referenceRoutes);

router.route('/').get(service.getResources);
router.use(AuthMiddleware.protect);
router.route('/').post(service.create);
team.get('/:id([a-fA-F0-9]{24})', AuthMiddleware.protect, service.getResource);
router.route('/:id').put(service.updateResource).delete(service.removeResource);

// authenticated routes
export default router;

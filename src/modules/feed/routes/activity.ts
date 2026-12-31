import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware'; 
import { ActivityService } from '../services/Activity.service';
import { deleteActivity } from '../handlers/ContentDeletion.handler';

const router = express.Router();

const service = new ActivityService();
 

router.use(AuthMiddleware.protect);
const team = teamRoutes(router);
team.get('/', service.getResources);
team.get('/:id', service.getResource);

router.route('/').post(service.create);
router.route('/:id').put(service.updateResource);
team.delete('/:id', deleteActivity);
export default router;

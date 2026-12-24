import { teamRoutes } from '../../auth/imposter/policy';
import { registerInteractions } from './interaction';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { PostService } from '../services/Post.service';

const router = express.Router();

const service = new PostService();

router.use(AuthMiddleware.protect);
const team = teamRoutes(router);
registerInteractions(team);
team.get('/', service.getResources);
team.get('/:id', service.getResource);
team.post('/', service.bindAuthor, service.create);
team.put('/:id', service.bindAuthor, service.updateResource);
team.delete('/:id', service.removeResource);

export default router;

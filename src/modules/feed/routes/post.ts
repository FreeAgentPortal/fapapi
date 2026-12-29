import { teamRoutes } from '../../auth/imposter/policy';
import { registerInteractions } from './interaction';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { PostService } from '../services/Post.service';
import { adminDelete, moderationList, ownerDelete, requireModerator, updateModeration } from '../handlers/PostModeration.handler';

const router = express.Router();

const service = new PostService();

router.use(AuthMiddleware.protect);
router.get('/moderation', requireModerator, moderationList);
router.patch('/moderation/:id', requireModerator, updateModeration);
router.delete('/moderation/:id', requireModerator, adminDelete);

const team = teamRoutes(router);
registerInteractions(team);
team.get('/', service.getResources);
team.get('/:id', service.getResource);
team.post('/', service.bindAuthor, service.create);
team.put('/:id', service.bindAuthor, service.updateResource);
team.delete('/:id', ownerDelete);

export default router;

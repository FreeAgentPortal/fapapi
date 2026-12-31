import { teamRoutes } from '../../auth/imposter/policy';
import { registerInteractions } from './interaction';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { appealDecision, appealQueue, myAppeals, resolveAppeal } from '../handlers/Appeal.handler';
import { adminDelete, ownerDelete } from '../handlers/ContentDeletion.handler';
import { requireModerator } from '../handlers/PostAccess.handler';
import { PostService } from '../services/Post.service';
import {
  history, markReportsReviewed, moderationList,
  pendingModerationCount, updateModeration,
} from '../handlers/PostModeration.handler';

const router = express.Router();

const service = new PostService();

router.use(AuthMiddleware.protect);
router.get('/appeals', myAppeals);
router.post('/appeals/:id', appealDecision);
router.get('/moderation/appeals', requireModerator, appealQueue);
router.patch('/moderation/appeals/:id', requireModerator, resolveAppeal);
router.get('/moderation', requireModerator, moderationList);
router.get('/moderation/pending-count', requireModerator, pendingModerationCount);
router.get('/moderation/:id/history', requireModerator, history);
router.patch('/moderation/comments/:commentId', requireModerator, updateModeration);
router.delete('/moderation/comments/:commentId', requireModerator, adminDelete);
router.patch('/moderation/:id', requireModerator, updateModeration);
router.patch('/moderation/:id/reports', requireModerator, markReportsReviewed);
router.delete('/moderation/:id', requireModerator, adminDelete);

const team = teamRoutes(router);
registerInteractions(team);
team.get('/', service.getResources);
team.get('/:id', service.getResource);
team.post('/', service.bindAuthor, service.create);
team.put('/:id', service.bindAuthor, service.updateResource);
team.delete('/:id', ownerDelete);

export default router;

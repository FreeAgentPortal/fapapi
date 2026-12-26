import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { ConversationService } from '../services/Conversation.service';
import adminRoutes from './admin';
import messageRoutes from './message';
import unreadAlertsRoutes from './unreadAlerts';

const router = express.Router();
const service = new ConversationService();

router.use(AuthMiddleware.protect);
const team = teamRoutes(router);
team.use('/admin/message', service.checkTeamInbox, messageRoutes);
router.use('/admin', adminRoutes);
router.use('/unread-alerts', service.checkTeamInbox, unreadAlertsRoutes);

team.get('/count', service.checkTeamInbox, service.getUnreadConversationCount);
team.get('/', service.checkTeamInbox, service.getConversations);
team.post('/', service.startConversation);
team.patch('/:conversationId/state', service.checkTeamInbox, service.manageConversation); 

team.post('/:conversationId/messages', service.sendMessage);
team.get('/:conversationId/messages', service.checkTeamInbox, service.getConversation);

router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'Messaging service is up and running',
    success: true,
  });
});

export default router;

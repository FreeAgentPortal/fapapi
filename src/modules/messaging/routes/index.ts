import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { ConversationService } from '../services/Conversation.service';
import adminRoutes from './admin';
import messageRoutes from './message';
import unreadAlertsRoutes from './unreadAlerts';

const router = express.Router();
const service = new ConversationService();

router.use(AuthMiddleware.protect);
router.use('/admin/message', service.checkTeamInbox, messageRoutes);
router.use('/admin', adminRoutes);
router.use('/unread-alerts', service.checkTeamInbox, unreadAlertsRoutes);

router.route('/count').get(service.checkTeamInbox, service.getUnreadConversationCount);
router.route('/').get(service.checkTeamInbox, service.getConversations).post(service.startConversation);

router.route('/:conversationId/messages').post(service.sendMessage).get(service.checkTeamInbox, service.getConversation);

router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'Messaging service is up and running',
    success: true,
  });
});

export default router;

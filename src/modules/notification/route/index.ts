import { teamRoutes } from '../../auth/imposter/policy';
// modules/notification/routes/index.ts
import express from 'express';
import { NCRUDService } from '../services/NCRUDService';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import smsRoutes from './sms';
import { PushDeviceHandler } from '../handler/PushDevice.handler';
import { readPreferences, savePreferences } from '../handler/NotificationPreferences.handler';
import rateLimit from 'express-rate-limit';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';

const router = express.Router(); 
const team = teamRoutes(router);

const service = new NCRUDService();
const push = new PushDeviceHandler();
const pushWriteLimit = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: req => String((req as AuthenticatedRequest).user?._id ?? 'unauthorized'), standardHeaders: true, legacyHeaders: false });

// Example diagnostic route
router.get('/health', (req, res) => {
  res.json({ status: 'notification module online' });
});
router.use('/sms', smsRoutes);

router.use(AuthMiddleware.protect);
router.get('/preferences', readPreferences);
router.patch('/preferences', savePreferences);
// User-owned devices, intentionally before the admin-only CRUD routes.
router.get('/push/config', push.config);
router.get('/push/announcements/:id', push.announcement);
router.post('/push/receipts/:id/opened', push.opened);
router.get('/subscriptions', push.list);
router.post('/subscriptions', pushWriteLimit, push.save);
router.delete('/subscriptions', pushWriteLimit, push.removeEndpoint);
router.delete('/subscriptions/:id', pushWriteLimit, push.remove);
router.post('/test', pushWriteLimit, push.test);
team.get('/', AuthMiddleware.protect, service.playerInbox, service.getResources);
router.post('/', service.checkDelivery, service.create);
team.post('/:id([a-fA-F0-9]{24})', AuthMiddleware.protect, service.openedOnly, service.updateResource);
team.put('/:id', AuthMiddleware.protect, service.openedOnly, service.updateResource);
team.post('/update/all', AuthMiddleware.protect, service.updateAll);
router.use(AuthMiddleware.authorizeRoles(['admin', 'developer']) as any);
router.route('/:id').delete(service.removeResource);
router.route('/alert').post(service.sendAlert);

export default router;

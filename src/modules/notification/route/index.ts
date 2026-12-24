import { teamRoutes } from '../../auth/imposter/policy';
// modules/notification/routes/index.ts
import express from 'express';
import { NCRUDService } from '../services/NCRUDService';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import smsRoutes from './sms';

const router = express.Router(); 
const team = teamRoutes(router);

const service = new NCRUDService();

// Example diagnostic route
router.get('/health', (req, res) => {
  res.json({ status: 'notification module online' });
});
router.use('/sms', smsRoutes);

router.use(AuthMiddleware.protect);
team.get('/', AuthMiddleware.protect, service.getResources);
router.post('/', service.create);
team.post('/:id([a-fA-F0-9]{24})', AuthMiddleware.protect, service.openedOnly, service.updateResource);
team.put('/:id', AuthMiddleware.protect, service.openedOnly, service.updateResource);
team.post('/update/all', AuthMiddleware.protect, service.updateAll);
router.use(AuthMiddleware.authorizeRoles(['admin', 'developer']) as any);
router.route('/').post(service.create);
router.route('/:id').delete(service.removeResource);
router.route('/alert').post(service.sendAlert);

export default router;

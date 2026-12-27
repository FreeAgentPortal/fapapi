import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import SigningService from '../services/Signing.service';

const router = express.Router();

const service = new SigningService();
router.get('/', service.publicList);
router.use(AuthMiddleware.protect);
router.get('/mine', service.mySignings);
router.post('/submit', service.submit);

router.use(AuthMiddleware.authorizeRoles(['admin']) as any, service.requireAdmin);
router.get('/admin', service.adminList);
router.get('/admin/pending-count', service.pendingCount);
router.post('/', service.saveSigning);
router.route('/:id').put(service.saveSigning).delete(service.removeResource).get(service.getResource);

export default router;

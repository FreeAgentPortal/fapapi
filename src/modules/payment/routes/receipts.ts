import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import ReceiptService from '../services/ReceiptService';

const router = express.Router();

const receiptService = new ReceiptService();

router.route('/').get(AuthMiddleware.protect, receiptService.getResources);
router.route('/:id').get(AuthMiddleware.protect, receiptService.getResource);
router.route('/payment-statistics/:billingAccountId').get(AuthMiddleware.protect, receiptService.paymentStatistics); 

router.get('/payment-statistics/:scope(billing)/:billingAccountId', AuthMiddleware.protect,
  AuthMiddleware.authorizeRoles(['admin', 'developer', 'athletes.read', 'support', 'moderator', '*']) as any,
  receiptService.paymentStatistics);

export default router;

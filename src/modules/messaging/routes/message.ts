import { teamRoutes, passive } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { MessageService } from '../services/Message.service';

const router = express.Router();
const team = teamRoutes(router);

const service = new MessageService();

team.put('/:id', passive, service.readReceipt, AuthMiddleware.authorizeRoles(['*', 'admin', 'developer']) as any, service.updateResource);

export default router;

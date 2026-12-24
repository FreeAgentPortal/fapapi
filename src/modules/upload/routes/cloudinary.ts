import { teamRoutes } from '../../auth/imposter/policy';
// modules/notification/routes/index.ts
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { CloudinaryService } from '../services/CloudinaryService';

const router = express.Router();
const team = teamRoutes(router);

const service = new CloudinaryService();

team.post('/file', AuthMiddleware.protect, service.uploadUserFile);

export default router;

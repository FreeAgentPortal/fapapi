import { teamRoutes } from '../../auth/imposter/policy';
// modules/search-preferences/routes/index.ts
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { ReportService } from '../services/ReportService';

const router = express.Router();

const service = new ReportService();

// Main search preferences CRUD routes
router.use(AuthMiddleware.protect);
const team = teamRoutes(router);
team.get('/', service.getResources);
team.get('/:id', service.getResource);
team.put('/:id', service.openedOnly, service.updateResource);
team.delete('/:id', service.removeResource);
router.post('/', service.create);

export default router;

import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { SchedulerService } from '../services/SchedulerService';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';

const router = express.Router();
const team = teamRoutes(router);

// Admin-only routes for scheduler management
router.get('/status', AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, SchedulerService.getSchedulerStatus);

router.post('/trigger/all', AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, SchedulerService.triggerAllReports);

team.post('/trigger/:preferenceId([a-fA-F0-9]{24})', AuthMiddleware.protect, SchedulerService.triggerSpecificReport);

// User-specific routes (any authenticated user)
router.get('/preferences', AuthMiddleware.protect, SchedulerService.getUserSearchPreferences);

router.patch('/preferences/:preferenceId/schedule', AuthMiddleware.protect, SchedulerService.updateSchedulingSettings);

export default router;

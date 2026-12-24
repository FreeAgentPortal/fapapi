import { teamRoutes } from '../../auth/imposter/policy';
// modules/search-preferences/routes/index.ts
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { SearchPreferencesService } from '../services/SearchPreference.service';
import schedulerRoutes from './schedulerRoutes';
import reportRoutes from './reportRoutes';

const router = express.Router();
const team = teamRoutes(router);

const service = new SearchPreferencesService();

// Scheduler routes (includes admin and user routes)
team.use('/scheduler', schedulerRoutes);
team.use('/report', reportRoutes);

// Example diagnostic route
router.get('/health', (req, res) => {
  res.json({ status: 'search preferences module online' });
});

// Main search preferences CRUD routes
team.get('/', AuthMiddleware.protect, service.getResources);
team.post('/', AuthMiddleware.protect, service.create);

team.get('/:id([a-fA-F0-9]{24})', AuthMiddleware.protect, service.getResource);
team.put('/:id', AuthMiddleware.protect, service.pinOwner, service.updateResource);
team.delete('/:id', AuthMiddleware.protect, service.removeResource);
export default router;

import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { EventService } from '../services/Event.service';
import eventRegistrationRoutes from './eventRegistration';

const router = express.Router();
const team = teamRoutes(router);

const service = new EventService();

// Mount registration routes under /:eventId/registration
team.use('/:eventId/registration', eventRegistrationRoutes);

// Public routes
team.get('/', service.getResources);
team.get('/:id', service.getResource);

// Authenticated routes
team.post('/', AuthMiddleware.protect, service.bindOrganizer, service.checkEventCreation, service.create);
team.put('/:id', AuthMiddleware.protect, service.bindOrganizer, service.updateResource);
team.delete('/:id', AuthMiddleware.protect, service.removeResource);
team.get('/:teamId/stats', AuthMiddleware.protect, service.getEventsStatsByTeam);

export default router;

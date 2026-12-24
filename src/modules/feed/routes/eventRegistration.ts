import { teamRoutes } from '../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import EventRegistrationService from '../services/EventRegistration.service';

const router = express.Router({ mergeParams: true }); // mergeParams to access :eventId from parent

const service = new EventRegistrationService();

// All routes require authentication
router.use(AuthMiddleware.protect);
const team = teamRoutes(router);

// User registration routes
router.route('/').get(service.getResources).post(service.registerForEvent).delete(service.cancelRegistration);
router.route('/me').get(service.getMyRegistration); // Get my registration

// Event organizer routes
team.get('/all', service.requireOrganizer, service.getEventRegistrations);
team.get('/count', service.requireOrganizer, service.getRegistrationCount);
team.put('/:registrantId/status', service.updateRegistrationStatus);

export default router;

import { teamRoutes } from '../../../auth/imposter/policy';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import AthleteService, { TeamAthleteDirectoryService } from '../service/AthleteService';
import ProfileService from '../service/ProfileService';
import { AuthMiddleware } from '../../../../middleware/AuthMiddleware';
import profileRoutes from './profileRoutes';
import viewRoutes from './view';

const router = express.Router();
const team = teamRoutes(router);

const service = new AthleteService();
const teamDirectory = new TeamAthleteDirectoryService();
const profileService = new ProfileService();

router.use('/profile', profileRoutes);
team.use('/views', viewRoutes);

router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'Athlete service is up and running',
    success: true,
  });
});

team.get('/', service.getResources);
team.get('/team', AuthMiddleware.protect, teamDirectory.requireActiveTeam, teamDirectory.getResources);
team.get('/team/:id/citizenship', AuthMiddleware.protect, teamDirectory.requireActiveTeam, teamDirectory.getResource);
router.post('/team/:id/contact', AuthMiddleware.protect, teamDirectory.requireActiveTeam, teamDirectory.openContact);
router.get(
  '/espn-preview/:espnId',
  rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }),
  profileService.previewEspn
);
router.get(
  '/manage',
  AuthMiddleware.protect,
  AuthMiddleware.authorizeRoles(['admin', 'developer', 'athletes.read', 'support', 'moderator', '*']) as any,
  service.getAdminDirectory
);
team.get('/:id([a-fA-F0-9]{24})', service.getResource);

router.use(AuthMiddleware.protect);

// Standard CRUD routes
router.route('/').post(service.create); 
router.route('/:id').put(profileService.checkPrivateFieldsOwner, service.updateResource).delete(service.removeResource);

router.post('/:playerid/populate-espn', AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, profileService.populateFromEspn);
router.put('/:id/test-account', AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, profileService.setTestAccount);

export default router;

import express from 'express';
import { AuthMiddleware } from '../../../../middleware/AuthMiddleware';
import TeamService, { PublicTeamDirectoryService } from '../service/TeamService';

const router = express.Router();

const service = new TeamService();
const directory = new PublicTeamDirectoryService();
const canReadTeams = AuthMiddleware.authorizeRoles(['admin', 'developer', 'teams.read', '*']) as any;

router.route('/health').get((req, res) => {
  res.status(200).json({
    message: 'team service is up and running',
    success: true,
  });
});

// Additional routes for favorite athletes
router.route('/favorite-athlete').get(AuthMiddleware.protect, service.fetchFavoritedAthletes);
router.route('/favorite-athlete/:athleteId').post(AuthMiddleware.protect, service.toggleFavoriteAthlete);

router.route('/:id/invite-user').post(AuthMiddleware.protect, service.inviteUserToTeam); // invite a user to an existing team
router.delete(
  '/:id/user/:userId',
  AuthMiddleware.protect,
  AuthMiddleware.authorizeRoles(['admin', 'developer', 'teams.members', '*']) as any,
  service.removeTeamMember
);
router.route('/invite').post(AuthMiddleware.protect, service.inviteTeam); // invite a team
router.route('/validate-token').post(AuthMiddleware.protect, service.validateToken); // validate claim token

router.route('/check').get(service.checkResource); // check if a resource exists in the database
router.get('/manage', AuthMiddleware.protect, canReadTeams, service.getResources);
router.get('/manage/:id', AuthMiddleware.protect, canReadTeams, service.getResource);
router.put('/:id/test-account', AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, service.setTestAccount);
router.route('/').get(directory.getResources).post(AuthMiddleware.protect, service.create);
router
  .route('/:id')
  .get(directory.getResource) // get public profile by id
  .put(AuthMiddleware.protect, service.updateResource) // update profile by user id
  .delete(AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer', 'teams.delete']) as any, service.removeResource); // delete profile by user id
router.get('/profile/:id', AuthMiddleware.protect, service.getLinkedProfile, directory.getResource);

// authenticated routes
export default router;

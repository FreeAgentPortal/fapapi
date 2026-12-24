import { teamRoutes } from '../../../auth/imposter/policy';
import express from 'express';
import { AuthMiddleware } from '../../../../middleware/AuthMiddleware';
import TeamService, { PublicTeamDirectoryService } from '../service/TeamService';

import { readHistory } from '../../../auth/imposter/routes';

const router = express.Router();
const team = teamRoutes(router);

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
team.get('/favorite-athlete', AuthMiddleware.protect, service.fetchFavoritedAthletes);
team.post('/favorite-athlete/:athleteId', AuthMiddleware.protect, service.toggleFavoriteAthlete);

team.post('/:id/invite-user', AuthMiddleware.protect, service.requireSelectedTeam, service.inviteUserToTeam); // invite a user to an existing team
team.delete(
  '/:id/user/:userId',
  AuthMiddleware.protect,
  service.requireSelectedTeam,
  AuthMiddleware.authorizeRoles(['admin', 'developer', 'teams.members', '*']) as any,
  service.removeTeamMember
);
router.route('/invite').post(AuthMiddleware.protect, service.inviteTeam); // invite a team
router.route('/validate-token').post(AuthMiddleware.protect, service.validateToken); // validate claim token

router.route('/check').get(service.checkResource); // check if a resource exists in the database
router.get('/manage/:id/imposter-history', AuthMiddleware.protect, readHistory);
router.get('/manage', AuthMiddleware.protect, canReadTeams, service.getResources);
router.get('/manage/:id', AuthMiddleware.protect, canReadTeams, service.getResource);
router.put('/:id/test-account', AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer']) as any, service.setTestAccount);
router.route('/').get(directory.getResources).post(AuthMiddleware.protect, service.create);
router
  .route('/:id')
  .get(directory.getResource) // get public profile by id
  .delete(AuthMiddleware.protect, AuthMiddleware.authorizeRoles(['admin', 'developer', 'teams.delete']) as any, service.removeResource); // delete profile by user id
team.put('/:id', AuthMiddleware.protect, service.requireSelectedTeam, service.updateSupportProfile, service.updateResource);
team.get('/profile/:id', AuthMiddleware.protect, service.requireSelectedTeam, service.getLinkedProfile, directory.getResource);

// authenticated routes
export default router;

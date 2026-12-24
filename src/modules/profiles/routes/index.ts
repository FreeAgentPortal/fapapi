import { teamRoutes } from '../../auth/imposter/policy';
// profiles/index.ts - Central routing
import express from 'express';
import adminRoutes from '../admin/route/index';
import athleteRoutes from '../athlete/route/index';
import agentRoutes from '../agent/route';
import teamProfileRoutes from '../team/route/index';
import scoutRoutes from '../scout/routes/index';
import resumeRoutes from '../resume/routes/index';
import athleteSchedulerRoutes from './athleteSchedulerRoutes';
import athleteActivationRoutes from './athleteActivationRoutes';
import professionalRoutes from '../professional/route/';

const router = express.Router();
const team = teamRoutes(router);

router.use('/admin', adminRoutes);
team.use('/athlete', athleteRoutes);
router.use('/athlete', athleteSchedulerRoutes, athleteActivationRoutes);
router.use('/agent', agentRoutes);
team.use('/professional', professionalRoutes);
team.use('/team', teamProfileRoutes);
router.use('/scout', scoutRoutes);
team.use('/resume', resumeRoutes);

router.get('/health', (req, res) => {
  res.status(200).json({ status: 'profiles module online' });
});

export default router;

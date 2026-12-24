import { teamRoutes } from '../../modules/auth/imposter/policy';
import express from 'express';
import imposterRoutes from '../../modules/auth/imposter/routes';
import { supportAccess } from '../../modules/auth/imposter/access';
import authRoutes from '../../modules/auth/route/authRoutes';
import athleteRoutes from '../../modules/profiles/athlete/route/index';
import teamProfileRoutes from '../../modules/profiles/team/route/index';
import supportRoutes from '../../modules/support/routes/index';
import paymentRoutes from '../../modules/payment/routes/index';
import feedRoutes from '../../modules/feed/routes/index';
import uploadRoutes from '../../modules/upload/routes/index';
import notificationRoutes from '../../modules/notification/route/index';
import adminRoutes from '../../modules/profiles/admin/route/index';
import searchPreferencesRoutes from '../../modules/search-preferences/routes/index';
import userRoutes from '../../modules/user/route/index';
import profileRoutes from '../../modules/profiles/routes/index';
import scoutRoutes from '../../modules/scout/routes/index';
import messagingRoutes from '../../modules/messaging/routes/index';
import jobsRoutes from '../../modules/jobs/routes/index';
import interestRoutes from '../../modules/interests/routes/index';
import sponsorRoutes from '../../modules/sponsors/routes/index';
import featureUpdateRoutes from '../../modules/feature-updates/routes/index';

const router = express.Router();

router.use(supportAccess);
const team = teamRoutes(router);
team.use('/auth/imposter', imposterRoutes);
team.use('/auth', authRoutes);
router.use('/support', supportRoutes);
router.use('/payment', paymentRoutes);
team.use('/feed', feedRoutes);
team.use('/upload', uploadRoutes);
team.use('/notification', notificationRoutes);
team.use('/profiles', profileRoutes);
team.use('/search-preference', searchPreferencesRoutes);
router.use('/user', userRoutes);
team.use('/scout', scoutRoutes);
team.use('/messaging', messagingRoutes);
team.use('/jobs', jobsRoutes);
team.use('/interests', interestRoutes);
team.use('/sponsors', sponsorRoutes);
team.use('/feature-updates', featureUpdateRoutes);

// TODO: Remove these when the new profile routes are fully integrated
router.use('/admin', adminRoutes);
team.use('/team', teamProfileRoutes);
team.use('/athlete', athleteRoutes);

router.route('/').get((req, res) => {
  res.status(200).json({
    message: 'API V1 is working',
  });
});

export default router;

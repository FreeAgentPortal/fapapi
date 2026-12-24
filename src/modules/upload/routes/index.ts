import { teamRoutes } from '../../auth/imposter/policy';
// modules/notification/routes/index.ts
import express from 'express'; 
import wasabiRoutes from './wasabi';
import cloudinaryRoutes from './cloudinary';
import scoutPortfolioRoutes from './scoutPortfolio';

const router = express.Router();
const team = teamRoutes(router);
 

router.use('/wasabi-sys', wasabiRoutes);
team.use('/cloudinary', cloudinaryRoutes);
router.use('/scout-portfolio', scoutPortfolioRoutes);


// Example diagnostic route
router.get('/health', (req, res) => {
  res.json({ status: 'Upload module online' });
});

export default router;

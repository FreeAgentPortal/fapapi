import cron from 'node-cron';
import logger from '../../../utils/logger';
import { cleanPostMedia } from '../services/PostMediaCleanup.service';

export function schedulePostMediaCleanup() {
  cron.schedule('* * * * *', async () => {
    try {
      await cleanPostMedia();
    } catch {
      logger.warn('[PostMedia] Reference check or queue unavailable. Cleanup will retry.');
    }
  }, { name: 'post-media-cleanup' });
}

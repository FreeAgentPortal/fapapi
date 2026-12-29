import { ReportSchedulerCron } from '../modules/search-preferences/cron/ReportScheduler.cron';
import { AthleteSchedulerCron } from '../modules/profiles/cron/AthleteScheduler.cron';
import { PaymentSchedulerCron } from '../modules/payment/cron/PaymentScheduler.cron';
import { EventSchedulerCron } from '../modules/feed/cron/EventScheduler.cron';
import { schedulePostMediaCleanup } from '../modules/feed/cron/PostMediaCleanup.cron';
import { UnreadMessageAlertScheduler } from '../modules/messaging/cron/UnreadMessageAlertScheduler.cron';
import { JobSchedulerCron } from '../modules/jobs/cron/JobScheduler.cron';
import { ManagedAthleteOutboxCron } from '../modules/profiles/agent/cron/ManagedAthleteOutbox.cron';
import { ProfileViewMilestoneScheduler } from '../modules/notification/cron/ProfileViewMilestoneScheduler.cron';

import { resumeRemovals } from '../modules/user/service/removal/AccountRemoval.service';

export const cronJobs = async () => {
  EventSchedulerCron.init();
  schedulePostMediaCleanup();
  ManagedAthleteOutboxCron.init();
  // only init if not in development mode
  if (process.env.NODE_ENV === 'development') {
    console.warn('[CronJobs] Skipping cron job initialization in development mode');
    return;
  }
  console.info('[CronJobs] Initializing cron jobs...');
  // Initialize the daily search report generation cron job
  ReportSchedulerCron.init();

  // Initialize the athlete profile completion reminder cron job
  AthleteSchedulerCron.init();

  // Initialize the payment processing cron job
  PaymentSchedulerCron.init();

  // Initialize the unread message alert cron job
  UnreadMessageAlertScheduler.init();

  // Initialize the job expiration cron job
  JobSchedulerCron.init();

  ProfileViewMilestoneScheduler.init();
  setInterval(() => {
    void resumeRemovals().catch(() => console.error('[AccountRemoval] Could not resume pending requests'));
  }, 60_000).unref();

  console.info('[CronJobs] All cron jobs initialized successfully');
};

import logger from '../../../utils/logger';
import User from '../../auth/model/User';
import type { EspnProfileImport } from '../../profiles/athlete/handlers/ProfileActionsHandler';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { EmailService } from '../email/EmailService';
import { athleteProfileUrl, buildEspnImportEmail, importedDetails } from '../email/templates/espnImportEmail';
import { contactDelivery, deliverNotification } from '../services/NotificationDelivery.service';
import { SMSService } from '../sms/SMSService';

export default class ProfileEventHandler {
  espnImportFailed = async ({ profileId, userId }: { profileId: string; userId: EspnProfileImport['userId'] }): Promise<void> => {
    if (!userId || !profileId) return;
    const profile = await AthleteModel.exists({ _id: profileId, userId, isTestAccount: { $ne: true } });
    if (!profile) return;
    const user = await User.findOne({ _id: userId, isActive: { $ne: false } }).select('profileRefs.athlete').lean();
    if (String(user?.profileRefs?.athlete) !== profileId) return;

    await deliverNotification({
      userId, athleteId: profileId, type: 'athlete.espnImportFailed', entityId: profile._id,
      description: 'ESPN import failed', dedupeKey: `espn-registration-failed:${profileId}`,
      message: 'Your account is ready, but we couldn’t import your ESPN details. Please contact support for help.',
    });
  };

  profilePopulated = async (event: EspnProfileImport): Promise<void> => {
    const { profileId, userId, importedAt } = event;
    if (!userId || !profileId) return;
    const details = importedDetails(event);
    if (!details.length) return;

    // Recheck ownership and the test flag at delivery time.
    const claimed = await AthleteModel.exists({ _id: profileId, userId, isTestAccount: { $ne: true } });
    if (!claimed) return;
    const user = await User.findOne({ _id: userId, isActive: { $ne: false } })
      .select('email phoneNumber notificationSettings profileRefs.athlete').lean();
    if (!user || (user.profileRefs?.athlete && String(user.profileRefs.athlete) !== String(profileId))) return;

    const count = details.length;
    const summary = `We added ${count} ${count === 1 ? 'detail' : 'details'} from ESPN to your profile.`;
    const deliver = async (channel: string, send: () => Promise<unknown>) => {
      try {
        await send();
      } catch {
        logger.error({ profileId, channel }, 'ESPN import notification delivery failed');
      }
    };

    const deliveries = [
      deliver('notification', () => deliverNotification({
        userId, athleteId: profileId, type: 'athlete.profilePopulated', entityId: profileId,
        description: 'Review your athlete profile to check the update.', message: summary,
        dedupeKey: `espn-import:${profileId}:${importedAt.getTime()}`,
      })),
    ];

    const choices = await contactDelivery(user, 'profile', 'espn-import');
    if (user.email && choices.email) {
      deliveries.push(deliver('email', () => EmailService.sendEmail({
        to: user.email,
        ...buildEspnImportEmail(details),
      })));
    }

    if (user.phoneNumber && choices.sms) {
      deliveries.push(deliver('sms', () => SMSService.sendSMS({
        to: SMSService.formatPhoneNumber(user.phoneNumber),
        message: `Free Agent Portal - ${summary} Review it at ${athleteProfileUrl}`,
      })));
    }
    await Promise.all(deliveries);
  };
}

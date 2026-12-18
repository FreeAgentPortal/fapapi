import logger from '../../../utils/logger';
import User from '../../auth/model/User';
import type { EspnProfileImport } from '../../profiles/athlete/handlers/ProfileActionsHandler';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { EmailService } from '../email/EmailService';
import { athleteProfileUrl, buildEspnImportEmail, importedDetails } from '../email/templates/espnImportEmail';
import Notification from '../model/Notification';
import { SMSService } from '../sms/SMSService';

export default class ProfileEventHandler {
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

    const settings = user.notificationSettings ?? {};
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
      deliver('in-app', () => Notification.insertNotification(
        userId, null, 'Review your athlete profile to check the update.', summary,
        'athlete.profilePopulated', profileId, `espn-import:${profileId}:${importedAt.getTime()}`
      )),
    ];

    // The account form and the account-specific opt-in flow use different keys.
    if (user.email && settings.email !== false && settings.accountNotificationEmail !== false) {
      deliveries.push(deliver('email', () => EmailService.sendEmail({
        to: user.email,
        ...buildEspnImportEmail(details),
      })));
    }

    const smsOptIn = settings.accountNotificationSMS === true || settings.sms === true;
    if (user.phoneNumber && smsOptIn && settings.accountNotificationSMS !== false && settings.sms !== false && settings.smsNotifications !== false) {
      deliveries.push(deliver('sms', () => SMSService.sendSMS({
        to: SMSService.formatPhoneNumber(user.phoneNumber),
        message: `Free Agent Portal - ${summary} Review it at ${athleteProfileUrl}`,
      })));
    }
    await Promise.all(deliveries);
  };
}

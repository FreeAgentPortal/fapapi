import type { Types } from 'mongoose';
import Notification from '../model/Notification';
import type { ProfileViewRecordedEvent } from '../../profiles/analytics/types';
import logger from '../../../utils/logger';

export default class ProfileViewEventsHandler {
  public athleteContactViewed = async ({ ownerId, athleteId }: { ownerId: Types.ObjectId; athleteId: Types.ObjectId }): Promise<void> => {
    await Notification.insertNotification(
      ownerId,
      null,
      'Check your email address and phone number on your athlete profile.',
      'A team viewed your contact information. Please make sure it’s up to date.',
      'athlete.contact.viewed',
      athleteId
    );
  };

  public profileViewRecorded = async (event: ProfileViewRecordedEvent): Promise<void> => {
    try {
      await Notification.insertNotification(
        event.subjectOwnerUserId as any,
        undefined as any,
        'Your profile is getting noticed.',
        'Someone viewed your profile.',
        'profile.view.recorded',
        event.viewId as any
      );
    } catch (err) {
      logger.error({ err, viewId: event.viewId }, '[ProfileViewEventsHandler] Failed to create profile view notification.');
    }
  };
}

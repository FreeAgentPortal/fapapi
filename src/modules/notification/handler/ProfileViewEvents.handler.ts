import { Types } from 'mongoose';
import Notification from '../model/Notification';
import type { ProfileViewRecordedEvent } from '../../profiles/analytics/types';
import { deliverNotification } from '../services/NotificationDelivery.service';
import logger from '../../../utils/logger';

export default class ProfileViewEventsHandler {
  public athleteContactViewed = async ({ ownerId, athleteId }: { ownerId: Types.ObjectId; athleteId: Types.ObjectId }): Promise<void> => {
    await deliverNotification({
      userId: ownerId, athleteId, type: 'athlete.contact.viewed', entityId: athleteId, eventId: new Types.ObjectId(),
      description: 'Check your email address and phone number on your athlete profile.',
      message: 'A team viewed your contact information. Please make sure it’s up to date.',
    });
  };

  public profileViewRecorded = async (event: ProfileViewRecordedEvent): Promise<void> => {
    try {
      const description = 'Your profile is getting noticed.';
      const message = 'Someone viewed your profile.';
      if (event.subjectType === 'athlete') {
        await deliverNotification({
          userId: event.subjectOwnerUserId, athleteId: event.subjectProfileId, type: 'profile.view.recorded',
          entityId: event.viewId, description, message,
        });
      } else {
        await Notification.insertNotification(event.subjectOwnerUserId, undefined, description, message, 'profile.view.recorded', event.viewId);
      }
    } catch (err) {
      logger.error({ err, viewId: event.viewId }, '[ProfileViewEventsHandler] Failed to create profile view notification.');
    }
  };
}

import { Types } from 'mongoose';
import Notification from '../model/Notification';
import { contactPreferences, type ContactTopic, type PlayerEvent } from './NotificationPreferences.service';
import { webPushService } from './WebPush.service';

type Id = Types.ObjectId | string;
type Delivery = {
  userId: Id;
  senderId?: Id | null;
  type: PlayerEvent | 'payment.failed';
  message: string;
  description?: string;
  entityId?: Id;
  conversationId?: Id;
  // Supply an occurrence ID when several events can reference the same entity.
  eventId?: Id;
  dedupeKey?: string;
  athleteId?: Id;
};

// Trusted server events only. The two channels have independent preferences.
// Never use the presence of a bell record to decide whether to send a push.
export async function deliverNotification(input: Delivery) {
  const { userId, senderId, type, message, description, entityId, eventId, dedupeKey, athleteId } = input;
  const failedPayment = type === 'payment.failed';
  const occurrence = eventId ?? dedupeKey ?? entityId;
  const inserted = Notification.insertNotification(userId, senderId ?? null, description ?? '', message,
    failedPayment ? 'payment' : type, entityId, dedupeKey);
  // Resolve the actual upserted row while push eligibility runs. A muted or
  // failed bell must never block delivery, or expose a reminder-only marker.
  const bellId = inserted.then(row => row && !row.reminderOnly ? String(row._id) : undefined, () => undefined);
  const [bell] = await Promise.all([
    inserted,
    occurrence && webPushService.notifyPlayer({
      bellId, userId: String(userId), kind: failedPayment ? 'account' : type,
      eventId: failedPayment ? 'payment-failure:' + occurrence : String(occurrence),
      expectedProfileId: athleteId?.toString(), entityId: entityId?.toString(), conversationId: input.conversationId?.toString(),
      announcement: type === 'system.alert' ? { title: description || 'Announcement', message } : undefined,
    }),
  ]);
  return bell;
}

// Keep provider results independent so reminder jobs can count successful sends.
export function deliverContacts(
  user: Recipient | null, topic: ContactTopic,
  send: { email: () => Promise<unknown>; sms: () => Promise<unknown> },
  source?: 'espn-import'
) {
  const allowed = contactDelivery(user, topic, source);
  return [
    allowed.then(async choices => choices.email && send.email()),
    allowed.then(async choices => choices.sms && send.sms()),
  ] as const;
}

type Recipient = {
  _id: unknown;
  isActive?: boolean;
  notificationSettings?: Record<string, boolean>;
};

// Evaluate once per recipient, before queuing either optional provider.
// The import sender also supports the account form's standalone SMS consent.
export async function contactDelivery(user: Recipient | null, topic: ContactTopic, source?: 'espn-import') {
  const disabled = { email: false, sms: false };
  if (!user?._id || user.isActive === false) return disabled;
  const settings = user.notificationSettings ?? {};
  const email = settings.email !== false && settings.accountNotificationEmail !== false;
  const sms = settings.sms !== false && settings.smsNotifications !== false &&
    settings.accountNotificationSMS !== false &&
    (settings.accountNotificationSMS === true || (source === 'espn-import' && settings.sms === true));
  if (!email && !sms) return disabled;
  const choices = await contactPreferences(String(user._id), topic);
  return { email: email && choices.email, sms: sms && choices.sms };
}

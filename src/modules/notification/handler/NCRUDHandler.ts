import { Types } from 'mongoose';
import { deliverNotification } from '../services/NotificationDelivery.service';
import { CRUDHandler } from '../../../utils/baseCRUD';
import { ModelKey, ModelMap } from '../../../utils/ModelMap';
import Notification, { NotificationType } from '../model/Notification';

export class NCRUDHandler extends CRUDHandler<NotificationType> {
  private modelMap: Record<ModelKey, any> = ModelMap;
  constructor() {
    super(Notification);
  }

  async updateAll(userId: string, scope: object): Promise<{ success: boolean }> {
    // update all notifications to read for user
    const user = await this.modelMap['user'].findById(userId).lean();
    const profileRefValues = Object.values(user.profileRefs).filter(Boolean) as string[];

    await Notification.updateMany(
      {
        userTo: {
          $in: [user._id, ...profileRefValues],
        },
        opened: false,
        ...scope,
      },
      { $set: { opened: true } }
    );
    return { success: true };
  }
  /**
   * Custom method to alert users with notifications
   */
  async alertUsers(alertData: {
    alertType?: 'all' | 'team' | 'athlete';
    message: string;
    targetUserIds?: string[];
    deliveryMethod: 'broadcast' | 'specific';
    title: string;
    timestamp?: string;
  }): Promise<void> {
    const players = new Map<string, string>();
    const bellOnly = new Set<string>();
    const targets = [...new Set((alertData.targetUserIds ?? []).map(String))];
    const specific = targets.length > 0;
    if (!specific && alertData.deliveryMethod === 'specific') return;

    if (specific || alertData.alertType === 'all' || alertData.alertType === 'athlete') {
      // The alert desk sends profile IDs. Existing API clients may send user IDs.
      const ids = targets.filter(id => Types.ObjectId.isValid(id)).map(id => new Types.ObjectId(id));
      const filter = specific
        ? { $or: [{ _id: { $in: ids } }, { 'profileRefs.athlete': { $in: [...ids, ...targets] } }] }
        : { 'profileRefs.athlete': { $ne: null } };
      const users = await this.modelMap.user.find(filter).select('_id profileRefs.athlete').lean();
      const unresolved = new Set(targets);
      for (const user of users) {
        const userId = String(user._id);
        const athleteId = user.profileRefs?.athlete;
        if (athleteId && alertData.alertType !== 'team') players.set(userId, String(athleteId));
        else bellOnly.add(userId);
        unresolved.delete(userId);
        if (athleteId) unresolved.delete(String(athleteId));
      }
      // Team profile notifications stay in the shared portal bell.
      for (const id of unresolved) bellOnly.add(id);
    }
    if (!specific && (alertData.alertType === 'team' || alertData.alertType === 'all')) {
      const ids = await this.modelMap.user.find({ 'profileRefs.team': { $ne: null } }).distinct('_id');
      for (const id of ids) bellOnly.add(String(id));
    }

    const recipients = [...new Set([...players.keys(), ...bellOnly])];
    const eventId = alertData.timestamp || new Types.ObjectId().toString();
    // Bound concurrent lookups and provider requests for broadcasts.
    for (let i = 0; i < recipients.length; i += 20) {
      await Promise.all(recipients.slice(i, i + 20).map(userId => {
        const athleteId = players.get(userId);
        if (!athleteId) {
          return Notification.insertNotification(userId, null, alertData.title, alertData.message, 'system.alert');
        }
        return deliverNotification({
          type: 'system.alert', userId, athleteId, eventId, description: alertData.title, message: alertData.message,
        });
      }));
    }
  }
}

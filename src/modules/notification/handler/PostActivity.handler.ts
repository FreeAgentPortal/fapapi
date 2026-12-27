import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { deliverNotification } from '../services/NotificationDelivery.service';

interface PostActivity {
  kind: 'post.comment' | 'post.reaction';
  userId: string;
  athleteId: string;
  activityId: string;
  eventId: string;
}

export async function onPostActivity({ kind, userId, athleteId, activityId, eventId }: PostActivity) {
  if (!await AthleteModel.exists({ _id: athleteId, userId, isActive: { $ne: false }, isTestAccount: { $ne: true } })) return;
  const message = kind === 'post.comment' ? 'Someone commented on your post.' : 'Someone reacted to your post.';
  await deliverNotification({
    type: kind, userId, athleteId, entityId: activityId, eventId, message, dedupeKey: kind + ':' + eventId,
  });
}

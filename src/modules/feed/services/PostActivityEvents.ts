import { Types } from 'mongoose';
import { eventBus } from '../../../lib/eventBus';
import logger from '../../../utils/logger';
import { ActivityModel } from '../model/Activity.model';
import { PostModel } from '../model/Post.model';

// Feed interactions reference the activity, not the underlying post.
export async function publishPostActivity(kind: 'post.comment' | 'post.reaction', activityId: string, actorId: string, eventId: string) {
  try {
    const activity = await ActivityModel.findOne({
      _id: activityId, visibility: 'public', 'object.collection': { $in: ['posts', 'post'] },
    }).select('object');
    if (!activity || !Types.ObjectId.isValid(activity.object.id)) return;
    const post = await PostModel.findOne({
      _id: activity.object.id, visibility: 'public', isDeleted: { $ne: true },
      'moderation.status': { $ne: 'removed' }, 'profile.type': { $regex: /^athlete(profile)?$/i },
    }).select('userId profile allowComments');
    if (!post || !post.profile?.id || !Types.ObjectId.isValid(post.userId) || String(post.userId) === actorId) return;
    if (kind === 'post.comment' && post.allowComments === false) return;
    await eventBus.publish('feed.post.interaction', {
      kind, activityId, eventId, userId: String(post.userId), athleteId: String(post.profile.id),
    });
  } catch (err) {
    logger.warn({ err, activityId }, '[Feed] Could not deliver post activity.');
  }
}

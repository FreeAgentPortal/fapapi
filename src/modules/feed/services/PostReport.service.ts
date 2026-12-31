import mongoose from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { reportReasons } from '../model/PostReport.model';
import { visiblePost } from '../util/postVisibility';
import { reportPolicy, type Target } from '../util/moderationPolicy';
import { adjustComments, parentId, targetModels } from '../util/moderationTarget';
import { recordDecision } from './ModerationAction.service';

export async function submitContentReport(target: Target, activityId: string, reporterId: string,
  profiles: Record<string, string | null>, reason: unknown, details: unknown = '') {
  const { content, reports, scope } = targetModels(target);
  if (typeof reason !== 'string' || !reportReasons.includes(reason) || typeof details !== 'string' || details.length > 500) {
    throw new ErrorUtil('Choose a reason and provide at most 500 characters of detail.', 400);
  }
  if (reason === 'Other' && !details.trim()) throw new ErrorUtil('Describe the policy concern.', 400);

  return mongoose.connection.transaction(async session => {
    const visible = target.comment
      ? { postId: activityId, isDeleted: false, 'moderation.status': { $in: ['approved', 'pending', 'limited'] } }
      : visiblePost(false);
    const item = await content.findOne({ _id: target.id, ...visible })
      .select('userId createdAt profile.id authorId moderation.status moderation.updatedAt +moderation.moderatedAt').session(session);
    if (!item) throw new ErrorUtil('Content unavailable.', 404);
    if (String(item.userId) === reporterId || Object.values(profiles).some(id => id && String(id) === String(item.profile?.id))
      || item.authorId?.split(';')[0] === 'user:' + reporterId) {
      throw new ErrorUtil('You cannot report your own content.', 403);
    }
    const pending = { ...scope, reporterId, reviewedAt: null };
    if (await reports.exists(pending).session(session)) return false;

    // A visibility decision starts a fresh window. Each pending report represents one account.
    const now = new Date();
    const lastDecision = target.comment ? item.moderation?.moderatedAt : item.moderation?.updatedAt;
    const since = Math.max(now.getTime() - reportPolicy.windowMinutes * 60_000, lastDecision?.getTime() ?? 0);
    const recent = await reports.find({ ...scope, reviewedAt: null, createdAt: { $gt: new Date(since), $lte: now } })
      .select('_id').limit(reportPolicy.hideAt - 1).session(session);
    const count = recent.length + 1;
    const hide = count >= reportPolicy.hideAt;
    const escalation = hide
      ? { reportEscalation: 'auto-hidden', 'moderation.status': 'removed',
        [target.comment ? 'moderation.moderatedAt' : 'moderation.updatedAt']: now }
      : count >= reportPolicy.priorityAt ? { reportEscalation: 'priority' } : undefined;
    await content.updateOne({ _id: target.id }, {
      $inc: { pendingReportCount: 1 }, ...(escalation && { $set: escalation }),
    }, { session, timestamps: false });
    const [report] = await reports.create([{ ...pending, reason, details: details.trim(), createdAt: now }], { session });
    if (hide) {
      const postId = target.comment ? await parentId(activityId, session) : target.id;
      if (target.comment) await adjustComments(postId, item.moderation.status, 'removed', session);
      await recordDecision({ postId, ...scope, action: 'auto-hidden', previousStatus: item.moderation?.status,
        reportIds: [...recent.map(row => row._id), report._id] }, item, session);
    }
    return true;
  });
}

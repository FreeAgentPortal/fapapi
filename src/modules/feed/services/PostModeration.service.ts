import mongoose, { isObjectIdOrHexString } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { reportPolicy, reviewBatchSize, type Target, type Moderator } from '../util/moderationPolicy';
import { adjustComments, parentId, targetModels } from '../util/moderationTarget';
import { recordDecision } from './ModerationAction.service';

// One transaction applies the decision and resolves only the reports the moderator saw.
export async function decide(target: Target, action: unknown, reportIds: unknown, actor: Moderator, legacy = false) {
  const { content, reports, scope } = targetModels(target);
  if ((action !== 'limited' && action !== 'removed' && action !== 'clean' && action !== 'none')
    || !Array.isArray(reportIds) || reportIds.length > reviewBatchSize || (action === 'none' && !reportIds.length)
    || !reportIds.every(id => typeof id === 'string' && isObjectIdOrHexString(id))) {
    throw new ErrorUtil('Invalid decision or reports.', 400);
  }
  await mongoose.connection.transaction(async session => {
    const item = await content.findOne({ _id: target.id, isDeleted: { $ne: true } })
      .select('postId userId createdAt moderation.status +pendingReportCount +reportEscalation').session(session);
    if (!item) throw new ErrorUtil('Content unavailable.', 404);
    const now = new Date();
    if (reportIds.length) {
      const result = await reports.updateMany({ ...scope, _id: { $in: reportIds }, reviewedAt: null },
        { $set: { reviewedAt: now, reviewedBy: actor.moderatorId } }, { session });
      if (legacy && !result.modifiedCount) return;
      if (result.modifiedCount !== reportIds.length) throw new ErrorUtil('Reports changed. Refresh and review again.', 409);
    }
    const postId = target.comment ? await parentId(String(item.postId), session) : target.id;
    const previousStatus = item.moderation?.status;
    const status = target.comment && action === 'clean' ? 'approved' : action;
    const remaining = Math.max(0, (item.pendingReportCount ?? 0) - reportIds.length);
    const clear = action !== 'none' || (item.reportEscalation === 'priority' && remaining < reportPolicy.priorityAt);
    await content.updateOne({ _id: target.id }, {
      $set: {
        pendingReportCount: remaining,
        ...(action !== 'none' && { 'moderation.status': status,
          [target.comment ? 'moderation.moderatedAt' : 'moderation.updatedAt']: now }),
      },
      ...(clear && { $unset: { reportEscalation: 1 } }),
    }, { runValidators: true, session, timestamps: false });
    if (target.comment && action !== 'none') await adjustComments(postId, previousStatus, status, session);
    await recordDecision({ postId, ...scope, ...actor, action, previousStatus, reportIds }, item, session);
  });
}

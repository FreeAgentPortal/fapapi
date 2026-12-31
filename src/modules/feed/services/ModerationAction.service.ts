import { isObjectIdOrHexString, type ClientSession } from 'mongoose';
import { notifyAppeal, notifyModeration, type Outcome } from '../../notification/services/ModerationNotifications.service';
import { ModerationAction } from '../model/ModerationAction.model';
import { CommentReportModel, PostReportModel } from '../model/PostReport.model';

type Decision = {
  postId: string;
  commentId?: string;
  moderatorId?: string;
  moderatorName?: string;
  action: Outcome;
  previousStatus?: string;
  reportIds?: string[];
};

type Content = { userId?: unknown; createdAt?: Date; reportEscalation?: string };

// Retire the prior decision in the same transaction as a visibility change.
// A later appeal must never reverse a newer restriction.
export async function retireDecisions(target: { postId?: string; commentId?: string | null }, session: ClientSession) {
  const filter = { ...target, appealable: true };
  const pending = await ModerationAction.find({ ...filter, 'appeal.status': 'pending' })
    .select('authorId commentId action').session(session);
  await ModerationAction.updateMany({ ...filter, 'appeal.status': 'pending' }, {
    $set: { appealable: false, 'appeal.status': 'superseded', 'appeal.reviewedAt': new Date() },
  }, { session });
  await ModerationAction.updateMany(filter, { $set: { appealable: false } }, { session });
  for (const entry of pending) {
    await notifyAppeal(entry, 'superseded', session);
  }
}

export async function recordDecision(decision: Decision, item: Content, session: ClientSession, appealRestore = false) {
  const { postId, commentId, action, reportIds, previousStatus } = decision;
  const reports = commentId ? CommentReportModel : PostReportModel;
  const target = commentId ? { commentId } : { postId };
  // A deletion ends every pending report on this item. Capture recipients
  // before cleanup. Automatic hides leave reports pending for a real review.
  const recipients = action === 'delete'
    ? await reports.distinct('reporterId', { ...target, reviewedAt: null }).session(session)
    : action !== 'auto-hidden' && reportIds?.length
      ? await reports.distinct('reporterId', { ...target, _id: { $in: reportIds } }).session(session)
      : [];

  const wasHidden = previousStatus === 'removed' || (!!commentId && previousStatus === 'flagged');
  const changed = action === 'auto-hidden' || action === 'delete'
    || (action === 'removed' && (!wasHidden || item.reportEscalation === 'auto-hidden'))
    || (action === 'limited' && previousStatus !== 'limited')
    || (action === 'clean' && (wasHidden || previousStatus === 'limited'));
  const authorId = String(item.userId ?? '');
  const newDecision = changed && !(action === 'removed' && wasHidden);
  if (newDecision) {
    await retireDecisions(commentId ? { commentId } : action === 'delete' ? { postId } : { postId, commentId: null }, session);
  }
  const appealable = newDecision && action !== 'clean' && isObjectIdOrHexString(authorId) && authorId !== decision.moderatorId;
  const [entry] = await ModerationAction.create([{
    ...decision, ...(appealable && { authorId, appealable: true }),
  }], { session });
  if (appealRestore) return;
  await notifyModeration({
    kind: commentId ? 'comment' : 'post', outcome: action, wasHidden,
    appealActionId: appealable ? String(entry._id) : undefined,
    authorId: changed && authorId !== decision.moderatorId ? authorId : undefined,
    createdAt: item.createdAt, reporters: recipients.map(String),
  }, session);
}

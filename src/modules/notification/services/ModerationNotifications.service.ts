import { isObjectIdOrHexString, type ClientSession } from 'mongoose';
import Notification from '../model/Notification';

export const moderationAlerts = ['moderation.action', 'moderation.review', 'moderation.appeal'];
export type Outcome = 'auto-hidden' | 'limited' | 'removed' | 'clean' | 'none' | 'delete';

type Notice = {
  kind: 'post' | 'comment';
  outcome: Outcome;
  authorId?: string;
  appealActionId?: string;
  createdAt?: Date;
  reporters: string[];
  wasHidden: boolean;
};

function message({ kind, outcome, wasHidden }: Notice) {
  switch (outcome) {
    case 'auto-hidden': return { author: `Your ${kind} was automatically hidden pending review.` };
    case 'removed': return {
      author: wasHidden ? `Your ${kind} will stay hidden after review.` : `Our moderation team hid your ${kind}.`,
      reporter: wasHidden ? `The ${kind} will stay hidden.` : `We hid the ${kind}.`,
    };
    case 'limited': return {
      author: `We limited the reach of your ${kind}. It is available by direct link only.`,
      reporter: `We limited the reach of the ${kind}.`,
    };
    case 'clean': return {
      author: `We restored the visibility of your ${kind}.`,
      reporter: `We restored the visibility of the ${kind}.`,
    };
    case 'none': return { reporter: `We took no action on the ${kind}.` };
    case 'delete': return {
      author: `Our moderation team permanently deleted your ${kind}.`,
      reporter: `We permanently deleted the ${kind}.`,
    };
  }
}

// Account-only bell notices commit with the decision. No links to inaccessible
// content, excerpts, staff names or information about other participants.
export async function notifyModeration(input: Notice, session: ClientSession) {
  const text = message(input);
  const description = input.createdAt
    ? `Published ${input.createdAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`
    : '';
  const rows = [];
  if (text.author && isObjectIdOrHexString(input.authorId)) {
    rows.push({ userTo: input.authorId, userFrom: null, notificationType: 'moderation.action',
      message: text.author + (input.appealActionId ? ' You can appeal from My appeals in the feed.' : ''),
      appealActionId: input.appealActionId, description });
  }
  if (text.reporter) {
    for (const userTo of new Set(input.reporters)) {
      rows.push({ userTo, userFrom: null, notificationType: 'moderation.review',
        message: 'We reviewed your report. ' + text.reporter, description });
    }
  }
  if (rows.length) await Notification.insertMany(rows, { session, ordered: true });
}

export async function notifyAppeal(entry: { authorId: unknown; _id: unknown; commentId?: unknown; action: string },
  status: 'accepted' | 'denied' | 'superseded', session: ClientSession) {
  const kind = entry.commentId ? 'comment' : 'post';
  const message = status === 'superseded'
    ? `Your ${kind} appeal closed because the original decision no longer applies.`
    : status === 'denied' ? `We reviewed your ${kind} appeal and upheld the original decision.`
    : entry.action === 'delete' ? `We accepted your ${kind} appeal and overturned the decision. Permanently deleted content cannot be recovered.`
    : `We accepted your appeal and restored visibility for your ${kind}.`;
  await Notification.create([{ userTo: entry.authorId, userFrom: null, notificationType: 'moderation.appeal', appealActionId: entry._id,
    message, description: 'See My appeals in the feed for details.' }], { session });
}

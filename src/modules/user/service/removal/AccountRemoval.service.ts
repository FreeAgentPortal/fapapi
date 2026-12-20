import mongoose, { Types, ClientSession } from 'mongoose';
import { ErrorUtil } from '../../../../middleware/ErrorUtil';
import { AccountRemoval } from '../../model/AccountRemoval';
import User from '../../../auth/model/User';
import Billing from '../../../auth/model/BillingAccount';
import Admin from '../../../profiles/admin/model/AdminModel';
import { AthleteModel } from '../../../profiles/athlete/models/AthleteModel';
import { ConversationModel } from '../../../messaging/models/Conversation';
import { athleteBilling, paymentsOutstanding, removePaymentCustomers } from '../../../payment/services/AccountRemovalBilling';
import { removeAthleteUploads, UploadCleanupError } from '../../../upload/services/RemoveAthleteUploads';
import { disconnectAccount } from '../../../../socket/socketConnection';
import { clearAthleteData, personalPosts } from './clearAthleteData';

type Id = Types.ObjectId;
const db = () => mongoose.connection.db!;
const pending = 'Waiting for a payment to finish or be reconciled. Billing is stopped.';

export async function assertUnprotected(userId: Id, actor: Id, session?: ClientSession) {
  if (userId.equals(actor)) throw new ErrorUtil('You cannot delete your own account.', 403);
  const user = await User.findById(userId).select('+accessKey').session(session ?? null).lean();
  if (!user) throw new ErrorUtil('Account not found.', 404);
  if (user.profileRefs?.admin || await Admin.exists({ user: userId }).session(session ?? null)) {
    throw new ErrorUtil('Remove this account’s admin profile in Admin Management first.', 409);
  }
  return user;
}

async function target(userId: Id, athlete: Id, actor: Id, session?: ClientSession) {
  const user = await assertUnprotected(userId, actor, session);
  const profile = await AthleteModel.findOne({ _id: athlete, userId }).session(session ?? null).lean();
  if (!profile || (user.profileRefs?.athlete && String(user.profileRefs.athlete) !== String(athlete))) {
    throw new ErrorUtil('The athlete and login no longer match.', 409);
  }
  // A non-admin login should have a single personal profile. Fail closed on inconsistent ownership.
  if (Object.entries(user.profileRefs ?? {}).some(([role, ref]) => ref && !['team', 'athlete'].includes(role)) ||
      await AthleteModel.exists({ userId, _id: { $ne: athlete } }).session(session ?? null)) {
    throw new ErrorUtil('Unexpected additional profile. Resolve account ownership before deletion.', 409);
  }
  return user;
}

export async function removalPreview(userId: Id, athlete: Id, actor: Id) {
  const job = await AccountRemoval.findOne({ _id: userId, athlete }).lean();
  if (job) return { status: job.status, message: job.message };
  await target(userId, athlete, actor);
  const [posts, conversations, billingAccounts] = await Promise.all([
    db().collection('posts').countDocuments(personalPosts(userId, athlete)),
    ConversationModel.countDocuments({ 'participants.athlete': athlete }),
    Billing.countDocuments(athleteBilling(athlete)),
  ]);
  return { status: 'ready', posts, conversations, billingAccounts };
}

export async function requestRemoval(userId: Id, athlete: Id, actor: Id, confirmation: string) {
  if (userId.equals(actor)) throw new ErrorUtil('You cannot delete your own account.', 403);
  await mongoose.connection.transaction(async session => {
    const existing = await AccountRemoval.findById(userId).session(session).lean();
    if (existing) {
      if (!existing.athlete.equals(athlete)) throw new ErrorUtil('Removal target mismatch.', 409);
      return;
    }
    const user = await target(userId, athlete, actor, session);
    if (!user.email || confirmation !== user.email) throw new ErrorUtil('Enter the exact sign-in email to confirm deletion.', 400);
    await AccountRemoval.create([{ _id: userId, athlete, requestedBy: actor, status: 'queued' }], { session });
    await User.updateOne({ _id: userId }, {
      $set: { isActive: false, pendingRemoval: true },
      $unset: { resetPasswordToken: 1, resetPasswordExpire: 1, emailVerificationToken: 1 },
    }, { session });
    await AthleteModel.updateOne({ _id: athlete }, { $set: { isActive: false } }, { session });
    await Billing.updateMany(athleteBilling(athlete), {
      $set: { pendingRemoval: true, pendingCancellation: true, status: 'inactive' },
      $unset: { scheduledPlanChange: 1 },
    }, { session });
  });
  disconnectAccount(String(userId));
  await processRemoval(userId);
  return removalPreview(userId, athlete, actor);
}

export async function processRemoval(userId: Id) {
  const lease = new Types.ObjectId();
  const job = await AccountRemoval.findOneAndUpdate({
    _id: userId, status: { $ne: 'complete' },
    $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date() } }],
  }, { $set: { lease, leaseUntil: new Date(Date.now() + 15 * 60_000), status: 'processing', message: 'Removing account data…' } },
  { returnDocument: 'after' }).lean();
  if (!job) return;
  const { athlete, requestedBy } = job;
  const checkpoint = (status: 'failed' | 'pending', message: string) => AccountRemoval.updateOne(
    { _id: userId, lease }, { $set: { status, message }, $unset: { lease: 1, leaseUntil: 1 } });
  let step = 'account checks';
  try {
    const user = await target(userId, athlete, requestedBy);
    if (!user.pendingRemoval) throw new Error('Unexpected removal state');
    if (await paymentsOutstanding(athlete)) {
      await checkpoint('pending', pending);
      return;
    }
    step = 'payment provider cleanup';
    await removePaymentCustomers(athlete, userId);
    step = 'uploaded file cleanup';
    await removeAthleteUploads(userId, athlete, user.accessKey);
    step = 'data cleanup';
    await mongoose.connection.transaction(async session => {
      const current = await target(userId, athlete, requestedBy, session);
      if (!current.pendingRemoval || await paymentsOutstanding(athlete, session)) throw new Error('Billing state changed');
      const accounts = await Billing.find(athleteBilling(athlete)).select('credits').session(session).lean();
      const closingBalances = accounts.map(account => ({ billingAccountId: account._id, credits: account.credits ?? 0 }));
      const locked = await AccountRemoval.updateOne({ _id: userId, lease }, {
        $set: { status: 'complete', message: 'Account removed.', finishedAt: new Date(), closingBalances },
        $unset: { lease: 1, leaseUntil: 1 },
      }, { session });
      if (!locked.matchedCount) throw new Error('Removal lease changed');
      await clearAthleteData(userId, athlete, current.email, session);
      await Billing.deleteMany(athleteBilling(athlete), { session });
      await AthleteModel.deleteOne({ _id: athlete, userId }, { session });
      const removed = await User.deleteOne({ _id: userId, pendingRemoval: true }, { session });
      if (removed.deletedCount !== 1) throw new Error('Removal target changed');
    });
  } catch (err) {
    const detail = err instanceof UploadCleanupError ? err.message : '';
    console.error('[AccountRemoval]', String(userId), step, detail || (err instanceof Error ? err.name : 'unknown error'));
    const reason = detail ? ' ' + detail + '.' : '';
    await checkpoint('failed', 'Deletion paused during ' + step + '.' + reason + ' Billing remains stopped. Retry after checking the issue.');
  }
}

export async function resumeRemovals() {
  const jobs = await AccountRemoval.find({ $or: [
    { status: { $in: ['queued', 'pending'] } },
    { status: 'processing', leaseUntil: { $lte: new Date() } },
  ] }).sort({ updatedAt: 1 }).limit(25).lean();
  for (const job of jobs) await processRemoval(job._id);
}

import { isObjectIdOrHexString, type ClientSession } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import BillingAccount from '../model/BillingAccount';
import BillingCreditEntry from '../model/BillingCreditEntry';
import type { UserType } from '../model/User';

type Adjustment = {
  kind: 'adjustment';
  expectedBalanceCents: number;
  newBalanceCents: number;
  reason: string;
  actorId: string;
  actorName: string;
};

type Renewal = {
  kind: 'renewal';
  creditsCents: number;
  attemptId: string;
  nextBillingDate: Date;
  receiptId: string;
};

function validBalance(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    && Math.round((value / 100) * 100) === value;
}

export class BillingCreditLedger {
  static async adjust(id: string, actor: Pick<UserType, '_id' | 'fullName' | 'firstName' | 'lastName'>, body: unknown) {
    if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid billing account.', 400);
    if (!actor?._id) throw new ErrorUtil('An authenticated administrator is required.', 403);
    const { expectedBalanceCents, newBalanceCents, reason } = (body ?? {}) as Record<string, unknown>;
    if (!validBalance(expectedBalanceCents) || !validBalance(newBalanceCents)) {
      throw new ErrorUtil('Balances must be non-negative amounts in whole cents.', 400);
    }
    if (expectedBalanceCents === newBalanceCents) throw new ErrorUtil('Enter a different credit balance.', 400);
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
      throw new ErrorUtil('Enter a reason of up to 500 characters.', 400);
    }
    const change: Adjustment = {
      kind: 'adjustment', newBalanceCents, expectedBalanceCents, reason: reason.trim(),
      actorId: String(actor._id),
      actorName: actor.fullName?.trim() || [actor.firstName, actor.lastName].filter(Boolean).join(' ') || String(actor._id),
    };
    return BillingAccount.db.transaction(session => this.applyChange(id, change, session));
  }

  static async settleRenewal(id: string, renewal: Omit<Renewal, 'kind'>, session: ClientSession) {
    if (!validBalance(renewal.creditsCents) || !renewal.creditsCents || !renewal.receiptId) {
      throw new Error('Credit settlement requires a positive amount and a receipt.');
    }
    return this.applyChange(id, { ...renewal, kind: 'renewal' }, session);
  }

  private static async applyChange(id: string, change: Adjustment | Renewal, session: ClientSession) {
    if (!session.inTransaction()) throw new Error('Credit changes require a transaction.');
    const account = await BillingAccount.findById(id).select('credits smartRetries.creditsCents').session(session).lean();
    if (!account) throw new ErrorUtil('Billing account not found.', 404);
    const beforeCents = Math.round((account.credits ?? 0) * 100);
    const manual = change.kind === 'adjustment';
    const afterCents = manual ? change.newBalanceCents : beforeCents - change.creditsCents;
    if (!validBalance(beforeCents) || !validBalance(afterCents) || (manual && change.expectedBalanceCents !== beforeCents)) {
      throw new ErrorUtil('The credit balance changed. Refresh billing details and try again.', 409);
    }
    if (manual && afterCents < (account.smartRetries?.creditsCents ?? 0)) {
      throw new ErrorUtil('These credits are reserved for an outstanding payment.', 409);
    }
    const filter = manual ? { _id: id } : {
      _id: id, 'smartRetries.attemptId': change.attemptId, 'smartRetries.status': 'processing',
      'smartRetries.creditsCents': change.creditsCents,
    };
    const balance = { credits: afterCents / 100 };
    const update = manual ? { $set: balance } : {
      $set: { ...balance, nextBillingDate: change.nextBillingDate, status: 'active', needsUpdate: false },
      $unset: { smartRetries: 1 },
    };
    const result = await BillingAccount.updateOne(filter, update, { session, runValidators: true });
    if (!result.matchedCount) throw new ErrorUtil('The billing account changed during settlement.', 409);
    const [entry] = await BillingCreditEntry.create([{
      billingAccountId: id, kind: change.kind, beforeCents, changeCents: afterCents - beforeCents, afterCents,
      actorId: manual ? change.actorId : undefined,
      actorName: manual ? change.actorName : 'Automatic billing',
      reason: manual ? change.reason : 'Applied to subscription renewal',
      receiptId: manual ? undefined : change.receiptId,
    }], { session });
    return entry;
  }

  static async history(id: string, page: number) {
    if (!isObjectIdOrHexString(id) || !Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw new ErrorUtil('Invalid account or ledger page.', 400);
    }
    const limit = 10;
    const entries = await BillingCreditEntry.find({ billingAccountId: id })
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit + 1).lean();
    return { entries: entries.slice(0, limit), hasMore: entries.length > limit };
  }
}

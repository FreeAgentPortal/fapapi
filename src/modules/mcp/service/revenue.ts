import Billing from '../../auth/model/BillingAccount';
import Receipt from '../../payment/models/Receipt';
import { buildSubscriptionReceiptQuery } from '../../payment/utils/subscriptionRevenue';
import { MonthlyRevenueForecastService } from '../../payment/services/MonthlyRevenueForecastService';
import { SubscriptionRevenueReportHandler } from '../../payment/handlers/SubscriptionRevenueReport.handler';
import { requireAccess } from './permissions';

const paid = new Set(['success', 'succeeded', 'completed']);
const cents = (amount: number) => Math.round(amount * 100);
const cycle = (row: any) => String(row.billingAccountId) + '/' + row.renewalDue.toISOString();

// A retry is another attempt on a renewal. Never infer a recovery from the next
// unrelated successful charge or combine local and Stripe failure counts.
export function summarize(rows: any[], settlements: any[], current: any[]) {
  const failures = rows.filter((row) => row.status === 'failed');
  const owners = new Set(failures.filter((row) => row.billingAccountId).map((row) => String(row.billingAccountId)));
  const known = failures.filter((row) => row.renewalDue && row.billingAccountId);
  const cycles = new Map(known.map((row) => [cycle(row), row]));
  const successes = new Set(settlements.filter((x) => x.renewalDue && paid.has(x.status)).map(cycle));
  const open = new Map(
    current
      .filter(
        (x) =>
          x.smartRetries?.dueDate &&
          Number.isSafeInteger(x.smartRetries.amountCents) &&
          ['retrying', 'exhausted', 'recovery_pending'].includes(x.smartRetries.status)
      )
      .map((x) => [cycle({ billingAccountId: x._id, renewalDue: x.smartRetries.dueDate }), x.smartRetries.amountCents])
  );
  let recovered = 0,
    unpaid = 0,
    outstanding = 0,
    unknown = 0;
  for (const key of cycles.keys()) {
    if (successes.has(key)) recovered++;
    else if (open.has(key)) {
      unpaid++;
      outstanding += open.get(key)!;
    } else unknown++;
  }
  return {
    failedAttempts: failures.length,
    subscriptionsAffected: owners.size,
    repeatAttempts: known.length - cycles.size,
    recoveredRenewals: recovered,
    confirmedUnpaidRenewals: unpaid,
    confirmedOutstandingUSD: outstanding / 100,
    unclassifiedAttempts: failures.length - known.length,
    unknownRenewalOutcomes: unknown,
    complete: failures.length === known.length && unknown === 0,
    localSuccessfulReceiptUSD: rows.reduce((sum, r) => sum + (paid.has(r.status) ? cents(r.amount) : 0), 0) / 100,
  };
}

export async function report(month?: string) {
  const now = new Date();
  const start = month
    ? new Date(month + '-01T00:00:00Z')
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  requireAccess(start <= now, 'Choose a completed or current month.');
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  const [rows, forecast, pending] = await Promise.all([
    Receipt.find({ ...buildSubscriptionReceiptQuery(start, end), currency: 'USD' })
      .select('billingAccountId amount status renewalDue')
      .lean(),
    MonthlyRevenueForecastService.getSnapshot(start),
    Billing.countDocuments({ status: { $in: ['active', 'trialing'] }, pendingCancellation: true }),
  ]);
  const ids = rows.filter((r) => r.status === 'failed' && r.renewalDue).map((r) => r.billingAccountId);
  const [settlements, active] = await Promise.all([
    Receipt.find({
      billingAccountId: { $in: ids },
      renewalDue: { $ne: null },
      type: 'payment',
      currency: 'USD',
      status: { $in: [...paid] },
    })
      .select('billingAccountId status renewalDue')
      .lean(),
    Billing.find({ _id: { $in: ids } })
      .select('smartRetries.dueDate smartRetries.status smartRetries.amountCents')
      .lean(),
  ]);
  // Preserve local history when the external reconciliation provider is unavailable.
  const live = process.env.STRIPE_SECRET_KEY
    ? await new SubscriptionRevenueReportHandler().generateReport(now).catch(() => null)
    : null;
  const currentStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [baseline, receipts] = live
    ? [null, []]
    : await Promise.all([
        MonthlyRevenueForecastService.getSnapshot(currentStart),
        Receipt.find({ ...buildSubscriptionReceiptQuery(currentStart, now, { successfulOnly: true }), currency: 'USD' })
          .select('status amount')
          .lean(),
      ]);
  return {
    asOf: now,
    timezone: 'UTC',
    start,
    endExclusive: end,
    forecastUSD: forecast?.collectible ?? null,
    forecastSource: forecast?.source ?? null,
    ...summarize(rows, settlements, active),
    pendingCancellationsNow: pending,
    reconciliationAvailable: !!live,
    currentMonth: live?.currentMonth ?? {
      expected: { amount: baseline?.collectible ?? null, source: baseline?.source ?? null },
      localSuccessfulReceiptUSD: summarize(receipts, [], []).localSuccessfulReceiptUSD,
      actual: null,
    },
    nextMonth: live?.nextMonthProjection ?? null,
  };
}

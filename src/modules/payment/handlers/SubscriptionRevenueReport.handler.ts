import Stripe from 'stripe';
import BillingAccount from '../../auth/model/BillingAccount';
import Receipt from '../models/Receipt';
import { MonthlyRevenueForecastService } from '../services/MonthlyRevenueForecastService';
import { calculatePlanCycleAmount } from '../utils/billingPlanUtils';
import { classifyProjectionBilling, type ProjectionBillingAccount } from '../utils/yearlyRevenueProjection';
import { buildSubscriptionReceiptQuery, isSubscriptionProration } from '../utils/subscriptionRevenue';
import { StripeSubscriptionReconciliation } from '../classes/StripeSubscriptionReconciliation';

type BillingCycle = 'monthly' | 'yearly';

type RevenueBucket = {
  amount: number;
  subscriptions: number;
};

type RevenueBreakdown = Record<BillingCycle, RevenueBucket>;

const SUCCESSFUL_RECEIPT_STATUSES = new Set(['success', 'succeeded', 'completed']);

export class SubscriptionRevenueReportHandler {
  private readonly stripeReconciliation: StripeSubscriptionReconciliation;

  constructor(stripe?: Stripe) {
    this.stripeReconciliation = new StripeSubscriptionReconciliation(stripe);
  }

  public async generateReport(now: Date = new Date()) {
    const currentMonthStart = this.startOfUtcMonth(now);
    const nextMonthStart = this.addUtcMonths(currentMonthStart, 1);
    const followingMonthStart = this.addUtcMonths(currentMonthStart, 2);

    const [snapshot, subscriptionReceipts, activeBillings] = await Promise.all([
      MonthlyRevenueForecastService.getSnapshot(now),
      Receipt.find(buildSubscriptionReceiptQuery(currentMonthStart, nextMonthStart))
        .select('billingAccountId amount currency status planInfo processor transactionDate description revenueCategory')
        .sort({ transactionDate: 1 })
        .lean(),
      BillingAccount.find({
        status: { $in: ['active', 'trialing'] },
        plan: { $exists: true, $ne: null },
      })
        .select('_id profileType status plan isYearly nextBillingDate credits vaulted needsUpdate pendingCancellation scheduledPlanChange')
        .populate('plan')
        .populate('scheduledPlanChange.plan')
        .lean(),
    ]);

    // The live billing mix includes new signups and prorations. Keep it separate from the saved forecast.
    const activityByBillingAccount = new Map<string, { amount: number; cycle: BillingCycle }>();
    const proratedObligations = new Map<string, { amount: number; cycle: BillingCycle }>();
    for (const receipt of subscriptionReceipts as any[]) {
      if (isSubscriptionProration(receipt)) {
        const targetPlanId = receipt.planInfo?.planId ? String(receipt.planInfo.planId) : receipt.description ?? 'unknown-plan';
        proratedObligations.set(`${receipt.billingAccountId}:${targetPlanId}`, {
          amount: this.asMoney(receipt.amount),
          cycle: this.toBillingCycle(receipt.planInfo?.billingCycle),
        });
        continue;
      }
      activityByBillingAccount.set(String(receipt.billingAccountId), {
        amount: this.asMoney(receipt.amount),
        cycle: this.toBillingCycle(receipt.planInfo?.billingCycle),
      });
    }

    const billingAccountIds = new Set(subscriptionReceipts.map(receipt => String(receipt.billingAccountId)));
    const projectionBreakdown = this.emptyBreakdown();
    let atRiskAmount = 0;
    let atRiskSubscriptions = 0;
    let normalizedMrr = 0;
    let activeMonthlySubscriptions = 0;
    let activeYearlySubscriptions = 0;

    for (const billing of activeBillings as unknown as ProjectionBillingAccount[]) {
      const eligibility = classifyProjectionBilling(billing, now);
      if ('excluded' in eligibility) continue;
      const { dueDate, atRisk } = eligibility;
      if (dueDate >= nextMonthStart && dueDate < followingMonthStart) {
        const projected = this.getScheduledBillingAmount(billing, dueDate);
        if (projected.amount > 0) {
          if (atRisk) {
            atRiskAmount += projected.amount;
            atRiskSubscriptions += 1;
          } else {
            this.addToBreakdown(projectionBreakdown, projected.cycle, projected.amount);
          }
        }
      }
      if (atRisk) continue;
      const billingId = String(billing._id);
      if (dueDate < nextMonthStart && !activityByBillingAccount.has(billingId)) {
        billingAccountIds.add(billingId);
        activityByBillingAccount.set(billingId, this.getScheduledBillingAmount(billing, dueDate));
      }
      const cycleAmount = calculatePlanCycleAmount(billing.plan, Boolean(billing.isYearly));
      if (cycleAmount <= 0) continue;
      if (billing.isYearly) {
        normalizedMrr += cycleAmount / 12;
        activeYearlySubscriptions += 1;
      } else {
        normalizedMrr += cycleAmount;
        activeMonthlySubscriptions += 1;
      }
    }

    const activityBreakdown = this.emptyBreakdown();
    for (const activity of activityByBillingAccount.values()) {
      this.addToBreakdown(activityBreakdown, activity.cycle, activity.amount);
    }
    const prorationBreakdown = this.emptyBreakdown();
    for (const proration of proratedObligations.values()) {
      this.addToBreakdown(activityBreakdown, proration.cycle, proration.amount);
      this.addToBreakdown(prorationBreakdown, proration.cycle, proration.amount);
    }

    const stripePaymentIntentIds = new Set(
      (subscriptionReceipts as any[])
        .filter((receipt) => SUCCESSFUL_RECEIPT_STATUSES.has(receipt.status) && receipt.processor?.name === 'stripe')
        .map((receipt) => receipt.processor?.transactionId)
        .filter((transactionId): transactionId is string => Boolean(transactionId && transactionId !== 'N/A'))
    );
    const prorationPaymentIntentIds = new Set(
      (subscriptionReceipts as any[])
        .filter(
          (receipt) =>
            isSubscriptionProration(receipt) &&
            SUCCESSFUL_RECEIPT_STATUSES.has(receipt.status) &&
            receipt.processor?.name === 'stripe'
        )
        .map((receipt) => receipt.processor?.transactionId)
        .filter((transactionId): transactionId is string => Boolean(transactionId && transactionId !== 'N/A'))
    );

    const stripeResult = await this.stripeReconciliation.reconcilePeriod(
      currentMonthStart,
      nextMonthStart,
      stripePaymentIntentIds,
      prorationPaymentIntentIds
    );
    const stripeSummary = stripeResult.summary;

    const failedReceipts = (subscriptionReceipts as any[]).filter((receipt) => receipt.status === 'failed');
    const failedAmount = failedReceipts.reduce((sum, receipt) => sum + this.asMoney(receipt.amount), 0);

    // A saved zero is a valid baseline. Never replace a missing snapshot with live receipts.
    const expectedAmount = snapshot?.collectible ?? null;
    const projectedAmount = this.breakdownTotal(projectionBreakdown);

    return {
      generatedAt: now.toISOString(),
      timezone: 'UTC',
      currency: 'USD',
      currentMonth: {
        period: this.period(currentMonthStart, nextMonthStart),
        expected: {
          amount: expectedAmount,
          charges: snapshot?.collectibleCharges ?? null,
          source: snapshot?.source ?? null,
          capturedAt: snapshot?.capturedAt.toISOString() ?? null,
        },
        billingActivity: {
          amount: this.asMoney(this.breakdownTotal(activityBreakdown)),
          subscriptions: billingAccountIds.size,
          breakdown: activityBreakdown,
          proratedSubscriptionCharges: {
            amount: this.asMoney(this.breakdownTotal(prorationBreakdown)),
            charges: proratedObligations.size,
            breakdown: prorationBreakdown,
          },
          source: 'Local subscription receipts plus billing accounts still scheduled in the period',
        },
        actual: {
          ...stripeSummary,
          source: 'Stripe charges matched to local subscription receipts',
        },
        variance: {
          gross: expectedAmount === null ? null : this.asMoney(stripeSummary.grossCaptured - expectedAmount),
          net: expectedAmount === null ? null : this.asMoney(stripeSummary.netReceived - expectedAmount),
        },
        failedPayments: {
          count: failedReceipts.length,
          amount: this.asMoney(failedAmount),
          stripeFailedChargeAttempts: stripeSummary.failedChargeAttempts,
          source: 'Local subscription receipts; Stripe charge failures are shown separately for reconciliation',
        },
      },
      nextMonthProjection: {
        period: this.period(nextMonthStart, followingMonthStart),
        scheduledCashCollections: {
          amount: this.asMoney(projectedAmount),
          subscriptions: projectionBreakdown.monthly.subscriptions + projectionBreakdown.yearly.subscriptions,
          breakdown: projectionBreakdown,
        },
        collectionRisk: {
          amount: this.asMoney(atRiskAmount),
          subscriptions: atRiskSubscriptions,
          reason: 'Pending cancellations are excluded from next month’s scheduled collections.',
        },
        normalizedMonthlyRecurringRevenue: {
          amount: this.asMoney(normalizedMrr),
          activeSubscriptions: activeMonthlySubscriptions + activeYearlySubscriptions,
          monthlySubscriptions: activeMonthlySubscriptions,
          yearlySubscriptions: activeYearlySubscriptions,
          explanation: 'Annual plan cycle amounts are divided by 12; scheduled cash collections include the full annual charge only when it renews next month',
        },
      },
    };
  }

  private getScheduledBillingAmount(billing: ProjectionBillingAccount, billingDate: Date): { amount: number; cycle: BillingCycle } {
    const scheduledChange = billing.pendingCancellation ? undefined : billing.scheduledPlanChange;
    const useScheduledChange =
      scheduledChange?.plan &&
      scheduledChange.effectiveDate &&
      new Date(scheduledChange.effectiveDate).getTime() <= new Date(billingDate).getTime();

    const plan = useScheduledChange ? scheduledChange.plan : billing.plan;
    const isYearly = useScheduledChange ? Boolean(scheduledChange.isYearly) : Boolean(billing.isYearly);
    const cycleAmount = calculatePlanCycleAmount(plan, isYearly);
    const credits = Number(billing.credits ?? 0);
    const amount = Math.max(0, cycleAmount - (Number.isFinite(credits) ? credits : 0));

    return {
      amount: this.asMoney(amount),
      cycle: isYearly ? 'yearly' : 'monthly',
    };
  }

  private emptyBreakdown(): RevenueBreakdown {
    return {
      monthly: { amount: 0, subscriptions: 0 },
      yearly: { amount: 0, subscriptions: 0 },
    };
  }

  private addToBreakdown(breakdown: RevenueBreakdown, cycle: BillingCycle, amount: number) {
    breakdown[cycle].amount = this.asMoney(breakdown[cycle].amount + amount);
    breakdown[cycle].subscriptions += 1;
  }

  private breakdownTotal(breakdown: RevenueBreakdown): number {
    return breakdown.monthly.amount + breakdown.yearly.amount;
  }

  private toBillingCycle(value: unknown): BillingCycle {
    return value === 'yearly' ? 'yearly' : 'monthly';
  }

  private startOfUtcMonth(date: Date): Date {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  }

  private addUtcMonths(date: Date, months: number): Date {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  }

  private period(start: Date, end: Date) {
    return { start: start.toISOString(), endExclusive: end.toISOString() };
  }

  private asMoney(amount: number): number {
    return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
  }
}

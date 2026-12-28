import BillingAccount, { BillingAccountType } from '../../auth/model/BillingAccount';
import type { ClientSession } from 'mongoose';
import Receipt, { ReceiptType } from '../models/Receipt';
import PaymentProcessorFactory from '../factory/PaymentProcessorFactory';
import PlanSchema from '../../auth/model/PlanSchema';
import PaymentProcessor from '../classes/PaymentProcess';
import { eventBus } from '../../../lib/eventBus';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { applyBillingPlanSnapshot, calculateNextRenewalBillingDate, calculatePlanCycleAmount } from '../utils/billingPlanUtils';
import logger from '../../../utils/logger';
import type { ReceiptRevenueCategory } from '../utils/subscriptionRevenue';
import { RoleRegistry } from '../../auth/utils/RoleRegistry';
import { AgentSeatManager } from '../../profiles/agent/utils/AgentSeatManager';
import SmartRetriesService from '../services/SmartRetriesService';
import { MonthlyRevenueForecastService } from '../services/MonthlyRevenueForecastService';

type BillingChargeOptions = {
  updateBillingDate?: boolean;
  nextBillingDate?: Date;
  description?: string;
  failureMutationMode?: 'standard' | 'none';
  planOverride?: any;
  revenueCategory?: ReceiptRevenueCategory;
};

export default class PaymentProcessingHandler {
  private static processor = null as PaymentProcessor | null;

  constructor() {
    // initialization of instance
    if (!PaymentProcessingHandler.processor) {
      PaymentProcessingHandler.processor = new PaymentProcessorFactory().smartChooseProcessor().then((res) => {
        if (!res.processor) {
          throw new Error('No payment processor is configured');
        }
        console.info('Using payment processor:', res.processor.getProcessorName());
        return res.processor as PaymentProcessor;
      }) as unknown as PaymentProcessor;
    }
  }

  public static async processScheduledPayments(): Promise<{ success: boolean; message: string; results?: any }> {
    try {
      console.info('[PaymentProcessingHandler] Starting scheduled payment processing...');
      await MonthlyRevenueForecastService.initializeSafely();
      await SmartRetriesService.expireRetries();
      await SmartRetriesService.reportBlockedAttempts();
      if (!this.processor) {
        this.processor = await new PaymentProcessorFactory().smartChooseProcessor().then((res) => {
          if (!res.processor) {
            throw new Error('No payment processor is configured');
          }
          return res.processor as PaymentProcessor;
        });
      }

      const appliedPlanChanges = await this.applyDueScheduledPlanChanges();
      if (appliedPlanChanges > 0) {
        console.info(`[PaymentProcessingHandler] Applied ${appliedPlanChanges} scheduled plan changes before billing.`);
      }

      // Get all profiles due for payment
      const profilesDue = await this.getProfilesDueForPayment();

      // Get all profiles whose billing date has been reached and want to cancel
      const profilesPendingCancellation = await this.getProfilesPendingCancellation();

      if (profilesDue.length === 0 && profilesPendingCancellation.length === 0) {
        console.info('[PaymentProcessingHandler] No profiles due for payment.');
        return { success: true, message: 'No profiles due for payment.' };
      }

      console.info(`[PaymentProcessingHandler] Found ${profilesDue.length} profiles due for payment.`);
      const results = {
        total: profilesDue.length,
        successful: 0,
        failed: 0,
        cancelled: 0,
        skipped: 0,
        errors: [] as string[],
      };
      // if we still dont have a processor here, we have a big problem
      if (!this.processor) {
        throw new Error('No payment processor is configured');
      }
      // Process each profile
      for (const profile of profilesDue) {
        try {
          const result = await this.collectRenewal(String(profile._id), this.processor);
          if (result.skipped) {
            results.skipped++;
          } else if (result.success) {
            results.successful++;
          } else {
            results.failed++;
            results.errors.push(`Profile ${profile._id}: ${result.message}`);
          }
        } catch (error: any) {
          results.failed++;
          results.errors.push(`Profile ${profile._id}: ${error.message}`);
          console.error(`[PaymentProcessingHandler] Error processing profile ${profile._id}:`, error);
        }
      }

      // Finalize cancellations for accounts whose billing period has ended
      if (profilesPendingCancellation.length > 0) {
        console.info(`[PaymentProcessingHandler] Finalizing ${profilesPendingCancellation.length} pending cancellations.`);
        for (const profile of profilesPendingCancellation) {
          try {
            await this.finalizeAccountCancellation(profile);
            results.cancelled++;
          } catch (error: any) {
            results.errors.push(`Cancellation for ${profile._id}: ${error.message}`);
            console.error(`[PaymentProcessingHandler] Error finalizing cancellation for profile ${profile._id}:`, error);
          }
        }
      }

      console.info('[PaymentProcessingHandler] Scheduled payments processing completed.', results);

      return {
        success: true,
        message: `Processed ${results.total} profiles: ${results.successful} successful, ${results.failed} failed, ${results.cancelled} cancelled.`,
        results,
      };
    } catch (error: any) {
      console.error('[PaymentProcessingHandler] Error processing scheduled payments:', error);
      return { success: false, message: 'Error processing scheduled payments: ' + error.message };
    }
  }

  public static async getProfilesDueForPayment(): Promise<BillingAccountType[]> {
    try {
      console.info('[PaymentProcessingHandler] Fetching profiles due for payment...');

      const currentDate = new Date();

      const profilesDue = await BillingAccount.find(SmartRetriesService.dueFilter(currentDate))
        .populate('plan')
        .populate('payor')
        .lean();

      // Filter out free plans (price = 0)
      const paidProfilesDue = profilesDue.filter((profile: any) => {
        return profile.smartRetries || (profile.plan && profile.plan.price > 0);
      });

      console.info(`[PaymentProcessingHandler] Found ${paidProfilesDue.length} profiles due for payment.`);
      return paidProfilesDue as BillingAccountType[];
    } catch (error: any) {
      console.error('[PaymentProcessingHandler] Error fetching profiles due for payment:', error);
      return [];
    }
  }

  public static async getProfilesPendingCancellation(): Promise<BillingAccountType[]> {
    try {
      const profiles = await BillingAccount.find({
        pendingCancellation: true,
        pendingRemoval: { $ne: true },
        nextBillingDate: { $lte: new Date() },
        status: { $in: ['active', 'trialing', 'suspended'] },
        'smartRetries.status': { $nin: ['processing', 'review'] },
      })
        .populate('plan')
        .populate('payor')
        .lean();

      console.info(`[PaymentProcessingHandler] Found ${profiles.length} profiles pending cancellation.`);
      return profiles as BillingAccountType[];
    } catch (error: any) {
      console.error('[PaymentProcessingHandler] Error fetching profiles pending cancellation:', error);
      return [];
    }
  }

  public static async applyDueScheduledPlanChanges(): Promise<number> {
    try {
      const now = new Date();
      const billings = await BillingAccount.find({
        'scheduledPlanChange.effectiveDate': { $lte: now },
        pendingCancellation: { $ne: true },
        pendingRemoval: { $ne: true },
        status: { $in: ['active', 'trialing'] },
        smartRetries: { $exists: false },
      });

      let appliedCount = 0;

      for (const billing of billings) {
        const scheduledPlanChange = billing.scheduledPlanChange;
        if (billing.pendingCancellation || !scheduledPlanChange?.plan) {
          continue;
        }

        const livePlan = await PlanSchema.findById(scheduledPlanChange.plan).select('price yearlyDiscount entitlements.agentSeats').lean();
        if (!livePlan) {
          console.warn(`[PaymentProcessingHandler] Scheduled plan change skipped because plan ${scheduledPlanChange.plan} no longer exists.`);
          continue;
        }

        let seatConflict: string | null = null;
        if (billing.profileType === 'agent') {
          const seats = livePlan.entitlements?.agentSeats;
          // Only a confirmed overage authorizes renewal at the existing rate.
          // Leave the due change in place to block collection if the check cannot run.
          if (seats == null || !Number.isSafeInteger(seats) || seats < 0) {
            logger.error({ billingId: billing._id }, 'Scheduled agent plan has no valid seat allowance');
            continue;
          }
          try {
            seatConflict = await AgentSeatManager.getPlanChangeConflict(billing.profileId.toString(), seats);
          } catch (err) {
            logger.error({ billingId: billing._id, err }, 'Could not verify agent seats for scheduled plan change');
            continue;
          }
        }

        if (!seatConflict) {
          applyBillingPlanSnapshot(billing, scheduledPlanChange as any);
          billing.status = 'active';
          billing.needsUpdate = false;
          const cycleAmount = calculatePlanCycleAmount(livePlan, Boolean(billing.isYearly));
          if (cycleAmount === 0) {
            billing.nextBillingDate = undefined;
          }
        }

        // Clear incompatible downgrades before collection so the existing plan renews normally.
        billing.scheduledPlanChange = undefined;
        SmartRetriesService.assertPlanChangeAllowed(billing);
        billing.$where = { ...billing.$where, updatedAt: billing.updatedAt };
        try {
          await SmartRetriesService.saveBillingChange(billing);
        } catch (error) {
          // A cancellation can win the guarded save. Continue with the other accounts.
          if (error instanceof ErrorUtil && error.statusCode === 409) continue;
          throw error;
        }
        if (seatConflict) {
          logger.warn({ billingId: billing._id, reason: seatConflict }, 'Canceled scheduled agent plan change before renewal');
          continue;
        }
        appliedCount++;
      }

      return appliedCount;
    } catch (error: any) {
      console.error('[PaymentProcessingHandler] Error applying scheduled plan changes:', error);
      return 0;
    }
  }

  /**
   * Finalize the cancellation of an account whose billing period has ended:
   * removes the customer from the payment processor and marks the account inactive.
   */
  public static async finalizeAccountCancellation(billingAccount: BillingAccountType): Promise<void> {
    // Remove customer from the payment processor.
    // Non-fatal: we always mark the account as cancelled regardless.
    if (billingAccount.processor) {
      try {
        const factory = new PaymentProcessorFactory();
        const processor = factory.chooseProcessor(billingAccount.processor);
        const customerId = billingAccount.processor === 'stripe' ? (billingAccount.paymentProcessorData as any)?.stripe?.customer?.id : billingAccount.customerId;

        if (customerId) {
          await processor.deleteVault(customerId);
        }
      } catch (err) {
        console.error(`[PaymentProcessingHandler] Error removing customer from processor for ${billingAccount._id}:`, err);
      }
    }

    await BillingAccount.findByIdAndUpdate(billingAccount._id, {
      status: 'inactive',
      pendingCancellation: false,
      needsUpdate: false,
      $unset: { smartRetries: 1, ...(billingAccount.scheduledPlanChange?.plan ? { scheduledPlanChange: 1 } : {}) },
    });

    console.info(`[PaymentProcessingHandler] Account ${billingAccount._id} cancelled successfully.`);

    eventBus.publish('billing.account.cancelled', {
      billing: billingAccount,
      userId: (billingAccount.payor as any)?._id ?? billingAccount.payor,
    });
  }

  private static collectRenewal(billingId: string, processor: PaymentProcessor) {
    return SmartRetriesService.collect(billingId, processor, async (billing, paymentResult, amount, plan, session) => {
      if (!paymentResult.success) {
        return this.createFailureReceipt(billing, paymentResult, amount, plan, 'Scheduled subscription payment', 'subscription');
      }
      const receipt = await this.createSuccessReceipt(
        billing, paymentResult, amount, plan, 'Scheduled subscription payment', 'subscription', session
      );
      return session ? { _id: receipt._id, afterCommit: () => this.publishSuccessReceipt(receipt) } : receipt;
    });
  }

  public static async processPaymentForProfile(
    profileId: string,
    amount?: number,
    updateBillingDate: boolean = true,
    description?: string,
    revenueCategory?: ReceiptRevenueCategory
  ): Promise<{ success: boolean; message: string; receipt?: ReceiptType }> {
    return this.processBillingCharge(profileId, amount, {
      updateBillingDate,
      description,
      failureMutationMode: 'standard',
      revenueCategory: revenueCategory ?? (updateBillingDate ? 'subscription' : 'other'),
    });
  }

  public static async processPlanChangeCharge(
    billingAccountId: string,
    amountInCents: number,
    planOverride: any,
    description: string
  ): Promise<{ success: boolean; message: string; receipt?: ReceiptType }> {
    return this.processBillingCharge(billingAccountId, amountInCents, {
      updateBillingDate: false,
      description,
      failureMutationMode: 'none',
      planOverride,
      revenueCategory: 'subscription_proration',
    });
  }

  public static async processInitialSubscriptionCharge(
    billingAccountId: string,
    amountInCents: number,
    nextBillingDate: Date,
    description: string
  ): Promise<{ success: boolean; message: string; receipt?: ReceiptType }> {
    return this.processBillingCharge(billingAccountId, amountInCents, {
      updateBillingDate: true,
      nextBillingDate,
      description,
      failureMutationMode: 'standard',
      revenueCategory: 'subscription',
    });
  }

  private static async processBillingCharge(
    billingAccountId: string,
    amount?: number,
    options: BillingChargeOptions = {}
  ): Promise<{ success: boolean; message: string; receipt?: ReceiptType }> {
    let chargeRegistered = false;
    const updateBillingDate = options.updateBillingDate ?? true;
    const failureMutationMode = options.failureMutationMode ?? 'standard';
    const description = options.description;
    const revenueCategory = options.revenueCategory ?? (updateBillingDate ? 'subscription' : 'other');

    try {
      console.info(`[PaymentProcessingHandler] Processing payment for billing account ${billingAccountId}...`);

      // Ensure processor is initialized
      if (!this.processor) {
        console.warn(`[PaymentProcessingHandler] Processor not initialized. Initializing now...`);
        const result = await new PaymentProcessorFactory().smartChooseProcessor();
        if (!result.processor) {
          throw new Error('No payment processor is configured');
        }
        this.processor = result.processor as PaymentProcessor;
      }

      // Implicit plan charges must use the same claim and credit settlement as scheduled renewals.
      if (amount === undefined) {
        if (!updateBillingDate) throw new Error('One-time payments require an explicit amount');
        return this.collectRenewal(billingAccountId, this.processor);
      }
      const processorName = await this.processor.getProcessorName();
      if (!processorName) {
        throw new Error('Failed to get processor name');
      }

      // Get billing account with populated data
      const billingAccount = await BillingAccount.findById(billingAccountId).populate('plan').populate('payor');

      if (!billingAccount) {
        logger.warn({ billingAccountId }, '[PaymentProcessingHandler] Billing account not found');
        throw new Error(`Billing account not found for profile ${billingAccountId}`);
      }

      // Only athlete accounts can enter the removal workflow. Renewals use their own atomic claim.
      if (billingAccount.profileType === 'athlete') {
        const claim = await BillingAccount.updateOne({ _id: billingAccountId, pendingRemoval: { $ne: true } },
          { $inc: { chargesInFlight: 1 } }, { timestamps: false });
        if (!claim.matchedCount) return { success: false, message: 'Billing account unavailable' };
        chargeRegistered = true;
      }

      if (!billingAccount?.plan?._id || !billingAccount?.payor?._id) {
        logger.debug(
          { billingAccountId, planId: billingAccount?.plan?._id, payorId: billingAccount?.payor?._id },
          '[PaymentProcessingHandler] Missing plan or payor on billing account'
        );
        // for now do nothing, dont throw an error. plan and payor should always be populated here, but for some reason
        // the service is seeing some accounts without them and throwing errors causing scheduled payments to fail.
        // throw new Error(`Missing plan or payor data for billing account ${billingAccountId}`);
      }

      // Check if we have payment processor data
      if (!billingAccount.paymentProcessorData) {
        throw new Error(`No payment processor data found for billing account ${billingAccountId}`);
      }

      const processorData = billingAccount.paymentProcessorData[processorName as any];

      if (!processorData) {
        // this is a rare case, but it can happen if the user has multiple processors and the one we want to use is not set up.
        // we need to then inform them to update their payment information.
        console.warn(`[PaymentProcessingHandler] No Processor Information found for processor ${processorName} on billing account ${billingAccountId}`);

        if (failureMutationMode === 'standard') {
          billingAccount.needsUpdate = true;
          await billingAccount.save();
          eventBus.publish('billing.needsUpdate', { profileId: billingAccountId, reason: 'Missing processor data for scheduled payment' });
        }

        throw new Error(`No Processor Information found for processor ${processorName} on billing account ${billingAccountId}`);
      }

      // Get plan data for receipt creation
      const plan = options.planOverride ?? (billingAccount.plan as any);
      const calculatedAmount = amount / 100;

      // Check if amount is 0 - skip payment processing and create success receipt
      if (calculatedAmount === 0) {
        console.info(`[PaymentProcessingHandler] Amount is $0 for billing account ${billingAccountId} - skipping payment processing and creating success receipt`);

        // Explicit zero-price charges consume no credit. Renewals settle separately.
        const mockPaymentResult = {
          success: true,
          status: 'succeeded',
          transactionId: `FREE_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          message: 'No payment due',
          data: { covered_by_credits: false },
        };

        // Create success receipt for zero-amount payment
        const receiptDescription = description || (!updateBillingDate ? 'No payment due' : undefined);
        const receipt = await this.createSuccessReceipt(
          billingAccount,
          mockPaymentResult,
          calculatedAmount,
          plan,
          receiptDescription,
          revenueCategory
        );

        // Update next billing date only for subscription payments
        if (updateBillingDate) {
          await this.updateNextBillingDate(billingAccount, options.nextBillingDate);
        } else {
          // For immediate payments, just update status but not billing date
          await BillingAccount.findByIdAndUpdate(billingAccount._id, {
            status: 'active',
            needsUpdate: false,
          });
        }

        console.info(`[PaymentProcessingHandler] Zero-amount payment processed successfully for billing account ${billingAccountId}`);
        return {
          success: true,
          message: 'No payment due',
          receipt,
        };
      }

      console.info(`[PaymentProcessingHandler] Processing payment of $${calculatedAmount} for billing account ${billingAccountId} using token ${processorData.tokenId}`);

      // processor is expected to handle the information passed into it
      const paymentResult = (await this.processor?.processPayment({
        ...processorData,
        amount: calculatedAmount,
        billingAccountId: String(billingAccount._id),
        revenueCategory,
        description,
      })) as any;

      if (paymentResult.success) {
        // Payment successful - create success receipt
        const receiptDescription = description || (amount !== undefined && !updateBillingDate ? 'One-time payment processed successfully' : undefined); // Use default subscription description
        const receipt = await this.createSuccessReceipt(
          billingAccount,
          paymentResult,
          calculatedAmount,
          plan,
          receiptDescription,
          revenueCategory
        );

        // Update next billing date only for subscription payments
        if (updateBillingDate) {
          await this.updateNextBillingDate(billingAccount, options.nextBillingDate);
        } else {
          // For immediate payments, just update status but not billing date
          await BillingAccount.findByIdAndUpdate(billingAccount._id, {
            status: 'active',
            needsUpdate: false,
          });
        }

        console.info(`[PaymentProcessingHandler] Payment processed successfully for billing account ${billingAccountId}`);
        return {
          success: true,
          message: `Payment of $${calculatedAmount.toFixed(2)} processed successfully`,
          receipt,
        };
      } else {
        // Payment failed - create failure receipt
        const receiptDescription = description || (amount !== undefined && !updateBillingDate ? 'One-time payment failed' : undefined); // Use default subscription description
        const receipt = await this.createFailureReceipt(
          billingAccount,
          paymentResult,
          calculatedAmount,
          plan,
          receiptDescription,
          revenueCategory
        );

        if (failureMutationMode === 'standard') {
          // Mark account as needing update
          await BillingAccount.findByIdAndUpdate(billingAccountId, {
            needsUpdate: true,
            status: 'suspended', // Optional: suspend account on payment failure
          });
        }

        console.info(`[PaymentProcessingHandler] Payment failed for billing account ${billingAccountId}: ${paymentResult.message}`);
        return {
          success: false,
          message: `Payment failed: ${paymentResult.message}`,
          receipt,
        };
      }
    } catch (error: any) {
      console.error(`[PaymentProcessingHandler] Error processing payment for billing account ${billingAccountId}:`, error);

      // Try to create an error receipt if we have enough information
      try {
        const billingAccount = await BillingAccount.findById(billingAccountId).populate('plan').populate('payor');
        if (billingAccount) {
          const receiptDescription = description || (amount !== undefined && !updateBillingDate ? 'One-time payment processing error' : 'Subscription payment processing error');
          await this.createErrorReceipt(
            billingAccount,
            error.message,
            billingAccount.plan as any,
            receiptDescription,
            revenueCategory
          );

          if (failureMutationMode === 'standard') {
            await BillingAccount.findByIdAndUpdate(billingAccountId, { needsUpdate: true });
          }
        }
      } catch (receiptError) {
        console.error('Failed to create error receipt:', receiptError);
      }

      return { success: false, message: error.message };
    } finally {
      if (chargeRegistered) {
        await BillingAccount.updateOne({ _id: billingAccountId }, { $inc: { chargesInFlight: -1 } }, { timestamps: false });
      }
    }
  }

  private static async createSuccessReceipt(
    billingAccount: BillingAccountType,
    paymentResult: any,
    amount: number,
    plan: any,
    description: string | undefined,
    revenueCategory: ReceiptRevenueCategory,
    session?: ClientSession
  ): Promise<ReceiptType> {
    const receipt = new Receipt({
      transactionId: `TXN_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      billingAccountId: billingAccount._id,
      userId: billingAccount.payor._id,
      status: paymentResult.status,
      type: 'payment',
      amount: amount,
      currency: 'USD',
      renewalDue: description === 'Scheduled subscription payment' ? billingAccount.smartRetries?.dueDate ?? billingAccount.nextBillingDate : undefined,
      description: description || (plan ? `${billingAccount.isYearly ? 'Annual' : 'Monthly'} subscription payment for ${plan.name}` : 'Payment processed successfully'),
      revenueCategory,
      planInfo: plan
        ? {
            planId: plan._id,
            planName: plan.name,
            planPrice: parseFloat(plan.price),
            billingCycle: billingAccount.isYearly ? 'yearly' : 'monthly',
          }
        : undefined,
      processor: {
        name: await this.processor?.getProcessorName(),
        transactionId: paymentResult.transactionId,
        response: paymentResult.data,
      },
      customer: {
        email: billingAccount.email,
        name: `${billingAccount.payor.firstName} ${billingAccount.payor.lastName}`,
        phone: billingAccount.payor.phoneNumber || '',
      },
      transactionDate: new Date(),
    });

    await receipt.save({ session });
    if (!session) this.publishSuccessReceipt(receipt);
    return receipt;
  }

  private static publishSuccessReceipt(receipt: ReceiptType) {
    console.info(`[PaymentProcessingHandler] Success receipt created: ${receipt.transactionId}`);
    void eventBus.publish('billing.payment.success', {
      receiptId: receipt._id,
      receipt: receipt.toObject(),
    }).catch(error => {
      logger.error({ receiptId: receipt._id, error: error.message }, '[PaymentProcessingHandler] Success notification failed');
    });
  }

  private static async createFailureReceipt(
    billingAccount: BillingAccountType,
    paymentResult: any,
    amount: number,
    plan: any,
    description: string | undefined,
    revenueCategory: ReceiptRevenueCategory
  ): Promise<ReceiptType> {
    const receipt = new Receipt({
      transactionId: `TXN_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      billingAccountId: billingAccount._id,
      userId: billingAccount.payor._id,
      status: 'failed',
      type: 'payment',
      amount: amount,
      currency: 'USD',
      renewalDue: description === 'Scheduled subscription payment' ? billingAccount.smartRetries?.dueDate ?? billingAccount.nextBillingDate : undefined,
      description: description || (plan ? `Failed ${billingAccount.isYearly ? 'annual' : 'monthly'} subscription payment for ${plan.name}` : 'Payment processing failed'),
      revenueCategory,
      planInfo: plan
        ? {
            planId: plan._id,
            planName: plan.name,
            planPrice: parseFloat(plan.price),
            billingCycle: billingAccount.isYearly ? 'yearly' : 'monthly',
          }
        : undefined,
      processor: {
        name: await this.processor?.getProcessorName(),
        transactionId: paymentResult.transactionId || 'N/A',
        response: paymentResult,
      },
      customer: {
        email: billingAccount.email,
        name: `${billingAccount.payor.firstName} ${billingAccount.payor.lastName}`,
        phone: billingAccount.payor.phoneNumber || '',
      },
      failure: {
        reason: paymentResult.message || 'Payment processing failed',
        code: paymentResult.declineCode || paymentResult.errorCode || paymentResult.data?.response_code || 'UNKNOWN',
      },
      transactionDate: new Date(),
    });

    await receipt.save();
    console.info(`[PaymentProcessingHandler] Failure receipt created: ${receipt.transactionId}`);

    // Emit payment failure event for notifications
    eventBus.publish('billing.payment.failed', {
      receiptId: receipt._id,
      receipt: receipt.toObject(),
    });

    return receipt;
  }

  private static async createErrorReceipt(
    billingAccount: BillingAccountType,
    errorMessage: string,
    plan: any,
    description: string | undefined,
    revenueCategory: ReceiptRevenueCategory
  ): Promise<ReceiptType> {
    const receipt = new Receipt({
      transactionId: `TXN_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      billingAccountId: billingAccount._id,
      userId: billingAccount.payor?._id,
      status: 'failed',
      type: 'payment',
      amount: 0,
      currency: 'USD',
      description: description || 'Payment processing error occurred',
      revenueCategory,
      planInfo: plan
        ? {
            planId: plan._id,
            planName: plan.name,
            planPrice: parseFloat(plan.price),
            billingCycle: billingAccount.isYearly ? 'yearly' : 'monthly',
          }
        : undefined,
      processor: {
        name: await this.processor?.getProcessorName(),
        transactionId: 'ERROR',
        response: { error: errorMessage },
      },
      customer: {
        email: billingAccount.email,
        name: billingAccount.payor ? `${billingAccount.payor.firstName} ${billingAccount.payor.lastName}` : 'Unknown',
        phone: billingAccount.payor?.phoneNumber || '',
      },
      failure: {
        reason: errorMessage,
        code: 'PROCESSING_ERROR',
      },
      transactionDate: new Date(),
    });

    await receipt.save();
    console.info(`[PaymentProcessingHandler] Error receipt created: ${receipt.transactionId}`);
    return receipt;
  }

  private static async updateNextBillingDate(billingAccount: BillingAccountType, explicitNextBillingDate?: Date): Promise<void> {
    const rolePolicy = RoleRegistry[billingAccount.profileType]?.subscriptionStart;
    let nextBillingDate: Date;

    if (explicitNextBillingDate) {
      nextBillingDate = new Date(explicitNextBillingDate);
    } else if (rolePolicy) {
      nextBillingDate = calculateNextRenewalBillingDate(
        rolePolicy,
        Boolean(billingAccount.isYearly),
        billingAccount.nextBillingDate ?? new Date()
      );
    } else {
      nextBillingDate = new Date();

      if (billingAccount.isYearly) {
        nextBillingDate.setFullYear(nextBillingDate.getFullYear() + 1);
      } else {
        nextBillingDate.setMonth(nextBillingDate.getMonth() + 1);
      }

      // Preserve legacy calendar-month behavior for unregistered profile types.
      nextBillingDate.setDate(1);
      nextBillingDate.setHours(0, 0, 0, 0);
    }

    await BillingAccount.findByIdAndUpdate(billingAccount._id, {
      nextBillingDate,
      status: 'active', // Ensure status is active after successful payment
      needsUpdate: false, // Clear needsUpdate flag, if its been set after a successful payment
    });

    console.info(`[PaymentProcessingHandler] Updated next billing date for ${billingAccount._id} to ${nextBillingDate.toISOString()}`);
  }
}

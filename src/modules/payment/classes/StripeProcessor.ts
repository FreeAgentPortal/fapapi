import Stripe from 'stripe';
import PaymentProcessor from './PaymentProcess';
import { CommonTransactionType } from '../../../types/CommonTransactionType';
import CommonCaptureTypes from '../../../types/CommonCaptureTypes';
import CommonVoidTypes from '../../../types/CommonVoidTypes';
import CommonRefundTypes from '../../../types/CommonRefundTypes';
import { BillingAccountType } from '../../auth/model/BillingAccount';

/**
 * @description StripeProcessing class, this class extends the PaymentProcessor class
 *              and implements the processPayment method to process payments with the Stripe
 *              payment gateway.
 * @class StripeProcessing
 * @extends PaymentProcessor
 * @export
 * @version 1.0.0
 * @since 1.0.0
 */
class StripeProcessing extends PaymentProcessor {
  private stripe: Stripe;

  constructor() {
    super();
    this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
      apiVersion: '2025-08-27.basil',
    });
  }

  processPayment(details: CommonTransactionType | any) {
    return this.vaultTransaction({
      customer_vault_id: details.customer.id,
      amount: details.amount,
      billing_account_id: details.billingAccountId,
      revenue_category: details.revenueCategory,
      description: details.description,
      idempotency_key: details.idempotencyKey,
      payment_method_id: details.paymentMethodId,
    });
  }

  async captureTransaction(details: CommonCaptureTypes) {
    try {
      const paymentIntent = await this.stripe.paymentIntents.capture(details.transactionId);
      return {
        success: true,
        message: 'Transaction captured successfully',
        data: paymentIntent,
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Capture error:', error);
      return {
        success: false,
        message: `Error capturing transaction: ${error.message}`,
      };
    }
  }

  async voidTransaction(details: CommonVoidTypes) {
    try {
      const paymentIntent = await this.stripe.paymentIntents.cancel(details.transactionId);
      return {
        success: true,
        message: 'Transaction voided successfully',
        data: paymentIntent,
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Void error:', error);
      return {
        success: false,
        message: `Error voiding transaction: ${error.message}`,
      };
    }
  }

  async refundTransaction(details: CommonRefundTypes): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      console.info(`[StripeProcessor] Processing refund for transaction ${details.transactionId} amount ${details.amount}`);
      console.info(`[StripeProcessor] Creating refund intent`);
      const refund = await this.stripe.refunds.create({
        payment_intent: details.transactionId,
        amount: details.amount ? Math.round(details.amount * 100) : undefined, // Convert to cents
        reason: 'requested_by_customer',
      });

      console.info(`[StripeProcessor] Refund intent created: ${refund.id}`);
      return {
        success: true,
        message: 'Refund processed successfully',
        data: refund,
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Refund error:', error);
      return {
        success: false,
        message: `Error processing refund: ${error.message}`,
      };
    }
  }

  /**
   * Create a Stripe customer and store payment method (equivalent to vault)
   * This is Stripe's equivalent to PyreProcessing's createVault method
   */
  async createVault(
    billingInfo: BillingAccountType,
    details: {
      email?: string;
      phone?: string;
      currency?: string;
      achDetails?: {
        checkname: string;
        checkaba: string;
        checkaccount: string;
        account_holder_type: string;
        account_type: string;
      };
      paymentMethod?: 'creditcard' | 'ach';
      stripeToken?: string;
    }
  ) {
    try {
      const paymentMethodResult = await this.createPaymentMethod(billingInfo, details);
      if (!paymentMethodResult.success) {
        return paymentMethodResult;
      }

      return {
        success: true,
        message: 'Customer Vault Created',
        customerId: paymentMethodResult.customerId,
        paymentMethodId: paymentMethodResult.paymentMethodId,
        data: {
          customer: paymentMethodResult.data?.customer,
          paymentMethod: paymentMethodResult.data?.paymentMethod,
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Create vault error:', error);
      return {
        success: false,
        message: `Error Creating Vault Customer - ${error.message}`,
      };
    }
  }

  async createPaymentMethod(
    billingInfo: BillingAccountType,
    details: {
      email?: string;
      phone?: string;
      currency?: string;
      achDetails?: {
        checkname: string;
        checkaba: string;
        checkaccount: string;
        account_holder_type: string;
        account_type: string;
      };
      paymentMethod?: 'creditcard' | 'ach';
      stripeToken?: string;
    }
  ) {
    try {
      const stripeCustomer = await this.ensureCustomer(billingInfo, details.email, details.phone);

      await this.detachAllPaymentMethods(stripeCustomer.id);

      let paymentMethod;

      if (details.paymentMethod === 'creditcard' && details.stripeToken) {
        paymentMethod = await this.stripe.paymentMethods.create({
          type: 'card',
          card: { token: details.stripeToken },
        });
      } else if (details.paymentMethod === 'ach' && details.achDetails) {
        paymentMethod = await this.stripe.paymentMethods.create({
          type: 'us_bank_account',
          us_bank_account: {
            routing_number: details.achDetails.checkaba,
            account_number: details.achDetails.checkaccount,
            account_holder_type: details.achDetails.account_holder_type as 'individual' | 'company',
            account_type: details.achDetails.account_type as 'checking' | 'savings',
          },
          billing_details: {
            name: details.achDetails.checkname,
            email: details.email,
          },
        });
      } else {
        throw new Error('Unsupported payment method details supplied');
      }

      await this.stripe.paymentMethods.attach(paymentMethod.id, {
        customer: stripeCustomer.id,
      });

      await this.stripe.customers.update(stripeCustomer.id, {
        invoice_settings: {
          default_payment_method: paymentMethod.id,
        },
      });

      const refreshedCustomer = await this.stripe.customers.retrieve(stripeCustomer.id);

      return {
        success: true,
        message: 'Payment method stored successfully',
        customerId: stripeCustomer.id,
        paymentMethodId: paymentMethod.id,
        data: {
          customer: refreshedCustomer,
          paymentMethod,
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Create payment method error:', error);
      return {
        success: false,
        message: `Error storing payment method - ${error.message}`,
      };
    }
  }

  async removePaymentMethod(
    billingInfo: BillingAccountType | string,
    paymentMethodData?: {
      customerId?: string;
      paymentMethodId?: string;
    }
  ) {
    try {
      const customerId =
        typeof billingInfo === 'string'
          ? billingInfo
          : billingInfo.paymentProcessorData?.stripe?.customer?.id || paymentMethodData?.customerId;

      if (!customerId) {
        throw new Error('Stripe customer not found for billing account');
      }

      const paymentMethods = await this.stripe.paymentMethods.list({
        customer: customerId,
        limit: 100,
      });

      for (const paymentMethod of paymentMethods.data) {
        await this.stripe.paymentMethods.detach(paymentMethod.id);
      }

      await this.stripe.customers.update(customerId, {
        invoice_settings: {
          default_payment_method: null as any,
        },
      });

      return {
        success: true,
        message: 'Payment method removed successfully',
        data: {
          customerId,
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Remove payment method error:', error);
      return {
        success: false,
        message: `Error removing payment method - ${error.message}`,
      };
    }
  }

  async fetchPaymentMethod(
    billingInfo: BillingAccountType | string,
    paymentMethodData?: {
      customerId?: string;
    }
  ) {
    try {
      const customerId =
        typeof billingInfo === 'string'
          ? billingInfo
          : billingInfo.paymentProcessorData?.stripe?.customer?.id || paymentMethodData?.customerId;

      if (!customerId) {
        return {
          success: true,
          data: {
            customer: null,
            paymentMethod: null,
          },
        };
      }

      const customer = await this.stripe.customers.retrieve(customerId);
      const paymentMethods = await this.stripe.paymentMethods.list({
        customer: customerId,
        limit: 100,
      });

      const defaultPaymentMethodId =
        'invoice_settings' in customer ? (customer.invoice_settings?.default_payment_method as string | null) : null;
      const selectedPaymentMethod =
        paymentMethods.data.find((paymentMethod) => paymentMethod.id === defaultPaymentMethodId) ?? paymentMethods.data[0] ?? null;

      return {
        success: true,
        data: {
          customer,
          paymentMethod: selectedPaymentMethod,
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Fetch payment method error:', error);
      return {
        success: false,
        message: `Error fetching payment method - ${error.message}`,
      };
    }
  }

  /**
   * Delete a customer's stored payment methods (equivalent to vault deletion)
   */
  async deleteVault(vaultId: string) {
    try {
      // A prior attempt may have finished at Stripe before its local checkpoint was saved.
      const existing = await this.stripe.customers.retrieve(vaultId);
      if (existing.deleted) return { success: true, message: 'Customer already removed', data: { deletedCustomer: vaultId } };
      // Get all payment methods for the customer
      const paymentMethods = await this.stripe.paymentMethods.list({
        customer: vaultId,
      });

      // Detach all payment methods
      for (const pm of paymentMethods.data) {
        await this.stripe.paymentMethods.detach(pm.id);
      }

      // Optionally delete the customer entirely
      const removed = await this.stripe.customers.del(vaultId);
      if (!removed.deleted) throw new Error('Customer removal was not confirmed');

      return {
        success: true,
        message: 'Customer Vault Removed',
        data: { deletedCustomer: vaultId },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Delete vault error:', error);
      return {
        success: false,
        message: `Error Removing Customer Vault - ${error.message}`,
      };
    }
  }

  /**
   * Process a payment using stored payment method (equivalent to vaultTransaction)
   * This is the key method for recurring billing with stored cards
   */
  async vaultTransaction(details: {
    customer_vault_id: string;
    amount: number;
    currency?: string;
    initiated_by?: string;
    stored_credential_indicator?: string;
    payment_method_id?: string; // Optional specific payment method ID
    billing_account_id?: string;
    revenue_category?: string;
    description?: string;
    idempotency_key?: string;
  }) {
    try {
      console.info(`[StripeProcessor] Processing vault transaction for customer ${details.customer_vault_id} amount ${details.amount}`);
      // Stripe expects amount in the smallest currency unit (e.g., cents for USD)
      const amountInCents = Math.round(details.amount * 100);

      // Get customer's default payment method if not specified
      let paymentMethodId = details.payment_method_id;
      if (!paymentMethodId) {
        console.info(`[StripeProcessor] Retrieving default payment method for customer ${details.customer_vault_id}`);
        const customer = await this.stripe.customers.retrieve(details.customer_vault_id);
        if ('invoice_settings' in customer && customer.invoice_settings?.default_payment_method) {
          paymentMethodId = customer.invoice_settings.default_payment_method as string;
        } else {
          // Get the first available payment method
          const paymentMethods = await this.stripe.paymentMethods.list({
            customer: details.customer_vault_id,
            limit: 1,
          });
          if (paymentMethods.data.length === 0) {
            throw new Error('No payment methods found for customer');
          }
          paymentMethodId = paymentMethods.data[0].id;
        }
      }

      console.info(`[StripeProcessor] Using payment method ${paymentMethodId} for customer ${details.customer_vault_id}`);
      console.info(`[StripeProcessor] Creating payment intent for amount ${amountInCents} cents`);
      // Create and confirm payment intent
      const paymentIntent = await this.stripe.paymentIntents.create({
        amount: amountInCents,
        currency: details.currency || 'usd',
        customer: details.customer_vault_id,
        payment_method: paymentMethodId,
        confirm: true,
        off_session: true, // Indicates this is for a recurring payment
        description: details.description,
        metadata: {
          initiated_by: details.initiated_by || 'system',
          stored_credential_indicator: details.stored_credential_indicator || 'recurring',
          billing_account_id: details.billing_account_id || '',
          revenue_category: details.revenue_category || 'other',
        },
      }, details.idempotency_key ? { idempotencyKey: details.idempotency_key } : undefined);

      console.info(`[StripeProcessor] Payment intent created: ${paymentIntent.id}`);

      return {
        success: true,
        message: 'Vault transaction processed successfully',
        transactionId: paymentIntent.id,
        status: paymentIntent.status,
        outcome: paymentIntent.status === 'succeeded' ? 'succeeded' : 'unknown',
        data: paymentIntent,
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Vault transaction error:', error);
      return {
        success: false,
        message: `Error processing vault transaction: ${error.message}`,
        errorCode: error.code,
        declineCode: error.decline_code ?? error.raw?.decline_code,
        transactionId: error.payment_intent?.id ?? error.raw?.payment_intent?.id,
        outcome: error.type === 'StripeCardError' ? 'declined'
          : ['StripeInvalidRequestError', 'StripeAuthenticationError', 'StripePermissionError', 'StripeRateLimitError'].includes(error.type) ? 'error' : 'unknown',
      };
    }
  }

  /**
   * Get customer and payment method information
   */
  async getVault(vaultId: string) {
    try {
      const customer = await this.stripe.customers.retrieve(vaultId);
      const paymentMethods = await this.stripe.paymentMethods.list({
        customer: vaultId,
      });

      return {
        success: true,
        data: {
          customer,
          paymentMethods: paymentMethods.data,
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Get vault error:', error);
      return {
        success: false,
        message: `Error Fetching Customer - ${error.message}`,
      };
    }
  }

  /**
   * Fetch transaction history for a customer
   */
  async fetchTransactions(customerId: string) {
    try {
      // Get payment intents for the customer
      const paymentIntents = await this.stripe.paymentIntents.list({
        customer: customerId,
        limit: 100,
      });

      // Get charges for more detailed transaction info
      const charges = await this.stripe.charges.list({
        customer: customerId,
        limit: 100,
      });

      return {
        success: true,
        data: {
          paymentIntents: paymentIntents.data,
          charges: charges.data,
        },
        payload: {
          data: charges.data, // For compatibility with existing code expecting payload.data
        },
      };
    } catch (error: any) {
      console.error('[StripeProcessor] Fetch transactions error:', error);
      return {
        success: false,
        message: `Error Fetching Transactions - ${error.message}`,
      };
    }
  }

  /**
   * Get the processor name for identification
   */
  getProcessorName() {
    return 'stripe';
  }

  private async ensureCustomer(billingInfo: BillingAccountType, email?: string, phone?: string) {
    const customerId = billingInfo.paymentProcessorData?.stripe?.customer?.id;

    if (customerId) {
      try {
        const existingCustomer = await this.stripe.customers.retrieve(customerId);
        if (!existingCustomer.deleted) {
          return existingCustomer;
        }
      } catch (retrieveError) {
        // fall through and create a replacement customer
      }
    }

    return this.stripe.customers.create({
      name: billingInfo.payor.fullName,
      email,
      phone,
      metadata: {
        external_id: `${billingInfo._id}`,
      },
    });
  }

  private async detachAllPaymentMethods(customerId: string) {
    const paymentMethods = await this.stripe.paymentMethods.list({
      customer: customerId,
      limit: 100,
    });

    for (const paymentMethod of paymentMethods.data) {
      await this.stripe.paymentMethods.detach(paymentMethod.id);
    }

    await this.stripe.customers.update(customerId, {
      invoice_settings: {
        default_payment_method: null as any,
      },
    });
  }
}

export default StripeProcessing;

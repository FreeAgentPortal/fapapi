import { Types, ClientSession } from 'mongoose';
import Billing from '../../auth/model/BillingAccount';
import Receipt from '../models/Receipt';
import PaymentProcessorFactory from '../factory/PaymentProcessorFactory';

export const athleteBilling = (athlete: Types.ObjectId) => ({ profileId: athlete, profileType: 'athlete' });

export async function paymentsOutstanding(athlete: Types.ObjectId, session?: ClientSession) {
  const ids = await Billing.distinct('_id', athleteBilling(athlete)).session(session ?? null);
  const processing = await Billing.exists({
    _id: { $in: ids },
    $or: [
      { chargesInFlight: { $gt: 0 } }, { initialSubscriptionChargeStatus: 'processing' },
      { 'smartRetries.status': { $in: ['processing', 'review'] } },
      { pendingRemoval: { $ne: true } },
    ],
  }).session(session ?? null);
  return Boolean(processing || await Receipt.exists({ billingAccountId: { $in: ids }, status: 'pending' }).session(session ?? null));
}

export async function removePaymentCustomers(athlete: Types.ObjectId, user: Types.ObjectId) {
  const accounts = await Billing.find(athleteBilling(athlete)).lean();
  for (const account of accounts) {
    if (!account.pendingRemoval) throw new Error('Billing not locked');
    const stripeId = account.paymentProcessorData?.stripe?.customer?.id;
    const id = stripeId || account.customerId || account.vaultId;
    if (!id) {
      if (account.vaulted) throw new Error('Missing customer identifier');
      continue;
    }
    if (account.payor && String(account.payor) !== String(user)) continue;
    // A customer may also back another billing profile. Never detach that profile's cards.
    const shared = await Billing.exists({ $nor: [athleteBilling(athlete)], $or: [
      { customerId: id }, { vaultId: id }, { 'paymentProcessorData.stripe.customer.id': id },
    ] });
    if (shared) continue;
    const processor = new PaymentProcessorFactory().chooseProcessor(stripeId ? 'stripe' : account.processor || '');
    const result = await processor.deleteVault(id);
    if (!result?.success) throw new Error('Payment processor did not confirm removal');
    await Billing.updateOne({ _id: account._id, pendingRemoval: true }, {
      $unset: { paymentProcessorData: 1, customerId: 1, vaultId: 1 }, $set: { vaulted: false },
    });
  }
}

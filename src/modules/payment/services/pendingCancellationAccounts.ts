import type { Model } from 'mongoose';
import { ModelMap } from '../../../utils/ModelMap';
import BillingAccount from '../../auth/model/BillingAccount';

type ProfileName = {
  fullName?: string;
  name?: string;
  displayName?: string;
  agencyName?: string;
};

const profileModels: Record<string, Model<ProfileName>> = {
  agent: ModelMap.agent,
  athlete: ModelMap.athlete,
  professional: ModelMap.professional,
  scout: ModelMap.scout_profile,
  team: ModelMap.team,
};

export async function getPendingCancellationAccounts() {
  // Include every open request, even when the renewal isn't due or has no date yet.
  const accounts = await BillingAccount.find({
    pendingCancellation: true,
    pendingRemoval: { $ne: true },
    status: { $in: ['active', 'trialing', 'suspended'] },
  })
    .select('profileId profileType payor email status plan isYearly nextBillingDate')
    .sort({ profileType: 1, nextBillingDate: 1, _id: 1 })
    .populate('payor', 'fullName firstName lastName email')
    .populate('plan', 'name')
    .lean();

  // Billing.profileId has a fixed athlete ref. Resolve the actual profile in batches by type.
  const names = new Map<string, string>();
  await Promise.all(Object.entries(profileModels).map(async ([type, model]) => {
    const ids = accounts.filter(account => account.profileType === type).map(account => account.profileId);
    if (!ids.length) return;
    const profiles = await model.find({ _id: { $in: ids } })
      .select('fullName name displayName agencyName')
      .lean();
    for (const profile of profiles) {
      const name = profile.fullName || profile.name || profile.displayName || profile.agencyName;
      if (name) names.set(`${type}:${profile._id}`, name);
    }
  }));

  return accounts.map(account => {
    const payor = account.payor;
    return {
      billingAccountId: String(account._id),
      profileType: account.profileType || 'unknown',
      profileName: names.get(`${account.profileType}:${account.profileId}`) || null,
      payorId: payor?._id ? String(payor._id) : null,
      payorName: payor?.fullName || [payor?.firstName, payor?.lastName].filter(Boolean).join(' ') || null,
      email: account.email || payor?.email || null,
      planName: account.plan?.name || null,
      isYearly: Boolean(account.isYearly),
      status: account.status,
      nextBillingDate: account.nextBillingDate ?? null,
    };
  });
}

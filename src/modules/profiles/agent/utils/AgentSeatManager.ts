import BillingAccount from '../../../auth/model/BillingAccount';
import { ClientSession } from 'mongoose';
import { FeatureType } from '../../../auth/model/FeatureSchema';
import type { PlanType } from '../../../auth/model/PlanSchema';
import { calculatePlanCycleAmount } from '../../../payment/utils/billingPlanUtils';
import { AgentAthleteAssignmentModel } from '../model/AgentAthleteAssignment';
import { AgentProfileModel } from '../model/AgentProfile';

const SEAT_REGEX = /(\d+)\s*(?:athlete|agent)?\s*seats?/i;

type SeatSource = 'profile_override' | 'billing_entitlement' | 'billing_feature' | 'unconfigured';

export interface AgentSeatSummary {
  seatLimit: number;
  minimum?: number;
  scheduledDowngrade?: {
    seatLimit: number;
    effectiveDate: Date;
    currentAmount: number;
    isYearly: boolean;
  };
  seatsUsed: number;
  seatsAvailable: number;
  source: SeatSource;
}

export class AgentSeatManager {
  private static validSeatCount(value?: number | null): number | null {
    return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  private static countReservedSeats(agentProfileId: string) {
    return AgentAthleteAssignmentModel.countDocuments({
      agentProfile: agentProfileId,
      status: { $in: ['pending', 'accepted'] },
    });
  }

  static async getPlanChangeConflict(agentProfileId: string, targetSeats: number): Promise<string | null> {
    const [agent, used] = await Promise.all([
      AgentProfileModel.findById(agentProfileId).select('seatLimitOverride').lean(),
      this.countReservedSeats(agentProfileId),
    ]);
    const limit = Math.max(targetSeats, this.validSeatCount(agent?.seatLimitOverride) ?? 0);
    if (used <= limit) return null;
    const excess = used - limit;
    return `Your roster uses ${used} seats. Your new limit would be ${limit}. Free up ${excess} ${excess === 1 ? 'seat' : 'seats'} by removing athletes or canceling pending invitations before changing plans.`;
  }

  static async getSeatSettings(agentProfileId: string, session?: ClientSession) {
    const agentProfileQuery = AgentProfileModel.findById(agentProfileId).select('seatLimitOverride isActive').lean();
    const billingAccountQuery = BillingAccount.findOne({ profileId: agentProfileId })
      .select('status needsUpdate plan isYearly scheduledPlanChange.plan scheduledPlanChange.effectiveDate scheduledPlanChange.changeType')
      .populate<{ plan: PlanType | null; scheduledPlanChange?: { plan?: PlanType | null; effectiveDate: Date; changeType: string } }>([
        {
          path: 'plan',
          select: 'entitlements.agentSeats features name description price yearlyDiscount',
          populate: { path: 'features', select: 'name shortDescription detailedDescription' },
        },
        { path: 'scheduledPlanChange.plan', select: 'entitlements.agentSeats' },
      ]);

    if (session) {
      agentProfileQuery.session(session);
      billingAccountQuery.session(session);
    }

    const [agent, billing] = session
      ? [await agentProfileQuery, await billingAccountQuery]
      : await Promise.all([agentProfileQuery, billingAccountQuery]);

    const plan = this.resolvePlanLimit(billing?.plan);
    const minimum = this.validSeatCount(agent?.seatLimitOverride);
    const change = billing?.scheduledPlanChange;
    const scheduledSeats = this.validSeatCount(change?.plan?.entitlements?.agentSeats);
    const scheduledDowngrade = change?.changeType === 'downgrade' && change.effectiveDate && scheduledSeats !== null
      ? {
          seatLimit: Math.max(scheduledSeats, minimum ?? 0),
          effectiveDate: change.effectiveDate,
          currentAmount: calculatePlanCycleAmount(billing?.plan, Boolean(billing?.isYearly)),
          isYearly: Boolean(billing?.isYearly),
        }
      : undefined;
    const eligible = !!agent && agent.isActive !== false && !!billing && !billing.needsUpdate
      && (billing.status === 'active' || billing.status === 'trialing');
    const source: SeatSource = minimum !== null && minimum > plan.seatLimit ? 'profile_override' : plan.source;
    return { planLimit: plan.seatLimit, minimum, eligible, source, scheduledDowngrade };
  }

  static async getSeatSummary(agentProfileId: string, session?: ClientSession): Promise<AgentSeatSummary> {
    const seatsUsedQuery = this.countReservedSeats(agentProfileId);
    const [settings, seatsUsed] = session
      ? [await this.getSeatSettings(agentProfileId, session), await seatsUsedQuery.session(session)]
      : await Promise.all([this.getSeatSettings(agentProfileId), seatsUsedQuery]);
    const seatLimit = settings.eligible ? Math.max(settings.planLimit, settings.minimum ?? 0) : 0;

    return {
      seatLimit,
      seatsUsed,
      seatsAvailable: Math.max(seatLimit - seatsUsed, 0),
      ...(settings.minimum !== null && { minimum: settings.minimum }),
      ...(settings.scheduledDowngrade && { scheduledDowngrade: settings.scheduledDowngrade }),
      source: settings.source,
    };
  }

  static async hasActiveRosterSeat(agentProfileId: string, session?: ClientSession): Promise<boolean> {
    const summary = await this.getSeatSummary(agentProfileId, session);
    return summary.seatLimit > 0 && summary.seatsUsed <= summary.seatLimit;
  }

  private static resolvePlanLimit(plan?: PlanType | null): { seatLimit: number; source: SeatSource } {
    const seats = plan?.entitlements?.agentSeats;
    if (seats != null) {
      return { seatLimit: this.validSeatCount(seats) ?? 0, source: 'billing_entitlement' };
    }

    // Only legacy plans without a numeric allowance use the current plan's text.
    for (const feature of plan?.features ?? []) {
      const parsed = this.extractSeatLimit(feature);
      if (parsed !== null) {
        return { seatLimit: parsed, source: 'billing_feature' };
      }
    }

    const planValues = [plan?.name, plan?.description].filter(Boolean) as string[];
    for (const value of planValues) {
      const match = value.match(SEAT_REGEX);
      if (match) {
        return { seatLimit: Number(match[1]), source: 'billing_feature' };
      }
    }

    return { seatLimit: 0, source: 'unconfigured' };
  }

  private static extractSeatLimit(feature: Partial<FeatureType> | null | undefined): number | null {
    if (!feature) {
      return null;
    }

    const values = [feature.name, feature.shortDescription, feature.detailedDescription].filter(Boolean) as string[];
    for (const value of values) {
      const match = value.match(SEAT_REGEX);
      if (match) {
        return Number(match[1]);
      }
    }

    return null;
  }
}

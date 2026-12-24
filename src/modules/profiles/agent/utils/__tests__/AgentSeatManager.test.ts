import { Types } from 'mongoose';
import BillingAccount from '../../../../auth/model/BillingAccount';
import { AgentProfileHandler } from '../../handlers/AgentProfile.handler';
import { AgentRosterHandler } from '../../handlers/AgentRoster.handler';
import { AgentAthleteAssignmentModel } from '../../model/AgentAthleteAssignment';
import { AgentProfileModel } from '../../model/AgentProfile';
import { AgentSeatManager } from '../AgentSeatManager';

describe('Agent roster seats', () => {
  const id = new Types.ObjectId().toString();
  const athleteId = new Types.ObjectId().toString();

  afterEach(() => { jest.restoreAllMocks(); });

  function mockRoster(plan: number | null, minimum: number | null, used = 2) {
    const agent = { isActive: true, seatLimitOverride: minimum };
    const billing = {
      status: 'active',
      needsUpdate: false,
      entitlements: { agentSeats: 50 },
      features: [{ name: '50 seats' }],
      plan: { entitlements: { agentSeats: plan }, features: [{ name: '7 athlete seats' }] },
    };
    jest.spyOn(AgentProfileModel, 'findById').mockReturnValue({
      select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(agent),
    } as any);
    jest.spyOn(BillingAccount, 'findOne').mockReturnValue({
      select: jest.fn().mockReturnThis(), populate: jest.fn().mockResolvedValue(billing),
    } as any);
    jest.spyOn(AgentAthleteAssignmentModel, 'countDocuments').mockResolvedValue(used);
    return { agent, billing };
  }

  it.each([
    [3, null, 3, 'billing_entitlement'],
    [3, 10, 10, 'profile_override'],
    [12, 10, 12, 'billing_entitlement'],
    [12, 12, 12, 'billing_entitlement'],
    [12, 0, 12, 'billing_entitlement'],
    [0, null, 0, 'billing_entitlement'],
    [0, 10, 10, 'profile_override'],
    [null, 3, 7, 'billing_feature'],
  ] as const)('uses live plan %s and minimum %s, ignoring old billing snapshots', async (plan, minimum, limit, source) => {
    mockRoster(plan, minimum);
    await expect(AgentSeatManager.getSeatSummary(id)).resolves.toEqual({
      seatLimit: limit, seatsUsed: 2, seatsAvailable: Math.max(0, limit - 2), source,
      ...(minimum !== null && { minimum }),
    });
    expect(AgentAthleteAssignmentModel.countDocuments).toHaveBeenCalledWith({
      agentProfile: id, status: { $in: ['pending', 'accepted'] },
    });
  });

  it('rechecks a trialing account when its plan changes and its minimum is cleared', async () => {
    const { billing, agent } = mockRoster(3, 10, 10);
    billing.status = 'trialing';
    await expect(AgentSeatManager.hasActiveRosterSeat(id)).resolves.toBe(true);
    await expect(new AgentRosterHandler().inviteAthlete(id, id, {})).rejects.toThrow('seat limit reached');
    billing.plan.entitlements.agentSeats = 12;
    await expect(AgentSeatManager.getSeatSummary(id)).resolves.toMatchObject({ seatLimit: 12, seatsAvailable: 2 });
    billing.plan.entitlements.agentSeats = 3;
    await expect(AgentSeatManager.getSeatSummary(id)).resolves.toMatchObject({ seatLimit: 10, seatsAvailable: 0 });
    agent.seatLimitOverride = null;
    await expect(AgentSeatManager.hasActiveRosterSeat(id)).resolves.toBe(false);
  });

  it.each(['inactive', 'suspended', 'payment update', 'inactive profile'])('blocks %s despite a positive minimum', async reason => {
    const { billing, agent } = mockRoster(12, 25);
    if (reason === 'payment update') billing.needsUpdate = true;
    else if (reason === 'inactive profile') agent.isActive = false;
    else billing.status = reason;
    await expect(AgentSeatManager.getSeatSummary(id)).resolves.toMatchObject({ seatLimit: 0, seatsAvailable: 0 });
    await expect(AgentSeatManager.hasActiveRosterSeat(id)).resolves.toBe(false);
    const roster = new AgentRosterHandler();
    await expect(roster.inviteAthlete(id, id, {})).rejects.toMatchObject({ statusCode: 400 });
    jest.spyOn(AgentAthleteAssignmentModel, 'findById').mockResolvedValue({
      status: 'pending', agentProfile: id, athleteProfile: athleteId,
    } as any);
    await expect(roster.respondToInvitation(athleteId, id, 'accept')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('keeps the minimum out of ordinary profile updates', async () => {
    const update = jest.spyOn(AgentProfileModel, 'findByIdAndUpdate').mockResolvedValue(null);
    await new AgentProfileHandler().update(id, { displayName: 'Agent', seatLimitOverride: 100 });
    expect(update).toHaveBeenCalledWith(id, { $set: { displayName: 'Agent' } }, expect.anything());
  });

  it('sets and clears only the seat minimum', async () => {
    const update = jest.spyOn(AgentProfileModel, 'updateOne').mockResolvedValue({ matchedCount: 1 } as any);
    const handler = new AgentProfileHandler();
    for (const minimum of [10, 0, null]) {
      await handler.setSeatMinimum(id, minimum);
      expect(update).toHaveBeenLastCalledWith({ _id: id }, { $set: { seatLimitOverride: minimum } }, { runValidators: true });
    }
    for (const value of [-1, 2.5, '10', undefined, true, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(handler.setSeatMinimum(id, value)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(update).toHaveBeenCalledTimes(3);
  });
});

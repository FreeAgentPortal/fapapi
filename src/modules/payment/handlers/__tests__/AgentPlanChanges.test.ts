import BillingAccount from '../../../auth/model/BillingAccount';
import Plan from '../../../auth/model/PlanSchema';
import { AgentProfileModel } from '../../../profiles/agent/model/AgentProfile';
import { AgentAthleteAssignmentModel } from '../../../profiles/agent/model/AgentAthleteAssignment';
import { AgentDashboardHandler } from '../../../profiles/agent/handlers/AgentDashboard.handler';
import { AgentSeatManager } from '../../../profiles/agent/utils/AgentSeatManager';
import PaymentProcessorFactory from '../../factory/PaymentProcessorFactory';
import SmartRetriesService from '../../services/SmartRetriesService';
import { BillingHandler } from '../BillingHandler';
import PaymentProcessingHandler from '../PaymentProcessing.handler';

describe('Agent plan changes', () => {
  const req = { params: { id: 'agent' }, body: { planId: 'target' } } as any;
  const handler = new BillingHandler();
  const now = new Date('2026-07-01T00:00:00Z');

  function setup(used = 10, minimum: number | null = null) {
    const agent = { isActive: true, seatLimitOverride: minimum };
    const target = { _id: 'target', name: 'Small', isActive: true, availableTo: ['agent'], price: 20, entitlements: { agentSeats: 5 } };
    const billing: any = {
      _id: 'billing', profileId: 'agent', profileType: 'agent', status: 'active',
      plan: { _id: 'current', name: 'Large', price: 50, entitlements: { agentSeats: 10 } },
      nextBillingDate: now, payor: { _id: 'owner' }, updatedAt: new Date(), vaulted: true, processor: 'stripe',
      paymentProcessorData: { stripe: { customer: { id: 'customer' }, paymentMethod: { id: 'method' } } },
      save: jest.fn().mockResolvedValue(undefined),
    };
    const query = {
      select: jest.fn().mockReturnThis(), sort: jest.fn().mockReturnThis(), populate: jest.fn().mockReturnThis(),
      then: (resolve: any) => Promise.resolve(billing).then(resolve),
    };
    jest.spyOn(BillingAccount, 'findOne').mockReturnValue(query as any);
    jest.spyOn(BillingAccount, 'find').mockResolvedValue([billing] as any);
    jest.spyOn(Plan, 'findById').mockReturnValue({
      select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(target),
    } as any);
    jest.spyOn(AgentProfileModel, 'findById').mockReturnValue({
      select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(agent),
    } as any);
    jest.spyOn(AgentAthleteAssignmentModel, 'countDocuments').mockResolvedValue(used);
    return { billing, agent, target };
  }

  beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date('2026-06-12T00:00:00Z')); });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it.each([50, 70])('rejects an immediate change to a smaller roster before charging or saving at price %i', async price => {
    const { billing, target } = setup();
    target.price = price;
    const charge = jest.spyOn(PaymentProcessingHandler, 'processPlanChangeCharge').mockResolvedValue({ success: true } as any);
    await expect(handler.changePlan(req)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('Free up 5 seats') });
    expect(AgentAthleteAssignmentModel.countDocuments).toHaveBeenCalledWith({
      agentProfile: 'agent', status: { $in: ['pending', 'accepted'] },
    });
    expect(charge).not.toHaveBeenCalled();
    expect(billing.save).not.toHaveBeenCalled();
    expect(billing.scheduledPlanChange).toBeUndefined();
  });

  it('checks the alternate vault route before changing the payment method', async () => {
    const { billing } = setup();
    const createVault = jest.fn();
    jest.spyOn(BillingAccount, 'countDocuments').mockResolvedValue(1);
    jest.spyOn(PaymentProcessorFactory.prototype, 'smartChooseProcessor').mockResolvedValue({
      processor: { getProcessorName: () => 'stripe', createVault },
    } as any);
    await expect(handler.updateVault(req)).rejects.toMatchObject({ statusCode: 409 });
    expect(createVault).not.toHaveBeenCalled();
    expect(billing.save).not.toHaveBeenCalled();
  });

  it.each([[5, null], [10, 10]])('allows %i reserved seats with minimum %s when they fit exactly', async (used, minimum) => {
    const { billing } = setup(used, minimum);
    await expect(handler.changePlan(req)).resolves.toMatchObject({ scheduled: true, chargedAmountCents: 0 });
    expect(billing.plan._id).toBe('current');
    jest.setSystemTime(now);
    await expect(PaymentProcessingHandler.applyDueScheduledPlanChanges()).resolves.toBe(1);
    expect(billing.plan).toBe('target');
    expect(billing.scheduledPlanChange).toBeUndefined();
  });

  it('schedules 10 to 5 while full, reports the renewal risk and retains current capacity until billing', async () => {
    const { billing, target } = setup(10);
    await expect(handler.changePlan(req)).resolves.toMatchObject({ scheduled: true, chargedAmountCents: 0 });
    expect(billing.plan._id).toBe('current');
    billing.scheduledPlanChange.plan = target;
    const dashboard = new AgentDashboardHandler();
    await expect(dashboard.getSeatsCard('agent')).resolves.toMatchObject({
      summary: {
        seatLimit: 10, seatsUsed: 10, seatsAvailable: 0,
        scheduledDowngrade: { seatLimit: 5, effectiveDate: now, currentAmount: 50, isYearly: false },
      },
    });
    await expect(AgentSeatManager.hasActiveRosterSeat('agent')).resolves.toBe(true);
    jest.mocked(AgentAthleteAssignmentModel.countDocuments).mockResolvedValue(5);
    await expect(AgentSeatManager.getSeatSummary('agent')).resolves.toMatchObject({ seatsAvailable: 5, seatsUsed: 5 });
    billing.scheduledPlanChange.plan = target._id;
    jest.setSystemTime(now);
    await expect(PaymentProcessingHandler.applyDueScheduledPlanChanges()).resolves.toBe(1);
    expect(billing.plan).toBe('target');
  });

  it('uses live seats, individual minimum and the current annual rate in the dashboard warning', async () => {
    const { billing, agent, target } = setup(10, 7);
    billing.isYearly = true;
    billing.plan.yearlyDiscount = 0.1;
    await handler.changePlan(req);
    billing.scheduledPlanChange.plan = target;
    await expect(AgentSeatManager.getSeatSummary('agent')).resolves.toMatchObject({
      scheduledDowngrade: { seatLimit: 7, currentAmount: 540, isYearly: true },
    });
    target.entitlements.agentSeats = 12;
    await expect(AgentSeatManager.getSeatSummary('agent')).resolves.toMatchObject({ scheduledDowngrade: { seatLimit: 12 } });
    agent.seatLimitOverride = 15;
    await expect(AgentSeatManager.getSeatSummary('agent')).resolves.toMatchObject({ scheduledDowngrade: { seatLimit: 15 } });
  });

  it.each(['still over', 'plan reduced', 'minimum removed', 'roster grew'])('cancels an incompatible downgrade and renews at the original price when %s', async reason => {
    const { billing, agent, target } = setup(reason === 'still over' ? 10 : 5, reason === 'minimum removed' ? 5 : null);
    if (reason === 'minimum removed') target.entitlements.agentSeats = 3;
    await handler.changePlan(req);
    if (reason === 'plan reduced') target.entitlements.agentSeats = 4;
    if (reason === 'minimum removed') agent.seatLimitOverride = null;
    if (reason === 'roster grew') jest.mocked(AgentAthleteAssignmentModel.countDocuments).mockResolvedValue(6);
    jest.setSystemTime(now);
    await expect(PaymentProcessingHandler.applyDueScheduledPlanChanges()).resolves.toBe(0);
    expect(billing.scheduledPlanChange).toBeUndefined();
    expect(billing.plan._id).toBe('current');
    expect(billing.nextBillingDate).toEqual(now);
    expect(billing.save).toHaveBeenCalledTimes(2);

    jest.spyOn(BillingAccount, 'findOneAndUpdate').mockResolvedValue(billing);
    jest.spyOn(BillingAccount, 'exists').mockResolvedValue({ _id: 'billing' } as any);
    jest.spyOn(BillingAccount, 'updateOne').mockResolvedValue({ matchedCount: 1 } as any);
    const processor = { getProcessorName: () => 'stripe', processPayment: jest.fn().mockResolvedValue({ success: true, outcome: 'succeeded' }) };
    await expect(SmartRetriesService.collect('billing', processor as any, jest.fn(), now)).resolves.toMatchObject({ success: true });
    expect(processor.processPayment).toHaveBeenCalledTimes(1);
    expect(processor.processPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 50 }));
  });

  it('holds only the affected renewal when seat usage cannot be verified', async () => {
    const { billing } = setup(10);
    await handler.changePlan(req);
    const other = { ...billing, _id: 'second', profileId: 'second-agent', save: jest.fn() };
    jest.mocked(BillingAccount.find).mockResolvedValue([billing, other] as any);
    jest.mocked(AgentAthleteAssignmentModel.countDocuments)
      .mockRejectedValueOnce(new Error('Seat count unavailable'))
      .mockResolvedValueOnce(5);
    jest.setSystemTime(now);
    await expect(PaymentProcessingHandler.applyDueScheduledPlanChanges()).resolves.toBe(1);
    expect(other.plan).toBe('target');
    expect(billing.scheduledPlanChange.plan).toBe('target');
    const processor = { processPayment: jest.fn() };
    await expect(SmartRetriesService.collect('billing', processor as any, jest.fn(), now)).resolves.toMatchObject({ skipped: true });
    expect(processor.processPayment).not.toHaveBeenCalled();
  });

  it('leaves non-agent plan changes independent of roster usage', async () => {
    const { billing, target } = setup();
    billing.profileType = 'athlete';
    target.availableTo = ['athlete'];
    await expect(handler.changePlan(req)).resolves.toMatchObject({ scheduled: true });
    expect(AgentAthleteAssignmentModel.countDocuments).not.toHaveBeenCalled();
  });
});

import { Types } from 'mongoose';
import BillingCRUDHandler from '../../handlers/BillingCRUD.handler';
import BillingAccount from '../../model/BillingAccount';
import BillingCreditEntry from '../../model/BillingCreditEntry';
import { BillingCreditLedger } from '../BillingCreditLedger';

const id = new Types.ObjectId().toString();
const actor = { _id: new Types.ObjectId().toString(), firstName: 'Taylor', lastName: 'Lee', fullName: 'Taylor Lee' };
const request = { expectedBalanceCents: 30006, newBalanceCents: 31256, reason: '  Referral bonus  ' };
const adjust = (input: object) => BillingCreditLedger.adjust(id, actor, input);

describe('billing credit ledger', () => {
  const session = { inTransaction: () => true };
  let account: { credits: number; smartRetries?: { creditsCents: number } };
  beforeEach(() => {
    account = { credits: 300.05999999999995 };
    jest.spyOn(BillingAccount.db, 'transaction').mockImplementation((async (work: any) => work(session)) as any);
    jest.spyOn(BillingAccount, 'findById').mockReturnValue({
      select() { return this; }, session() { return this; }, lean: async () => account,
    } as any);
    jest.spyOn(BillingAccount, 'updateOne').mockResolvedValue({ matchedCount: 1 } as any);
    jest.spyOn(BillingCreditEntry, 'create').mockImplementation((async (entries: any[]) => entries) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([[31256, 1250], [0, -30006]])('records a balance change to %i with the authenticated actor', async (newBalanceCents, delta) => {
    const entry = await adjust({ ...request, newBalanceCents, actorId: 'forged', actorName: 'forged', kind: 'renewal' });
    expect(entry).toMatchObject({
      billingAccountId: id, actorId: actor._id, actorName: actor.fullName, kind: 'adjustment',
      beforeCents: 30006, afterCents: newBalanceCents, changeCents: delta, reason: 'Referral bonus',
    });
    const record = new BillingCreditEntry(entry);
    expect(record.validateSync()).toBeUndefined();
    expect(record.createdAt).toBeInstanceOf(Date);
    expect(BillingAccount.updateOne).toHaveBeenCalledWith({ _id: id }, { $set: { credits: newBalanceCents / 100 } }, { session, runValidators: true });
    expect(BillingCreditEntry.create).toHaveBeenCalledWith([entry], { session });
  });

  it.each([
    { reason: undefined }, { reason: '   ' }, { reason: 'x'.repeat(501) }, { newBalanceCents: 30006 },
    { newBalanceCents: -1 }, { newBalanceCents: 1.1 }, { newBalanceCents: '150' }, { expectedBalanceCents: null },
  ])('rejects invalid or unexplained adjustments %j', async override => {
    await expect(adjust({ ...request, ...override })).rejects.toMatchObject({ statusCode: 400 });
    expect(BillingAccount.updateOne).not.toHaveBeenCalled();
    expect(BillingCreditEntry.create).not.toHaveBeenCalled();
  });

  it('rejects stale balances and releases no funds reserved for retries', async () => {
    await expect(adjust({ ...request, expectedBalanceCents: 0 })).rejects.toMatchObject({ statusCode: 409 });
    account.smartRetries = { creditsCents: 2500 };
    await expect(adjust({ ...request, newBalanceCents: 2499 })).rejects.toMatchObject({ statusCode: 409 });
    expect(BillingAccount.updateOne).not.toHaveBeenCalled();
  });

  it('propagates a ledger failure out of the transaction', async () => {
    (BillingCreditEntry.create as jest.Mock).mockRejectedValueOnce(new Error('Ledger unavailable'));
    await expect(adjust(request)).rejects.toThrow('Ledger unavailable');
    expect(BillingAccount.db.transaction).toHaveBeenCalledTimes(1);
  });

  it('blocks direct balance writes on both generic billing endpoints', async () => {
    const crud = new BillingCRUDHandler();
    await expect(crud.create({ credits: 300 })).rejects.toMatchObject({ statusCode: 400 });
    await expect(crud.update(id, { credits: 0, reason: 'Bypass' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(crud.update(id, { 'smartRetries.creditsCents': 1 })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('pages only this account’s history, newest first', async () => {
    const entries = Array.from({ length: 11 }, (_, i) => ({ changeCents: i }));
    const query = { sort: jest.fn().mockReturnThis(), skip: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), lean: async () => entries };
    jest.spyOn(BillingCreditEntry, 'find').mockReturnValue(query as any);
    expect(await BillingCreditLedger.history(id, 2)).toEqual({ entries: entries.slice(0, 10), hasMore: true });
    expect(BillingCreditEntry.find).toHaveBeenCalledWith({ billingAccountId: id });
    expect(query.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(query.skip).toHaveBeenCalledWith(10);
    expect(query.limit).toHaveBeenCalledWith(11);
  });
});

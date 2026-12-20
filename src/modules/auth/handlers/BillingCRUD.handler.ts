import { CRUDHandler, PaginationOptions } from '../../../utils/baseCRUD';
import BillingAccount, { BillingAccountType } from '../model/BillingAccount';
import { ErrorUtil } from '../../../middleware/ErrorUtil';

export default class BillingCRUDHandler extends CRUDHandler<BillingAccountType> {
  constructor() {
    super(BillingAccount);
  }

  private rejectCreditWrites(data: Record<string, unknown>) {
    if (Object.keys(data).some(key => /^(credits|smartRetries|pendingRemoval|chargesInFlight)(\.|$)/.test(key))) {
      throw new ErrorUtil('Use Manage credits to record a credit adjustment with a reason.', 400);
    }
  }

  protected async beforeCreate(data: Record<string, unknown>) {
    this.rejectCreditWrites(data);
  }

  protected async beforeUpdate(_id: string, data: Record<string, unknown>) {
    this.rejectCreditWrites(data);
    if (await BillingAccount.exists({ _id, pendingRemoval: true })) throw new ErrorUtil('Account removal is pending.', 409);
  }

  public async fetchAll(options: PaginationOptions): Promise<{ entries: BillingAccountType[]; metadata: any[] }[]> {
    return await this.Schema.aggregate([
      {
        $match: {
          $and: [...options.filters],
          ...(options.query.length > 0 && { $or: options.query }),
        },
      },
      {
        $sort: options.sort,
      },
      {
        $facet: {
          metadata: [{ $count: 'totalCount' }, { $addFields: { page: options.page, limit: options.limit } }],
          entries: [
            { $skip: (options.page - 1) * options.limit },
            { $limit: options.limit },
            {
              $lookup: {
                from: 'plans',
                localField: 'plan',
                foreignField: '_id',
                as: 'plan',
              },
            },
            { $unwind: { path: '$plan', preserveNullAndEmptyArrays: true } },
          ],
        },
      },
    ]);
  }
}

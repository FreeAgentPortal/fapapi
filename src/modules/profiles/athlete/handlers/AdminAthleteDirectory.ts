import { Types } from 'mongoose';
import BillingAccount from '../../../auth/model/BillingAccount';
import { AthleteProfileHandler } from './AtheleteProfileHandler';

const positionFields = ['positions.name', 'positions.abbreviation'];
const searchFields = ['fullName', 'email', 'college', 'highSchool', 'sport', 'league', 'espnid', ...positionFields];

function literal(value: string) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

function keywordMatch(term: string) {
  const pattern = literal(term);
  const fields: object[] = searchFields.map((field) => ({ [field]: pattern }));
  if (/^[a-f0-9]{24}$/i.test(term)) {
    const id = new Types.ObjectId(term);
    fields.push({ _id: id }, { userId: id });
  }
  if (/^\d{4}$/.test(term)) fields.push({ graduationYear: Number(term) });
  return { $or: fields };
}

function directoryOptions(params: Record<string, unknown>) {
  const text = (key: string) => {
    const value = params[key];
    return typeof value === 'string' ? value.trim().slice(0, 150) : '';
  };
  const filters: object[] = [{}];
  const terms = text('keyword').split(/\s+/).filter(Boolean);
  filters.push(...terms.map(keywordMatch));

  // Support the previous directory's boolean filterOptions during rollout.
  const legacy = text('filterOptions').split('|');
  const status = text('status');
  const espn = text('espn');
  const account = text('account');
  if (status === 'active' || legacy.includes('isActive;true')) filters.push({ isActive: true });
  if (status === 'inactive' || legacy.includes('isActive;false')) filters.push({ isActive: { $ne: true } });
  if (espn === 'linked') filters.push({ espnid: /\S/ });
  if (espn === 'unlinked') filters.push({ espnid: { $not: /\S/ } });
  if (account === 'test' || legacy.includes('isTestAccount;true')) filters.push({ isTestAccount: true });
  if (account === 'standard') filters.push({ isTestAccount: { $ne: true } });
  if (text('college')) filters.push({ college: literal(text('college')) });
  if (text('position')) {
    const position = literal(text('position'));
    filters.push({ $or: positionFields.map((field) => ({ [field]: position })) });
  }
  if (/^\d{4}$/.test(text('year'))) filters.push({ graduationYear: Number(text('year')) });

  const [field, direction] = text('sortOptions').split(';');
  const name = field.replace(/^-/, '');
  const validSort = ['createdAt', 'fullName', 'updatedAt'].includes(name);
  const order = !validSort || field.startsWith('-') || direction === 'desc' ? -1 : 1;
  const sort: Record<string, 1 | -1> = { [validSort ? name : 'createdAt']: order, _id: order };
  return { filters, sort };
}

// Read the latest subscription per profile in one batch. Never send billing records to the directory.
async function payingProfiles(ids?: Types.ObjectId[]) {
  if (ids?.length === 0) return [];
  const rows = await BillingAccount.aggregate<{ _id: Types.ObjectId }>([
    { $match: { profileType: 'athlete', profileId: ids ? { $in: ids } : { $type: 'objectId' } } },
    { $sort: { updatedAt: -1, _id: -1 } },
    { $group: { _id: '$profileId', status: { $first: '$status' }, plan: { $first: '$plan' } } },
    { $match: { status: 'active' } },
    { $lookup: { from: 'plans', localField: 'plan', foreignField: '_id', as: 'plan' } },
    { $match: { 'plan.price': { $gt: 0 } } },
    { $project: { _id: 1 } },
  ]);
  return rows.map((row) => row._id);
}

export class AdminAthleteDirectory extends AthleteProfileHandler {
  async search(params: Record<string, unknown>) {
    const { filters, sort } = directoryOptions(params);
    const page = Math.max(1, Math.min(1_000_000, Math.floor(Number(params.pageNumber)) || 1));
    const limit = Math.max(1, Math.min(100, Math.floor(Number(params.pageLimit)) || 10));
    const billing = params.billing;
    const filtered = billing === 'paying' || billing === 'non-paying';
    if (filtered) {
      const ids = await payingProfiles();
      filters.push({ _id: billing === 'paying' ? { $in: ids } : { $nin: ids } });
    }

    const [{ entries, metadata }] = await this.fetchAll({ filters, sort, page, limit, query: [] });
    const totalCount = metadata[0]?.totalCount ?? 0;
    const paying = filtered ? null : new Set((await payingProfiles(entries.map((row) => row._id))).map(String));
    return {
      payload: entries.map((row) => ({ ...row, isPaying: paying ? paying.has(String(row._id)) : billing === 'paying' })),
      metadata: { page, pages: Math.ceil(totalCount / limit), totalCount, prevPage: page - 1, nextPage: page + 1 },
    };
  }
}

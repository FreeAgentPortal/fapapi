import { IAthlete, AthleteModel } from '../models/AthleteModel';
import { ErrorUtil } from '../../../../middleware/ErrorUtil';
import BillingAccount from '../../../auth/model/BillingAccount';
import mongoose from 'mongoose';
import { CRUDHandler, PaginationOptions } from '../../../../utils/baseCRUD';
import { BillingValidator } from '../../../../utils/billingValidation';
import { normalizeConnections } from '../utils/connections';

const citizenshipFields = ['citizenships', 'dualCitizenship', 'hasPassport'] as const;
const privateFields = [...citizenshipFields, 'connections'] as const;

export function hasConnections(input: object) {
  return Object.keys(input).some(key => key === 'connections' || key.startsWith('connections.'));
}

function validateConnections(data: Partial<IAthlete>) {
  if (Object.keys(data).some(key => key.startsWith('connections.'))) {
    throw new ErrorUtil('Update connections together.', 422);
  }
  if (data.connections !== undefined) data.connections = normalizeConnections(data.connections);
}

export function hasCitizenshipFields(input: object) {
  return Object.keys(input).some(key => citizenshipFields.some(field => key === field || key.startsWith(field + '.')));
}

// Country codes offered by the player citizenship picker, including XK for Kosovo.
const countryCodes = new Set(
  ('AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ ' +
    'CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR ' +
    'GA GB GD GE GH GM GN GQ GR GT GW GY HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KZ ' +
    'LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ ' +
    'OM PA PE PG PH PK PL PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ ' +
    'TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS XK YE ZA ZM ZW').split(' ')
);

function validateCitizenship(data: Partial<IAthlete>) {
  if (Object.keys(data).some(key => citizenshipFields.some(field => key.startsWith(field + '.')))) {
    throw new ErrorUtil('Update citizenship and passport fields as whole values.', 422);
  }
  const { citizenships, dualCitizenship, hasPassport } = data;
  if (hasPassport !== undefined && typeof hasPassport !== 'boolean') {
    throw new ErrorUtil('Passport status must be a boolean.', 422);
  }
  if (citizenships === undefined && dualCitizenship === undefined) return;
  if (!Array.isArray(citizenships) || !citizenships.length || citizenships.some(code => !countryCodes.has(code))) {
    throw new ErrorUtil('Select valid countries of citizenship.', 422);
  }
  if (new Set(citizenships).size !== citizenships.length || dualCitizenship !== (citizenships.length > 1)) {
    throw new ErrorUtil('Select one distinct country for each citizenship.', 422);
  }
}

export interface AthleteProfileInput {
  fullName: string;
  contactNumber?: string;
  email?: string;
  hometown?: string;
  birthdate?: Date;
  citizenships?: string[];
  dualCitizenship?: boolean;
  hasPassport?: boolean;
  measurements?: Map<string, string>;
  metrics?: Map<string, number>;
  college?: string;
  position?: string;
  highSchool?: string;
  awards?: string[];
  strengths?: string;
  weaknesses?: string;
  testimony?: string;
  profileImageUrl?: string;
  highlightVideos?: string[];
}

/**
 * Handles creation, retrieval, and modification of athlete profiles.
 */
export class AthleteProfileHandler extends CRUDHandler<IAthlete> {
  constructor() {
    super(AthleteModel);
  }

  /**
   * Overrides the base create method to require a userId and AthleteProfileInput.
   * @param userId User ID for the athlete
   * @param data Athlete profile input
   * @returns The created athlete document
   */
  async beforeCreate(data: IAthlete): Promise<void> {
    delete data.isTestAccount;
    validateConnections(data);
    validateCitizenship(data);
    const existing = await this.Schema.findOne({ userId: data.userId });
    if (existing) {
      throw new ErrorUtil('Athlete profile already exists for this user.', 400);
    }
  }

  async beforeUpdate(_id: string, data: Partial<IAthlete>): Promise<void> {
    // Only the dedicated admin action can change search visibility.
    delete data.isTestAccount;
    validateConnections(data);
    validateCitizenship(data);
  }

  async getProfile(data: any): Promise<IAthlete> {
    const profile = await this.fetch(data.id);
    if (!profile) throw new ErrorUtil('Unable to fetch Profile', 400);
    const billing = await BillingAccount.findOne({ profileId: profile._id }).populate('plan');
    if (!billing) {
      throw new ErrorUtil('billing information not found', 400);
    }
    const isAgentManaged = !!profile.agent?.profile && profile.agent?.status === 'active';
    console.info(`[AthleteProfileHandler] - Fetching Details for profile ${profile._id}`);
    return {
      ...profile,
      needsBillingSetup: !isAgentManaged && BillingValidator.needsBillingUpdate(billing),
    } as any as IAthlete;
  }

  async fetch(id: string, ownerProfileId?: string): Promise<any | null> {
    const [result] = await this.Schema.aggregate([
      {
        $match: { _id: new mongoose.Types.ObjectId(id) },
      },
      // Aggregations bypass the schema's select exclusions.
      ...(id === ownerProfileId ? [] : [{ $unset: [...privateFields] }]),
      {
        // find all subscriptions for the athlete,
        // each subscription will have a subscriber.profileId which is the athlete's profileId
        // and a target.profileId which is the profileId of the subscribed profile
        $lookup: {
          from: 'subscriptions',
          let: { athleteId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [{ $eq: ['$subscriber.profileId', '$$athleteId'] }, { $eq: ['$target.profileId', '$$athleteId'] }],
                },
              },
            },
            {
              $project: {
                _id: 0,
                subscribed: { $cond: [{ $eq: ['$subscriber.profileId', '$$athleteId'] }, true, false] },
                targetProfileId: '$target.profileId',
              },
            },
          ],
          as: 'subscriptions',
        },
      },
    ]);
    return result;
  }

  async fetchAll(options: PaginationOptions) {
    const pages = await super.fetchAll(options);
    for (const page of pages) {
      for (const athlete of page.entries) {
        for (const field of privateFields) delete athlete[field];
      }
    }
    return pages;
  }
}

export class PublicAthleteDirectoryHandler extends AthleteProfileHandler {
  async fetchAll(options: PaginationOptions) {
    if ([...options.filters, ...options.query, options.sort].some(input => hasCitizenshipFields(input) || hasConnections(input))) {
      throw new ErrorUtil('Cannot search by private profile fields.', 400);
    }
    return super.fetchAll({
      ...options,
      filters: [...options.filters, { isTestAccount: { $ne: true } }],
    });
  }
}

// Only mounted behind the active team membership check.
export class TeamAthleteDirectoryHandler extends CRUDHandler<IAthlete> {
  constructor() {
    super(AthleteModel);
  }

  async fetchAll(options: PaginationOptions) {
    if ([...options.filters, ...options.query, options.sort].some(hasConnections)) {
      throw new ErrorUtil('Cannot search by contact connections.', 400);
    }
    const pages = await super.fetchAll({
      ...options,
      filters: [...options.filters, { isActive: true, isTestAccount: { $ne: true } }],
    });
    // Passport status belongs on the individual athlete's overview.
    for (const page of pages) {
      for (const athlete of page.entries) {
        delete athlete.hasPassport;
        delete athlete.connections;
      }
    }
    return pages;
  }

  async fetch(id: string) {
    if (!mongoose.isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid athlete ID.', 400);
    return this.Schema.findOne({ _id: id, isActive: true, isTestAccount: { $ne: true } })
      .select('_id citizenships dualCitizenship hasPassport')
      .lean();
  }
}

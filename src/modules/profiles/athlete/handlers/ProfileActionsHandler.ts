import { isObjectIdOrHexString } from 'mongoose';
import { eventBus } from '../../../../lib/eventBus';
import { AthleteModel, IAthlete } from '../models/AthleteModel';
import { getEspnLinks } from '../utils/espnLinks';
import { ErrorUtil } from '../../../../middleware/ErrorUtil';
import BillingAccount from '../../../auth/model/BillingAccount';
import { AthleteProfileHandler } from './AtheleteProfileHandler';
import { BillingValidator } from '../../../../utils/billingValidation';
import logger from '../../../../utils/logger';

export interface EspnProfileImport {
  profileId: IAthlete['_id'];
  userId: IAthlete['userId'];
  fields: Record<string, unknown>;
  links: { text: string; href: string }[];
  importedAt: Date;
}

/**
 * Handles creation, retrieval, and modification of athlete profiles.
 */
export class ProfileActionsHandler {
  async getProfile(data: any): Promise<IAthlete> {
    logger.debug({ profileId: data.id }, 'getProfile: initiated');

    const crudHandler = new AthleteProfileHandler();
    const profile = await crudHandler.fetch(data.id, data.ownerProfileId);
    if (!profile) {
      logger.debug({ profileId: data.id }, 'getProfile: profile not found');
      throw new ErrorUtil('Unable to fetch Profile', 400);
    }
    logger.debug({ profileId: profile._id }, 'getProfile: profile fetched');

    const billing = await BillingAccount.findOne({ profileId: profile._id }).populate('plan');
    if (!billing) {
      logger.debug({ profileId: profile._id }, 'getProfile: billing account not found');
      throw new ErrorUtil('billing information not found', 400);
    }
    logger.debug({ profileId: profile._id, billingId: billing._id }, 'getProfile: billing account found');

    // Use the comprehensive billing validator
    const billingValidation = BillingValidator.validateBillingAccount(billing);
    const isAgentManaged = !!profile.agent?.profile && profile.agent?.status === 'active';
    logger.debug(
      { profileId: profile._id, isAgentManaged, billingNeedsUpdate: billingValidation.needsUpdate, billingSeverity: billingValidation.severity },
      'getProfile: billing validation complete'
    );

    return {
      ...profile,
      needsBillingSetup: isAgentManaged ? false : billingValidation.needsUpdate,
      billingValidation: isAgentManaged
        ? {
            ...billingValidation,
            needsUpdate: false,
            severity: 'info',
            reasons: ['Athlete is currently represented by an active agent seat'],
            recommendations: [],
          }
        : billingValidation,
    } as any as IAthlete;
  }

  async setTestAccount(profileId: string | undefined, isTestAccount: unknown): Promise<IAthlete> {
    if (!isObjectIdOrHexString(profileId)) throw new ErrorUtil('Invalid athlete profile ID', 400);
    if (typeof isTestAccount !== 'boolean') throw new ErrorUtil('isTestAccount must be a boolean', 400);
    const profile = await AthleteModel.findByIdAndUpdate(
      profileId,
      { $set: { isTestAccount } },
      { returnDocument: 'after', runValidators: true }
    );
    if (!profile) throw new ErrorUtil('Athlete profile not found', 404);
    return profile;
  }

  async previewEspn(espnId: string) {
    if (!/^\d{1,12}$/.test(espnId)) throw new ErrorUtil('Invalid ESPN player ID', 400);

    // Signup is public. Only return the ESPN details needed to recognize a player.
    const { data } = await fetchEspnAthlete(espnId);
    const fullName = data.fullName?.trim() || data.displayName?.trim();
    if (!fullName) throw new ErrorUtil('ESPN did not return a player name', 502);
    const photo = data.headshot?.href;
    return {
      espnId,
      fullName,
      profileImageUrl: photo && /^https:\/\/a\.espncdn\.com\/i\/headshots\//i.test(photo) ? photo : null,
      college: (await resolveCollegeName(data.college)) || null,
      position: data.position?.name?.trim() || data.position?.abbreviation?.trim() || null,
    };
  }

  async populateFromEspn(profileId: string, input: unknown, registrationUserId?: IAthlete['userId']): Promise<IAthlete> {
    const espnId = typeof input === 'string' ? input.trim() : input;
    if (!isObjectIdOrHexString(profileId)) throw new ErrorUtil('Invalid athlete profile ID', 400);
    if (typeof espnId !== 'string' || !/^\d+$/.test(espnId)) {
      throw new ErrorUtil('ESPN ID must contain only numbers', 400);
    }

    // Read stored values without schema defaults or casts hiding legacy data.
    const target = { _id: profileId, ...(registrationUserId && { userId: registrationUserId }) };
    const profile = await AthleteModel.findOne(target).lean();
    if (!profile) throw new ErrorUtil('Athlete profile not found', 404);
    if (profile.espnid && profile.espnid !== espnId) {
      throw new ErrorUtil('This athlete is already linked to another ESPN ID', 409);
    }

    const { data, league } = await fetchEspnAthlete(espnId);
    const college = profile.college ? undefined : await resolveCollegeName(data.college);
    const updates: Record<string, unknown> = getMissingFields(profile, data, league, college);
    const links = getEspnLinks(espnId, data.links ?? [], profile.links ?? []);
    const appendLinks = links.length > 0 && !!profile.links?.length;
    if (links.length && !appendLinks) updates.links = links;
    try {
      // Check the actual fields atomically, even for edits that bypass updatedAt.
      const saved = await AthleteModel.findOneAndUpdate(
        {
          ...target,
          updatedAt: profile.updatedAt,
          $expr: {
            $and: [
              { $in: [{ $ifNull: ['$espnid', null] }, [null, '', espnId]] },
              // Compare the raw array so Mongoose cannot recast athlete-entered links.
              ...(appendLinks ? [{ $eq: [{ $ifNull: ['$links', []] }, { $literal: profile.links }] }] : []),
              ...Object.keys(updates).map((path) => ({
                $in: [{ $ifNull: [`$${path}`, null] }, [null, '', []]],
              })),
            ],
          },
        },
        {
          $set: { espnid: espnId, ...updates },
          ...(appendLinks && { $push: { links: { $each: links } } }),
        },
        { returnDocument: 'after', runValidators: true }
      );
      if (!saved) throw new ErrorUtil('Profile changed. Refresh the athlete and try again.', 409);
      if (saved.userId && !saved.isTestAccount) {
        // Only the fields written by this import belong in the notice. Read
        // their final values after Mongoose casting, excluding the supplied ID.
        const paths = Object.keys(updates).filter(path => path !== 'links');
        if (paths.length || links.length) {
          const event: EspnProfileImport = {
            profileId: saved._id,
            userId: saved.userId,
            fields: Object.fromEntries(paths.map(path => [path, saved.get(path)])),
            links: links.map(({ text, href }) => ({ text, href })),
            importedAt: saved.updatedAt,
          };
          void eventBus.publish('athlete.profilePopulated', event).catch(() => {
            logger.error({ profileId: saved._id }, 'ESPN import notification failed');
          });
        }
      }
      return saved;
    } catch (err: any) {
      if (err.code === 11000) throw new ErrorUtil('This ESPN ID is already linked to another athlete', 409);
      throw err;
    }
  }
}

type EspnAthlete = {
  id: string;
  fullName?: string;
  displayName?: string;
  college?: { name?: string; $ref?: string };
  dateOfBirth?: string;
  height?: number;
  weight?: number;
  birthPlace?: IAthlete['birthPlace'];
  draft?: { year?: number; round?: number; selection?: number };
  position?: { name: string; abbreviation: string };
  experience?: { years: number };
  headshot?: { href: string };
  links?: IAthlete['links'];
};

const espnApi = 'https://sports.core.api.espn.com/v2';
const footballLeagues = ['nfl', 'college-football'] as const;
type FootballLeague = (typeof footballLeagues)[number];

async function fetchEspnAthlete(espnId: string) {
  try {
    for (const league of footballLeagues) {
      const response = await fetch(`${espnApi}/sports/football/leagues/${league}/athletes/${espnId}`, {
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 404) continue;
      if (!response.ok) throw new ErrorUtil('ESPN athlete lookup failed', 502);

      const data: EspnAthlete = await response.json();
      if (String(data?.id) !== espnId) throw new ErrorUtil('ESPN returned an unexpected athlete ID', 502);
      return { data, league };
    }
    throw new ErrorUtil('No NFL or college football player found for that ESPN ID', 404);
  } catch (err) {
    if (err instanceof ErrorUtil) throw err;
    logger.warn({ espnId, err }, 'ESPN athlete lookup failed');
    throw new ErrorUtil('Unable to retrieve athlete data from ESPN', 502);
  }
}

async function resolveCollegeName(college: EspnAthlete['college']): Promise<string | undefined> {
  if (college?.name?.trim()) return college.name.trim();
  // Use only the school ID from ESPN's reference and keep requests on the API host.
  const id = college?.$ref?.match(/\/colleges\/(\d+)(?:\?|$)/)?.[1];
  if (!id) return;
  try {
    const response = await fetch(`${espnApi}/colleges/${id}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const school = await response.json();
    if (String(school?.id) === id && typeof school.name === 'string') return school.name.trim();
  } catch (err) {
    logger.warn({ id, err }, 'ESPN school lookup failed');
  }
}

function getMissingFields(profile: Record<string, unknown>, data: EspnAthlete, league: FootballLeague, college?: string) {
  const position = data.position;
  const lineNames: Record<string, string> = { DL: 'Defensive Line', OL: 'Offensive Line' };
  const candidates = {
    fullName: data.fullName,
    college,
    birthdate: data.dateOfBirth,
    'measurements.height': data.height,
    'measurements.weight': data.weight,
    'birthPlace.city': data.birthPlace?.city,
    'birthPlace.state': data.birthPlace?.state,
    'birthPlace.country': data.birthPlace?.country,
    positions: position?.name ? [{ name: lineNames[position.abbreviation] ?? position.name, abbreviation: position.abbreviation }] : undefined,
    // College experience is class standing (e.g. Senior), not years played.
    ...(league === 'nfl' && {
      'draft.year': data.draft?.year,
      'draft.round': data.draft?.round,
      'draft.pick': data.draft?.selection,
      experienceYears: data.experience?.years,
    }),
    profileImageUrl: data.headshot?.href,
  };

  const isEmpty = (value: unknown) => value == null || value === '' || (Array.isArray(value) && !value.length);
  const missing = Object.entries(candidates).filter(([path, value]) => {
    const stored = path.split('.').reduce<unknown>(
      (parent, key) => parent && typeof parent === 'object' ? Reflect.get(parent, key) : undefined,
      profile
    );
    return isEmpty(stored) && !isEmpty(value);
  });
  return Object.fromEntries(missing);
}

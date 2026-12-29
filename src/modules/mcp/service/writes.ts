import { z } from 'zod';
import { ClientSession } from 'mongoose';
import { Actor } from '../types/McpTypes';
import { id, requireAccess } from './permissions';
import { InterestHandler } from '../../interests/handlers/InterestHandler';
import { ConversationHandler } from '../../messaging/handlers/Conversation.handler';
import { PostModel } from '../../feed/model/Post.model';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import Team from '../../profiles/team/model/TeamModel';
import { ResumeProfile } from '../../profiles/resume/models/ResumeProfile';
import {
  validateManagedProfileUpdate,
  validateManagedResumeSectionBody,
} from '../../profiles/agent/managedAthlete/ManagedAthleteValidation';
import ScoutReport from '../../scout/models/ScoutReport';
import { ScoutModel } from '../../profiles/scout/model/ScoutProfile';
import { ratingFromBreakdown } from '../../scout/utils/rating';
import { reportInput } from '../../scout/utils/reportInput';
import { Delivery } from '../model/McpGrant';
import { stable } from '../util/mcpCredentials';
import { McpError } from '../util/McpError';
import { isPublish, mediaLimit, postAttachments } from '../util/postMedia';

const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .regex(/^[^<>\x00]*$/);
const url = z
  .url({ protocol: /^https$/ })
  .max(1024)
  .refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password;
  });
const action = { operationId: z.string().regex(/^[a-zA-Z0-9_-]{8,96}$/) };
const profile = z
  .strictObject({
    bio: text(500),
    college: text(150),
    highSchool: text(150),
    graduationYear: z.number().int(),
    experienceYears: z.number().int(),
    positions: z.array(text(50)).min(1).max(20),
    strengths: text(1000),
    weaknesses: text(1000),
    testimony: text(1500),
  })
  .partial();
const team = z
  .strictObject({
    bio: text(3000),
    history: text(5000),
    location: text(180),
    league: text(150),
    coachName: text(120),
    email: z.email(),
    phone: text(40),
  })
  .partial();
const post = z.strictObject({ ...action, body: text(5000).optional(), ...postAttachments })
  .refine((p) => !!(p.body || p.media?.length || p.photos?.length), 'Include a caption or at least one attachment.')
  .refine((p) => (p.media?.length ?? 0) + (p.photos?.length ?? 0) <= mediaLimit, 'Attach up to 10 items.');
const sectionFields = { experience: 'experiences', education: 'education', award: 'awards', media: 'media' } as const;
export const writes: Record<string, z.ZodObject<any>> = {
  'athlete.profile.update': z.strictObject({ ...action, changes: profile }),
  'athlete.resume.update': z.strictObject({
    ...action,
    section: z.enum(['experience', 'education', 'award', 'media']),
    itemId: id.optional(),
    changes: z
      .strictObject({
        orgName: text(150),
        league: text(120),
        level: text(40),
        position: text(100),
        startDate: text(30),
        endDate: text(30),
        achievements: z.array(text(400)).max(40),
        school: text(160),
        degreeOrProgram: text(160),
        notes: text(1500),
        title: text(150),
        org: text(160),
        year: z.number().int(),
        description: text(1000),
        kind: z.enum(['link', 'image', 'video']),
        url,
        label: text(200),
      })
      .partial(),
  }),
  'athlete.interest': z.strictObject({ ...action, teamId: id, note: text(500).optional() }),
  'athlete.reply': z.strictObject({ ...action, conversationId: id, body: text(4000) }),
  'athlete.publish': post,
  'admin.publish': post,
  'admin.teamEdit': z.strictObject({ ...action, targetId: id, changes: team, source: url }),
  'admin.athleteEdit': z.strictObject({ ...action, targetId: id, changes: profile, source: url }),
  'scout.draft': z.strictObject({
    ...action,
    athleteId: id,
    sport: text(100),
    league: text(100),
    reportType: z.enum(['game', 'evaluation', 'camp', 'combine', 'interview', 'other']),
    observations: text(5000),
    recommendations: text(2500).optional(),
    ratingBreakdown: z.record(
      z.string().regex(/^[A-Za-z][ A-Za-z0-9_-]{0,60}$/),
      z.strictObject({ score: z.number().min(1).max(5), comments: text(500).optional() })
    ),
  }),
  'scout.submit': z.strictObject({ ...action, reportId: id }),
};

export function compareChanges(current: any, changes: any, before?: any) {
  const fields = Object.keys(changes).filter((k) => stable(current[k]) !== stable(changes[k]));
  const baseline = Object.fromEntries(Object.keys(changes).map((k) => [k, current[k] ?? null]));
  const conflict = !!before && fields.some((k) => stable(before[k]) !== stable(current[k]));
  return { fields, baseline, conflict };
}

export async function prepare(actor: Actor, key: string, x: any, session: ClientSession, before?: any) {
  const target = x.targetId || x.teamId || x.conversationId || x.reportId || x.athleteId || x.itemId || actor.profileId;
  let current: any = {},
    changes = x.changes;
  let save: (patch: any) => Promise<any>;
  let forceReview = false;
  const record = async (event: string, reference: any) => {
    await Delivery.create(
      [{ key: event + ':' + actor.grantId + ':' + x.operationId, event, reference, due: new Date() }],
      { session }
    );
    return { id: String(reference) };
  };
  if (['athlete.profile.update', 'admin.teamEdit', 'admin.athleteEdit'].includes(key)) {
    const isTeam = key === 'admin.teamEdit';
    const model = isTeam ? Team : AthleteModel;
    const filter: any = { _id: target, isActive: true };
    if (actor.role === 'athlete') filter.userId = actor.ownerId;
    const doc = await (model as any).findOne(filter).session(session);
    requireAccess(doc);
    if (!isTeam) changes = validateManagedProfileUpdate(changes);
    current = doc.toObject();
    if (actor.role === 'admin')
      forceReview = Object.keys(changes).some((key) => {
        const value = current[key];
        const empty =
          value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
        return !empty && stable(value) !== stable(changes[key]);
      });
    save = async (patch) => {
      requireAccess(
        (await (model as any).updateOne(filter, { $set: patch }, { session, runValidators: true })).matchedCount
      );
      return { id: target };
    };
  } else if (key === 'athlete.resume.update') {
    const owner = { kind: 'AthleteProfile', ref: actor.profileId };
    const doc =
      (await ResumeProfile.findOne({ 'owner.kind': owner.kind, 'owner.ref': actor.profileId }).session(session)) ||
      new ResumeProfile({ owner, visibility: 'private', version: 0 });
    const section = sectionFields[x.section as keyof typeof sectionFields];
    const items: any = doc.get(section);
    const existing = x.itemId ? items.id(x.itemId) : null;
    if (x.itemId) requireAccess(existing);
    changes = validateManagedResumeSectionBody(
      x.section,
      { ...changes, owner, resumeId: String(doc._id) },
      actor.profileId,
      x.itemId ? 'update' : 'create'
    ).patch;
    current = existing?.toObject() || {};
    save = async (patch) => {
      if (existing) existing.set(patch);
      else items.push(patch);
      doc.version = (doc.version || 0) + 1;
      await doc.save({ session });
      return { id: String(doc._id), itemId: String(existing ? existing._id : items[items.length - 1]._id) };
    };
  } else if (key === 'scout.submit') {
    const draft = await ScoutReport.findOne({
      _id: target,
      scoutId: actor.scoutId,
      isDraft: true,
      isFinalized: { $ne: true },
      reviewId: { $exists: false },
    }).session(session);
    requireAccess(
      draft && !(await AthleteModel.exists({ _id: draft.athleteId, userId: actor.ownerId }).session(session))
    );
    ratingFromBreakdown(draft.ratingBreakdown);
    current = { draft: draft.toObject({ flattenMaps: true }) };
    changes = { draft: 'Submit for independent human review' };
    save = async () => {
      draft.isDraft = false;
      draft.status = 'pending';
      await draft.save({ session });
      return { id: target };
    };
  } else {
    return {
      target,
      fields: Object.keys(x).filter((k) => k !== 'operationId'),
      baseline: {},
      conflict: false,
      forceReview: false,
      apply: async () => {
        if (key === 'athlete.interest') {
          const result = await new InterestHandler().expressInterest({
            athleteProfileId: actor.profileId,
            initiatedByUserId: actor.ownerId,
            teamId: x.teamId,
            note: x.note,
            session,
          });
          return record('athlete.interest.expressed', result.interest._id);
        }
        if (key === 'athlete.reply') {
          const message = await new ConversationHandler().sendMessage(
            x.conversationId,
            actor.ownerId,
            actor.profileId,
            'athlete',
            x.body,
            session
          );
          return record('conversation.message', message._id);
        }
        if (isPublish(key)) {
          const created = new PostModel({
            userId: actor.ownerId,
            profile: { type: actor.role, id: actor.profileId },
            authorId: 'user:' + actor.ownerId + ';profile:' + actor.profileId,
            body: x.body,
            media: x.media,
            visibility: 'public',
          });
          await created.save({ session });
          return record('post', created._id);
        }
        if (key === 'scout.draft') {
          const scout = await ScoutModel.findById(actor.scoutId).session(session);
          const athlete = await AthleteModel.findOne({
            _id: x.athleteId,
            isActive: true,
            userId: { $ne: actor.ownerId },
          }).session(session);
          requireAccess(scout && athlete);
          const draft = new ScoutReport({
            ...reportInput(x),
            scoutId: scout._id,
            athleteId: athlete._id,
            athlete: { name: athlete.fullName },
            scout: { name: scout.displayName || 'Scout' },
            isDraft: true,
            isFinalized: false,
            isPublic: false,
            status: 'pending',
          });
          await draft.save({ session });
          return { id: String(draft._id) };
        }
        throw new McpError('unsupported', 'Unsupported operation.');
      },
    };
  }
  if (!Object.keys(changes).length) throw new McpError('invalid_request', 'Supply at least one field.');
  const diff = compareChanges(current, changes, before);
  return {
    ...diff,
    target,
    forceReview,
    apply: () => save(Object.fromEntries(diff.fields.map((k) => [k, changes[k]]))),
  };
}

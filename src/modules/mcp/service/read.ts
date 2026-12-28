import { z } from 'zod';
import { Actor } from '../types/McpTypes';
import { id, requireAccess } from './permissions';
import { InterestHandler } from '../../interests/handlers/InterestHandler';
import { ConversationHandler } from '../../messaging/handlers/Conversation.handler';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { ProfessionalProfileModel } from '../../profiles/professional/model/ProfessionalProfile';
import Team from '../../profiles/team/model/TeamModel';
import { ResumeProfile } from '../../profiles/resume/models/ResumeProfile';
import { PortfolioReviewService } from '../../scout/services/PortfolioReview.service';
import { PortfolioAccessService } from '../../scout/services/PortfolioAccess.service';
import { Submission, SubmittedItem, Review, Portfolio } from '../../scout/models/Portfolio';
import Ticket from '../../support/models/Support';
import Group from '../../support/models/SupportGroups';
import Message from '../../support/models/SupportMessage';
import Admin from '../../profiles/admin/model/AdminModel';
import Billing from '../../auth/model/BillingAccount';
import { McpAudit } from '../model/McpAudit';
import { report } from './revenue';

const page = z.number().int().min(1).max(10000).default(1);
const directory = z.strictObject({ id: id.optional(), search: z.string().trim().max(80).optional(), page });
const history = z.strictObject({
  page,
  agent: z.string().max(100).optional(),
  event: z.string().max(100).optional(),
  ownerId: id.optional(),
  target: z.string().max(160).optional(),
  since: z.iso.datetime().optional(),
});
export const reads: Record<string, z.ZodObject<any>> = {
  'athlete.quota': z.strictObject({}),
  'athlete.profile.read': z.strictObject({}),
  'athlete.resume.read': z.strictObject({}),
  'athlete.teams': directory.extend({ position: z.string().max(40).optional(), recruiting: z.boolean().optional() }),
  'athlete.inbox': z.strictObject({ conversationId: id.optional(), page }),
  'admin.teams': directory,
  'admin.athletes': directory,
  'admin.professionals': directory,
  'admin.tickets': z.strictObject({ page, since: z.iso.datetime().optional(), status: z.string().max(30).optional() }),
  'admin.conversation': z.strictObject({ ticketId: id, page }),
  'admin.requester': z.strictObject({ ticketId: id }),
  'admin.revenue': z.strictObject({
    month: z
      .string()
      .regex(/^20\d\d-(0[1-9]|1[0-2])$/)
      .optional(),
  }),
  'admin.subscription': z.strictObject({ billingId: id.optional(), profileId: id.optional(), page }),
  'admin.activity': history,
  'admin.adminHistory': history,
  'admin.profileHistory': history,
  'scout.research': z.strictObject({ page, submissionId: id.optional() }),
};

export function activity(ownerId: string, role: string, key: string, x: any) {
  const filter: any =
    key === 'admin.activity'
      ? { ownerId, role: role === 'admin' ? { $in: ['admin', 'scout'] } : role }
      : {
          role: key === 'admin.adminHistory' ? { $in: ['admin', 'scout'] } : 'athlete',
          ...(x.ownerId ? { ownerId: x.ownerId } : {}),
        };
  for (const field of ['agent', 'target', 'event']) if (x[field]) filter[field] = x[field];
  if (x.since) filter.createdAt = { $gte: new Date(x.since) };
  return McpAudit.find(filter)
    .sort({ _id: -1 })
    .skip((x.page - 1) * 30)
    .limit(30)
    .lean();
}
export const historyInput = history;
const athleteFields =
  'fullName bio college highSchool graduationYear sport positions experienceYears strengths weaknesses testimony awards updatedAt';
const teamFields =
  'name location bio history league coachName links positionsNeeded isActivelyRecruiting openToTryouts updatedAt';
export async function read(a: Actor, key: string, x: any): Promise<any> {
  const skip = ((x.page || 1) - 1) * 25;
  const find = async (model: any, field: string, fields: string, extra: object = {}) => {
    const filter: any = { isActive: { $ne: false }, ...extra };
    if (x.id) filter._id = x.id;
    if (x.search) filter[field] = { $regex: x.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    return model.find(filter).select(fields).sort({ _id: 1 }).skip(skip).limit(25).lean();
  };
  switch (key) {
    case 'athlete.quota':
      return new InterestHandler().getQuota(a.profileId);
    case 'athlete.profile.read':
      return AthleteModel.findOne({ _id: a.profileId, userId: a.ownerId }).select(athleteFields).lean();
    case 'athlete.resume.read':
      return ResumeProfile.findOne({ 'owner.kind': 'AthleteProfile', 'owner.ref': a.profileId })
        .select('experiences education awards media visibility')
        .lean();
    case 'athlete.teams':
      return find(Team, 'name', teamFields, {
        isTestAccount: { $ne: true },
        ...(x.position ? { positionsNeeded: x.position } : {}),
        ...(x.recruiting !== undefined ? { isActivelyRecruiting: x.recruiting } : {}),
      });
    case 'athlete.inbox': {
      const service = new ConversationHandler();
      if (!x.conversationId)
        return (await service.getConversationsForUser(a.ownerId, a.profileId, 'athlete'))
          .slice(skip, skip + 25)
          .map((c: any) => ({
            id: c._id,
            team: c.participants.team?.name,
            updatedAt: c.updatedAt,
            unread: c.hasUnreadMessages,
          }));
      const thread = await service.getConversation(x.conversationId, 'athlete', a.profileId);
      return thread.messages
        .slice()
        .reverse()
        .slice(skip, skip + 25)
        .map((m: any) => ({ role: m.sender.role, content: m.content, createdAt: m.createdAt }));
    }
    case 'admin.tickets':
    case 'admin.requester':
    case 'admin.conversation': {
      const global = await Admin.exists({ _id: a.profileId, user: a.ownerId, roles: 'admin' });
      const scope: any = global
        ? {}
        : {
            groups: {
              $in: await Group.find({ agents: { $in: [a.profileId, a.ownerId] }, isActive: true }).distinct('_id'),
            },
          };
      if (key === 'admin.tickets') {
        if (x.since) scope.updatedAt = { $gt: new Date(x.since) };
        if (x.status) scope.status = x.status;
        const tickets = await Ticket.find(scope)
          .select('priority status category createdAt updatedAt')
          .sort({ updatedAt: -1, _id: -1 })
          .skip(skip)
          .limit(25)
          .lean<
            Array<{
              _id: unknown;
              createdAt?: Date;
              updatedAt?: Date;
              status: string;
              priority: string;
              category: string[];
            }>
          >();
        return tickets.map((ticket) => ({
          ...ticket,
          ageHours: ticket.createdAt ? Math.floor((Date.now() - new Date(ticket.createdAt).getTime()) / 3600000) : null,
          url: process.env.FAP_MCP_ADMIN_ORIGIN + '/account_details/support/' + ticket._id,
        }));
      }
      const ticket = await Ticket.findOne({ ...scope, _id: x.ticketId })
        .select(key === 'admin.requester' ? 'requesterDetails' : 'subject description')
        .lean();
      requireAccess(ticket);
      if (key === 'admin.requester') return ticket.requesterDetails;
      const messages = await Message.find({ ticket: ticket._id })
        .select('message createdAt')
        .sort({ _id: -1 })
        .skip(skip)
        .limit(25)
        .lean();
      return { ...ticket, messages };
    }
    case 'admin.subscription':
      return Billing.find({ ...(x.billingId && { _id: x.billingId }), ...(x.profileId && { profileId: x.profileId }) })
        .select(
          'profileId status plan profileType nextBillingDate pendingCancellation needsUpdate isYearly smartRetries.status'
        )
        .sort({ _id: 1 })
        .skip(skip)
        .limit(25)
        .lean();
    case 'admin.revenue':
      return report(x.month);
    case 'admin.teams':
      return find(Team, 'name', teamFields);
    case 'admin.athletes':
      return find(AthleteModel, 'fullName', athleteFields);
    case 'admin.professionals':
      return find(
        ProfessionalProfileModel,
        'displayName',
        'displayName headline bio location desiredRoles industries updatedAt'
      );
    case 'admin.activity':
    case 'admin.adminHistory':
    case 'admin.profileHistory':
      return activity(a.ownerId, a.role, key, x);
    case 'scout.research': {
      const access = new PortfolioAccessService();
      const scout = await access.scout(a.ownerId);
      requireAccess(String(scout._id) === a.scoutId);
      if (!x.submissionId) return new PortfolioReviewService().queue(a.ownerId, x.page, 25);
      const submission = await Submission.findById(x.submissionId).lean();
      requireAccess(submission && !(await AthleteModel.exists({ _id: submission.athleteId, userId: a.ownerId })));
      if (!(await Review.exists({ submissionId: submission._id, scoutId: scout._id, status: { $ne: 'cancelled' } }))) {
        requireAccess(
          await Portfolio.exists({
            athleteId: submission.athleteId,
            withdrawn: false,
            latestSubmission: submission._id,
          })
        );
        await access.requireEntitled(submission.athleteId);
      }
      const items = await SubmittedItem.find({ submissionId: submission._id, athleteId: submission.athleteId })
        .select('kind title description text url startSeconds endSeconds')
        .sort({ order: 1, _id: 1 })
        .skip(skip)
        .limit(25)
        .lean();
      return { ...submission, items };
    }
  }
  requireAccess(false);
}

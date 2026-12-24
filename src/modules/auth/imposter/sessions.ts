import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import User from '../model/User';
import Admin from '../../profiles/admin/model/AdminModel';
import Team from '../../profiles/team/model/TeamModel';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { SupportAction, SupportSession } from './models';

const HOUR = 60 * 60 * 1000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export const supportPrefix = 'imp_';
export const launchGrant = 'imposter.teams';
export const historyGrant = 'imposter.teams.history';

function canLaunch(admin: { roles: readonly string[] }) {
  return admin.roles.some(role => role === 'admin' || role === 'developer');
}

export async function requireOwner(req: AuthenticatedRequest, permission: string, deniedMessage?: string) {
  if (req.imposter || req.headers['x-service-name'] !== 'admin') {
    throw new ErrorUtil('Open the Admin portal to use Imposter.', 403);
  }
  if (req.personalLogin === false) {
    throw new ErrorUtil('Master-password sessions cannot use Imposter. Sign in with your own password.', 403);
  }
  if (req.personalLogin !== true) {
    throw new ErrorUtil('This session has no login verification. Sign out and sign in again using the Auth portal connected to this API.', 403);
  }
  const admin = await Admin.findOne({ user: req.user._id, permissions: permission }).lean();
  const reviewer = permission === historyGrant && admin?.roles.includes('support');
  if (!admin || (!canLaunch(admin) && !(reviewer && admin.permissions.includes('teams.read')))) {
    const message = permission === historyGrant ? 'View Imposter History permission required.' : 'Launch Team Imposter permission required.';
    throw new ErrorUtil(deniedMessage ?? message, 403);
  }
  return admin;
}

export async function start(req: AuthenticatedRequest) {
  const admin = await requireOwner(req, launchGrant);
  const id = req.body?.teamId;
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) ||
      !await Team.exists({ _id: id, isActive: { $ne: false } })) {
    throw new ErrorUtil('Select an active team.', 400);
  }
  const code = secret();
  const deadline = new Date(Date.now() + 60000);
  await SupportSession.create({ actor: req.user._id, admin: admin._id, profileType: 'team',
    profileId: id, codeHash: digest(code), discardAt: deadline, expiresAt: deadline });
  return { code };
}

export async function exchange(code: unknown) {
  if (typeof code !== 'string' || !/^[\w-]{43}$/.test(code)) throw new ErrorUtil('Invalid handoff.', 401);
  const token = supportPrefix + secret();
  const now = new Date();
  const session = await SupportSession.findOneAndUpdate(
    { codeHash: digest(code), endedAt: null, discardAt: { $gt: now }, startedAt: { $exists: false } },
    { $unset: { codeHash: 1, discardAt: 1 }, $set: {
      startedAt: now, expiresAt: new Date(now.getTime() + HOUR), tokenHash: digest(token),
    } }, { new: true });
  if (!session) throw new ErrorUtil('Handoff expired or already used.', 401);
  const context = await resolveSupport(token);
  return { token, ...context };
}

export async function resolveSupport(token: string) {
  const session = await SupportSession.findOne({ tokenHash: digest(token), endedAt: null,
    profileType: 'team', expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw new ErrorUtil('Imposter session ended.', 401);
  const [user, admin, team] = await Promise.all([
    User.exists({ _id: session.actor, isActive: true, pendingRemoval: { $ne: true } }),
    Admin.findOne({ _id: session.admin, user: session.actor, permissions: launchGrant }).lean(),
    Team.findOne({ _id: session.profileId, isActive: { $ne: false } }).select('name').lean(),
  ]);
  if (!user || !admin || !canLaunch(admin) || !team) {
    await end(String(session._id), 'revoked');
    throw new ErrorUtil('Imposter access revoked.', 401);
  }
  return { sessionId: String(session._id), actorId: String(session.actor),
    teamId: String(session.profileId), teamName: team.name, expiresAt: session.expiresAt };
}

export async function extend(sessionId: string, previous: Date) {
  const now = new Date();
  const updated = await SupportSession.findOneAndUpdate(
    { _id: sessionId, endedAt: null, expiresAt: { $eq: previous, $gt: now, $lte: new Date(now.getTime() + 300000) } },
    { $set: { expiresAt: new Date(previous.getTime() + HOUR) }, $push: { extensions: now } }, { new: true });
  if (!updated) throw new ErrorUtil('Extensions are available in the final five minutes.', 409);
  const { updateSupportSockets } = await import('../../../socket/socketConnection');
  updateSupportSockets(sessionId, updated.expiresAt);
  return { expiresAt: updated.expiresAt };
}

export async function end(sessionId: string, endReason: 'exit' | 'revoked') {
  await SupportSession.updateOne({ _id: sessionId, endedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { endedAt: new Date(), endReason } });
  const { updateSupportSockets } = await import('../../../socket/socketConnection');
  updateSupportSockets(sessionId);
}

// Prevent an old session (or unused code) becoming usable again after a re-grant.
export async function revokeAdminSessions(admin: string) {
  const now = new Date();
  const active = { admin, endedAt: null, expiresAt: { $gt: now } };
  const sessions = await SupportSession.find(active).select('_id').lean();
  await SupportSession.updateMany(active, { $set: { endedAt: now, endReason: 'revoked' } });
  if (sessions.length) {
    const { updateSupportSockets } = await import('../../../socket/socketConnection');
    for (const session of sessions) updateSupportSockets(String(session._id));
  }
}

export async function history(req: AuthenticatedRequest) {
  await requireOwner(req, historyGrant);
  const profileId = req.params.id;
  if (!profileId || !Types.ObjectId.isValid(profileId)) throw new ErrorUtil('Invalid team.', 400);
  const page = Math.max(1, Math.min(10000, Number.parseInt(String(req.query.page), 10) || 1));
  const rows = await SupportSession.find({ profileId, profileType: 'team', startedAt: { $exists: true } })
    .sort({ startedAt: -1, _id: -1 }).skip((page - 1) * 10).limit(11)
    .select('actor startedAt extensions expiresAt endedAt endReason').populate('actor', 'fullName').lean();
  const sessions = rows.slice(0, 10);
  const actions = await SupportAction.find({ profileId, session: { $in: sessions.map(row => row._id) } })
    .select('session action resource fields at outcome').sort({ at: 1 }).lean();
  return { more: rows.length > 10, sessions: sessions.map(row => ({
    ...row, status: row.endReason || (row.expiresAt.getTime() <= Date.now() ? 'expired' : 'active'),
    actions: actions.filter(event => String(event.session) === String(row._id)),
  })) };
}

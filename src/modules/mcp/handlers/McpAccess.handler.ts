import { ClientSession, Types } from 'mongoose';
import User from '../../auth/model/User';
import Admin from '../../profiles/admin/model/AdminModel';
import { ScoutModel } from '../../profiles/scout/model/ScoutProfile';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import Billing from '../../auth/model/BillingAccount';
import Feature from '../../auth/model/FeatureSchema';
import Plan from '../../auth/model/PlanSchema';
import { McpGrant, Delegation } from '../model/McpGrant';
import { McpClient } from '../model/McpClient';
import { Actor, Capability } from '../types/McpTypes';
import { McpError } from '../util/McpError';
import { grantExpiry } from '../util/grantExpiry';
import { checkPilotUser, pilotTools } from '../util/pilot';
import { isAthletePreviewUser } from '../util/athletePreview';
import { adminKeys, athleteKeys, permittedModes, registry, requireAccess } from '../service/permissions';

// Check the live references and their ownership, including on OAuth refresh and tool execution.
export async function athletePreview(ownerId: string, session?: ClientSession) {
  checkPilotUser(ownerId);
  const s = session || null;
  const refs = (await User.findById(ownerId).select('profileRefs').session(s).lean())?.profileRefs;
  requireAccess(refs && isAthletePreviewUser(ownerId, refs));
  const admin = await Admin.exists({ _id: refs.admin, user: ownerId }).session(s);
  const athlete = await AthleteModel.exists({ _id: refs.athlete, userId: ownerId, isActive: true }).session(s);
  requireAccess(admin && athlete);
  return { admin, athlete };
}

export async function athleteAccess(ownerId: string, session?: ClientSession) {
  const { admin, athlete } = await athletePreview(ownerId, session);
  const s = session || null;
  const fid = process.env.FAP_MCP_FEATURE_ID;
  requireAccess(athlete && fid && Types.ObjectId.isValid(fid), 'AI Agent Access is not available.');
  const billing: any = await Billing.findOne({ profileId: athlete._id })
    .sort({ updatedAt: -1, _id: -1 })
    .select('+aiAccessVersion')
    .session(s)
    .lean();
  requireAccess(
    billing &&
      ['trialing', 'active'].includes(billing.status) &&
      !billing.pendingRemoval &&
      !billing.needsUpdate &&
      (!billing.pendingCancellation || billing.nextBillingDate > new Date()),
    'An eligible subscription is required.'
  );
  // The renewal worker may run after the effective instant. Do not extend
  // access to the previous plan during this interval.
  const scheduled = billing.scheduledPlanChange;
  const effectivePlan = scheduled?.plan && scheduled.effectiveDate <= new Date() ? scheduled.plan : billing.plan;
  const plan: any = await Plan.findOne({ _id: effectivePlan, isActive: true, features: fid })
    .select('+aiAccessVersion')
    .session(s)
    .lean();
  const feature: any = await Feature.findOne({ _id: fid, isActive: true }).select('+aiAccessVersion').session(s).lean();
  requireAccess(plan && feature, 'AI Agent Access is not in this plan.');
  const stamp = [billing, plan, feature].map((x) => String(x._id) + '-' + (x.aiAccessVersion || 0)).join('/');
  return {
    profileId: String(athlete._id),
    epoch: stamp,
    allowed: pilotTools(athleteKeys),
    locks: [
      [Billing, billing._id],
      [Plan, plan._id],
      [Feature, feature._id],
      [AthleteModel, athlete._id],
      [Admin, admin._id],
    ],
  };
}

export async function adminAccess(ownerId: string, session?: ClientSession) {
  checkPilotUser(ownerId);
  const s = session || null;
  const admin = await Admin.findOne({ user: ownerId, roles: { $in: ['admin', 'developer'] } })
    .session(s)
    .lean();
  requireAccess(admin);
  const delegation = await Delegation.findOne({ adminId: admin._id }).session(s).lean();
  const scout = await ScoutModel.findOne({ user: ownerId, isActive: true }).session(s).lean();
  const allowed = pilotTools(adminKeys).filter((key) => {
    if (!delegation?.allowed.includes(key)) return false;
    const permission = registry[key][1];
    if (key.startsWith('scout.')) return scout && scout.permissions?.includes(permission!);
    if (key === 'admin.teamEdit' && !admin.permissions.includes('imposter.teams')) return false;
    return !permission || admin.permissions.includes(permission);
  });
  return { profileId: String(admin._id), allowed, admin, delegation, scout, machine: !!delegation?.machine };
}

export async function loadActor(
  grantId: string,
  clientId: string,
  ceiling: Capability[] = ['agent'],
  session?: ClientSession
): Promise<Actor> {
  const s = session || null;
  const grant = await McpGrant.findOne({ _id: grantId, clientId, isActive: true, revokedAt: null }).session(s).lean();
  const client = await McpClient.findOne({ clientId, isActive: true }).session(s).lean();
  if (!grant || !client || grant.kind !== client.kind || !ceiling.includes('agent'))
    throw new McpError('invalid_token', 'Inactive connection.', 401);
  const expiresAt = grantExpiry(grant.expiresAt, grant.createdAt);
  if (expiresAt <= new Date())
    throw new McpError('invalid_token', 'Agent access expired. Reauthorize the connection in AI Agents.', 401);
  const ownerId = String(grant.ownerId);
  requireAccess(
    await User.exists({ _id: ownerId, isActive: true, isEmailVerified: true, pendingRemoval: { $ne: true } }).session(s)
  );
  const actor: Actor = {
    grantId,
    clientId,
    ownerId,
    role: grant.role,
    profileId: String(grant.profileId),
    name: grant.name,
    capabilities: ['agent'],
    ceiling,
    version: grant.version,
    expiresAt,
    modes: {},
    permissions: [],
  };
  if (grant.role === 'athlete') {
    const access = await athleteAccess(ownerId, session);
    requireAccess(
      grant.kind === 'interactive' && actor.profileId === access.profileId && grant.epoch === access.epoch,
      'Reactivate this connection in AI Agents.'
    );
    actor.modes = permittedModes(grant.modes, access.allowed);
  } else {
    const access = await adminAccess(ownerId, session);
    requireAccess(
      grant.role === 'admin' &&
        actor.profileId === access.profileId &&
        (grant.kind !== 'machine' || (access.machine && String(client.machineOwner) === ownerId))
    );
    const sameScout = grant.scoutId && String(grant.scoutId) === String(access.scout?._id);
    actor.modes = permittedModes(
      grant.modes,
      access.allowed.filter((k) => !k.startsWith('scout.') || sameScout)
    );
    actor.permissions = access.admin.permissions;
    actor.scoutId = sameScout ? String(grant.scoutId) : undefined;
  }
  requireAccess(Object.keys(actor.modes).length);
  return actor;
}

// Serialize mutations with revocation and entitlement changes in the same Mongo transaction.
export async function touchActor(actor: Actor, session: ClientSession): Promise<Actor> {
  const current = await loadActor(actor.grantId, actor.clientId, actor.ceiling, session);
  requireAccess(current.version === actor.version);
  const locks: any[] = [
    [McpGrant, actor.grantId],
    [User, actor.ownerId],
  ];
  if (actor.role === 'athlete') locks.push(...(await athleteAccess(actor.ownerId, session)).locks);
  else {
    locks.push([Admin, actor.profileId]);
    if (current.scoutId) locks.push([ScoutModel, current.scoutId]);
    requireAccess(
      (await Delegation.updateOne({ adminId: actor.profileId }, { $inc: { uses: 1 } }, { session })).matchedCount
    );
  }
  for (const [model, id] of locks) {
    requireAccess(
      (
        await model.collection.updateOne(
          { _id: new Types.ObjectId(String(id)) },
          { $inc: { mcpFence: 1 } },
          { session }
        )
      ).matchedCount
    );
  }
  requireAccess(
    (await McpClient.updateOne({ clientId: actor.clientId, isActive: true }, { $inc: { useCount: 1 } }, { session }))
      .matchedCount
  );
  return current;
}

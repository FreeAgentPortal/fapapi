import { z } from 'zod';
import { ClientSession } from 'mongoose';
import Admin from '../../profiles/admin/model/AdminModel';
import { McpClient } from '../model/McpClient';
import { Action, Delegation, McpGrant, RequestApp } from '../model/McpGrant';
import { McpCredential } from '../model/McpCredential';
import { athleteAccess, athletePreview, adminAccess } from './McpAccess.handler';
import { checkPilotUser, pilotTools, pilotUsers, codexCallback, codexClientId, codexSetup } from '../util/pilot';
import { audit } from './McpAudit.handler';
import { decide } from './actions';
import {
  id,
  adminKeys,
  alwaysAsk,
  askOnReplacement,
  registry,
  permittedModes,
  ownerAccess,
  requireAccess,
} from '../service/permissions';
import { activity, historyInput } from '../service/read';
import { McpError } from '../util/McpError';
import { digest, opaque } from '../util/mcpCredentials';
import { transaction } from '../util/mcpTransaction';
import { grantExpiry, nextGrantExpiry } from '../util/grantExpiry';
import { museCallback, museClientId } from '../util/oauthContracts';

const label = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[^<>\x00-\x1f]+$/);
const callback = z
  .url()
  .max(1800)
  .refine((s) => {
    const u = new URL(s);
    return (
      !u.username &&
      !u.password &&
      !u.hash &&
      (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)))
    );
  });
const commands = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('state'), request: id.optional() }),
  z.strictObject({
    action: z.literal('history'),
    scope: z.enum(['admin.activity', 'admin.adminHistory', 'admin.profileHistory']),
    filters: historyInput,
  }),
  z.strictObject({ action: z.literal('request'), name: label, url: z.url({ protocol: /^https$/ }).max(512) }),
  z.strictObject({
    action: z.literal('register'),
    clientId: z.string().regex(/^[a-zA-Z0-9_-]{3,100}$/),
    name: label,
    redirectUris: z.array(callback).max(10),
    machineOwner: id.optional(),
    requestId: id.optional(),
  }),
  z.strictObject({ action: z.literal('disable'), clientId: label }),
  z.strictObject({
    action: z.literal('delegate'),
    adminId: id,
    allowed: z.array(z.string()).max(50),
    machine: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('connect'),
    clientId: label,
    name: label,
    modes: z.record(z.string(), z.enum(['allow', 'ask', 'review'])),
  }),
  z.strictObject({
    action: z.literal('configure'),
    grantId: id,
    modes: z.record(z.string(), z.enum(['allow', 'ask', 'review'])),
  }),
  z.strictObject({
    action: z.literal('manage'),
    grantId: id,
    change: z.enum(['pause', 'reactivate', 'reauthorize', 'revoke', 'rotate']),
  }),
  z.strictObject({
    action: z.literal('decide'),
    requestId: id,
    revision: z.number().int().min(0),
    approve: z.boolean(),
  }),
]);
async function invalidate(where: object, session: ClientSession) {
  const ids = await McpGrant.find(where).distinct('_id').session(session);
  await McpCredential.updateMany(
    { grantId: { $in: ids }, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { session }
  );
  await Action.updateMany(
    { grantId: { $in: ids }, status: { $in: ['pending', 'confirmation_required'] } },
    { $set: { status: 'expired' }, $unset: { input: 1, before: 1 } },
    { session }
  );
  await McpGrant.updateMany(where, { $inc: { version: 1 } }, { session });
}

export async function portal(
  ownerId: string,
  role: 'athlete' | 'admin',
  body: unknown,
  resource = process.env.FAP_MCP_URL
) {
  checkPilotUser(ownerId);
  // State and history remain available without a subscription only to the preview account.
  if (role === 'athlete') await athletePreview(ownerId);
  const pilot = pilotUsers();
  const cmd = commands.parse(body);
  const context = { ownerId, role };
  const admin = role === 'admin' ? await adminAccess(ownerId) : null;
  const manage = !!admin && admin.admin.roles.includes('admin') && ownerAccess(ownerId);
  const human = 'human:' + ownerId;
  if (cmd.action === 'decide') {
    try {
      return await decide(ownerId, role, cmd.requestId, cmd.revision, cmd.approve);
    } catch (error) {
      await audit(human, 'decision_denied', {
        ...context,
        target: cmd.requestId,
        code: error instanceof McpError ? error.code : 'failed',
      });
      throw error;
    }
  }
  if (cmd.action === 'history') {
    requireAccess(cmd.scope === 'admin.activity' || admin?.allowed.includes(cmd.scope));
    return { entries: await activity(ownerId, role, cmd.scope, cmd.filters) };
  }
  if (cmd.action === 'state') {
    const access =
      admin ??
      (await athleteAccess(ownerId).catch((error) => {
        if (error instanceof McpError && error.status === 403) return null;
        throw error;
      }));
    const apps = await McpClient.find(
      manage
        ? {}
        : { isActive: true, $or: [{ kind: 'interactive' }, ...(admin?.machine ? [{ machineOwner: ownerId }] : [])] }
    )
      .select('clientId name kind isActive machineOwner')
      .sort({ name: 1 })
      .lean();
    const grants = await McpGrant.find({ ...context, revokedAt: null })
      .sort({ _id: -1 })
      .lean();
    const usable = [];
    const now = new Date();
    for (const grant of grants) {
      grant.expiresAt = grantExpiry(grant.expiresAt, grant.createdAt);
      grant.expired = grant.expiresAt <= now;
      if (grant.role === 'admin' && String(grant.scoutId) !== String(admin?.scout?._id)) {
        grant.modes = Object.fromEntries(Object.entries(grant.modes).filter(([key]) => !key.startsWith('scout.')));
      }
      const eligible =
        access &&
        String(grant.profileId) === access.profileId &&
        (!('epoch' in access) || grant.epoch === access.epoch) &&
        (grant.kind !== 'machine' || admin?.machine) &&
        apps.some((app) => app.clientId === grant.clientId && app.isActive) &&
        Object.keys(permittedModes(grant.modes, access.allowed)).length;
      grant.isActive = !!(grant.isActive && eligible && !grant.expired);
      if (grant.isActive) usable.push(grant._id);
    }
    const pending = await Action.find({
      ...context,
      grantId: { $in: usable },
      status: 'pending',
      expiresAt: { $gt: new Date() },
      ...(cmd.request ? { _id: cmd.request } : {}),
    })
      .sort({ _id: -1 })
      .limit(100)
      .lean();
    const requests = pending.filter((row) => {
      const grant = grants.find((g) => String(g._id) === String(row.grantId));
      return access && grant && grant.version === row.version && permittedModes(grant.modes, access.allowed)[row.tool];
    });
    return {
      manage,
      ownerId,
      registry: manage
        ? registry
        : Object.fromEntries(Object.entries(registry).filter(([k]) => access?.allowed.includes(k))),
      resource,
      pilot: !!pilot,
      codexConfig:
        resource && apps.some((app) => app.clientId === codexClientId && app.isActive)
          ? codexSetup(resource)
          : undefined,
      adminKeys: manage ? pilotTools(adminKeys) : [],
      allowed: access?.allowed ?? [],
      machine: admin?.machine || false,
      apps,
      grants: grants.map((grant) => ({
        ...grant,
        modes: permittedModes(grant.modes, Object.keys(registry)),
      })),
      alwaysAsk: (access?.allowed ?? []).filter((key) => alwaysAsk.has(key)),
      askOnReplacement: (access?.allowed ?? []).filter((key) => askOnReplacement.has(key)),
      requests,
      applications: manage
        ? await RequestApp.find({ resolved: { $ne: true } })
            .limit(100)
            .lean()
        : [],
      admins: manage
        ? await Admin.find(pilot ? { user: { $in: pilot } } : {})
            .select('user roles')
            .populate('user', 'fullName')
            .limit(250)
            .lean()
        : [],
      limits: manage ? await Delegation.find().lean() : [],
    };
  }
  return transaction(async (session) => {
    const log = (event: string, details: object) => audit(human, event, { ...context, ...details }, session);
    if (cmd.action === 'request') {
      await RequestApp.create([{ ownerId, name: cmd.name, url: cmd.url }], { session });
      await log('application_requested', { target: cmd.name });
      return {};
    }
    if (cmd.action === 'delegate') {
      requireAccess(manage && cmd.allowed.every((k) => pilotTools(adminKeys).includes(k)));
      const target = await Admin.findById(cmd.adminId).session(session);
      requireAccess(target);
      checkPilotUser(String(target.user));
      await Delegation.updateOne(
        { adminId: target._id },
        { $set: { allowed: cmd.allowed, machine: cmd.machine } },
        { upsert: true, session }
      );
      await invalidate({ profileId: target._id, role: 'admin' }, session);
      await log('delegation_changed', {
        target: cmd.adminId,
        fields: cmd.allowed,
        code: cmd.machine ? 'machine_enabled' : 'oauth_only',
      });
      return {};
    }
    if (cmd.action === 'register') {
      requireAccess(manage);
      if (cmd.clientId === codexClientId)
        requireAccess(
          !cmd.machineOwner && cmd.redirectUris.length === 1 && cmd.redirectUris[0] === codexCallback,
          'Register the exact Codex pilot callback.'
        );
      if (cmd.clientId === museClientId)
        requireAccess(
          !cmd.machineOwner && cmd.redirectUris.length === 1 && cmd.redirectUris[0] === museCallback,
          'Register Muse as an interactive application with its exact callback.'
        );
      if (cmd.machineOwner) {
        requireAccess((await adminAccess(cmd.machineOwner, session)).machine && !cmd.redirectUris.length);
      } else requireAccess(cmd.redirectUris.length > 0, 'An exact callback URL is required.');
      await McpClient.create(
        [
          {
            name: cmd.name,
            clientId: cmd.clientId,
            redirectUris: cmd.redirectUris,
            machineOwner: cmd.machineOwner,
            confidential: !!cmd.machineOwner,
            kind: cmd.machineOwner ? 'machine' : 'interactive',
          },
        ],
        { session }
      );
      if (cmd.requestId) await RequestApp.updateOne({ _id: cmd.requestId }, { $set: { resolved: true } }, { session });
      await log('application_approved', { clientId: cmd.clientId });
      return {};
    }
    if (cmd.action === 'disable') {
      requireAccess(manage);
      await McpClient.updateOne({ clientId: cmd.clientId }, { $set: { isActive: false } }, { session });
      await invalidate({ clientId: cmd.clientId }, session);
      await log('application_disabled', { clientId: cmd.clientId });
      return {};
    }
    const grant =
      cmd.action === 'connect'
        ? new McpGrant({ ...context, clientId: cmd.clientId, name: cmd.name, expiresAt: nextGrantExpiry() })
        : await McpGrant.findOne({ ...context, _id: cmd.grantId, revokedAt: null }).session(session);
    requireAccess(grant);
    const app = await McpClient.findOne({ clientId: grant.clientId }).session(session);
    requireAccess(app);
    const change = cmd.action === 'manage' ? cmd.change : cmd.action;
    if (change === 'pause' || change === 'revoke') {
      grant.isActive = false;
      if (change === 'revoke') grant.revokedAt = new Date();
    } else {
      const expired = grantExpiry(grant.expiresAt, grant.createdAt) <= new Date();
      if (change === 'reauthorize') requireAccess(expired, 'This connection has not expired.');
      else requireAccess(!expired, 'Reauthorize this connection before making changes.');
      const current = admin ? await adminAccess(ownerId, session) : await athleteAccess(ownerId, session);
      requireAccess(
        cmd.action === 'connect' || String(grant.profileId) === current.profileId,
        'Connect a new agent for this profile.'
      );
      requireAccess(
        app.isActive &&
          (app.kind !== 'machine' || ('machine' in current && current.machine && String(app.machineOwner) === ownerId))
      );
      if (cmd.action === 'connect' || cmd.action === 'configure') {
        const modes = permittedModes(cmd.modes, current.allowed);
        requireAccess(
          Object.keys(modes).length && Object.keys(modes).length === Object.keys(cmd.modes).length,
          'Choose permitted actions.'
        );
        grant.modes = modes;
        grant.scoutId =
          'scout' in current && Object.keys(modes).some((k) => k.startsWith('scout.')) ? current.scout?._id : undefined;
      }
      if (cmd.action === 'connect' || change === 'reactivate' || change === 'reauthorize') {
        if (grant.scoutId)
          requireAccess(
            'scout' in current && String(grant.scoutId) === String(current.scout?._id),
            'Review the current scouting permissions first.'
          );
        grant.kind = app.kind;
        grant.profileId = current.profileId;
        grant.epoch = 'epoch' in current ? current.epoch : undefined;
        grant.isActive = true;
        if (change === 'reauthorize') grant.expiresAt = nextGrantExpiry();
        requireAccess(Object.keys(permittedModes(grant.modes, current.allowed)).length);
      }
      if (change === 'rotate') requireAccess(app.kind === 'machine');
    }
    const secret =
      app.kind === 'machine' && ['connect', 'rotate', 'reactivate', 'reauthorize'].includes(change)
        ? opaque()
        : undefined;
    if (secret) app.secretHash = digest(secret);
    app.useCount++;
    await app.save({ session });
    await grant.save({ session });
    if (cmd.action !== 'connect') await invalidate({ _id: grant._id }, session);
    await log('connection_' + change, {
      clientId: app.clientId,
      grantId: grant._id,
      profileId: grant.profileId,
      agent: grant.name,
      fields: Object.entries(grant.modes).map(([k, m]) => k + ':' + m),
    });
    return {
      grantId: String(grant._id),
      clientId: app.clientId,
      secret,
      ...(change === 'reauthorize' && app.kind === 'interactive' ? { status: 'reauthorized' } : {}),
    };
  });
}

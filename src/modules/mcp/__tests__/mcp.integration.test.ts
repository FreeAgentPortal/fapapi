import { createHash, randomBytes } from 'crypto';
import sharp from 'sharp';
import { CloudinaryHandler } from '../../upload/handlers/CloudinaryHandler';
import * as photoReader from '../util/postPhoto';
import { mapPostCreated } from '../../feed/util/mapPostCreated';
import express from 'express';
import { Server } from 'http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { agentRoutes } from '../route';
import { readConfig } from '../util/mcpConfig';
import { AuthenticationHandler } from '../../auth/handlers/AuthenticationHandler';
import { portal } from '../handlers/portal';
import { compareChanges } from '../service/writes';
import { summarize } from '../service/revenue';
import User from '../../auth/model/User';
import Admin from '../../profiles/admin/model/AdminModel';
import Feature from '../../auth/model/FeatureSchema';
import Plan from '../../auth/model/PlanSchema';
import Billing from '../../auth/model/BillingAccount';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import Team from '../../profiles/team/model/TeamModel';
import { McpOAuthHandler } from '../handlers/McpOAuth.handler';
import { museCallback, museClientId } from '../util/oauthContracts';
import { McpTokenHandler } from '../handlers/McpToken.handler';
import { digest } from '../util/mcpCredentials';
import bcrypt from 'bcryptjs';
import { Action, McpGrant } from '../model/McpGrant';
import { McpCredential } from '../model/McpCredential';
import { propose } from '../handlers/actions';
import { loadActor } from '../handlers/McpAccess.handler';
import { registry } from '../service/permissions';
import { writes } from '../service/writes';
import { reads } from '../service/read';
import { PostModel } from '../../feed/model/Post.model';
import { ScoutModel } from '../../profiles/scout/model/ScoutProfile';
import ScoutReport from '../../scout/models/ScoutReport';
import Ticket from '../../support/models/Support';
import { ConversationModel } from '../../messaging/models/Conversation';
import { ScoutReportWorkflowService } from '../../scout/services/ScoutReportWorkflow.service';
import Receipt from '../../payment/models/Receipt';
import jwt from 'jsonwebtoken';

jest.setTimeout(90000);
const oid = () => new Types.ObjectId();
const owner = oid(),
  admin = oid(),
  athlete = oid(),
  feature = oid(),
  plan = oid(),
  billing = oid(),
  team = oid();
const env = process.env;
let mongo: MongoMemoryReplSet;
let listener: Server;
let address: string;
const config = {
  resource: 'https://api.example.test/api/v1/mcp',
  origin: 'https://api.example.test',
  hosts: ['api.example.test'],
  origins: ['https://api.example.test'],
};
const oauth = new McpOAuthHandler(config);
const tokens = new McpTokenHandler(config);
const callback = 'https://app.example.test/connect';
const password = 'sample-test-password';
const email = 'test@example.test';
const manage = (body: object): Promise<any> => portal(String(owner), 'admin', body);
const player = (body: object): Promise<any> => portal(String(owner), 'athlete', body);
const exchange = async (data: Record<string, string>) => {
  const result = await oauth.exchange(
    { ...data, resource: config.resource },
    { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '100' }
  );
  return result.body as any;
};
async function connect(token: string) {
  const client = new Client({ name: 'fap-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(address + '/api/v1/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    })
  );
  return client;
}
beforeAll(async () => {
  process.env = {
    ...env,
    JWT_SECRET: 'test-only-secret',
    FAP_BROWSER_GUARD: 'true',
    FAP_MCP_OWNERS: String(owner),
    FAP_MCP_ATHLETE_PREVIEW_USER: String(owner),
    FAP_MCP_FEATURE_ID: String(feature),
    FAP_MCP_ADMIN_ORIGIN: 'https://admin.example.test',
    FAP_MCP_PLAYER_ORIGIN: 'https://athlete.example.test',
  };
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri(), { dbName: 'mcp_test' });
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await User.collection.insertOne({
    _id: owner,
    accessKey: 'test-' + String(owner).slice(-6),
    profileRefs: { admin, athlete },
    email,
    password: await bcrypt.hash(password, 4),
    isActive: true,
    isEmailVerified: true,
  } as any);
  await Admin.collection.insertOne({
    _id: admin,
    user: owner,
    roles: ['admin'],
    permissions: ['teams.update', 'imposter.teams', 'teams.read', 'finances.subscriptions'],
  } as any);
  await AthleteModel.collection.insertOne({
    _id: athlete,
    userId: owner,
    fullName: 'Player One',
    isActive: true,
  } as any);
  await Team.collection.insertOne({
    _id: team,
    name: 'Club',
    location: 'Here',
    isActive: true,
    coachName: 'Original',
  } as any);
  await Feature.collection.insertOne({ _id: feature, name: 'AI Agent Access', isActive: true } as any);
  await Plan.collection.insertOne({
    _id: plan,
    features: [feature],
    isActive: true,
    entitlements: { teamInterestsPerMonth: 4 },
  } as any);
  await Billing.collection.insertOne({
    _id: billing,
    profileId: athlete,
    profileType: 'athlete',
    features: [],
    plan,
    status: 'active',
    nextBillingDate: new Date(Date.now() + 86400000),
  } as any);
  const app = express();
  app.use(agentRoutes(config));
  listener = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const host = '127.0.0.1:' + (listener.address() as import('net').AddressInfo).port;
  config.hosts.push(host);
  address = 'http://' + host;
});
afterAll(async () => {
  listener?.closeAllConnections();
  listener?.close();
  await mongoose.disconnect();
  await mongo?.stop();
  process.env = env;
});

test('each selectable grant has exactly one handler', () => {
  expect(Object.keys({ ...reads, ...writes }).sort()).toEqual(Object.keys(registry).sort());
  expect(Object.keys(writes).filter((k) => k in reads)).toEqual([]);
});
test('pilot config rejects incomplete restrictions and production defaults', () => {
  const cfg = {
    ...process.env,
    FAP_MCP_ENABLED: 'true',
    FAP_MCP_PILOT: 'true',
    FAP_MCP_PILOT_USERS: String(owner),
    FAP_MCP_URL: config.resource,
    FAP_MCP_HOSTS: 'api.example.test',
    FAP_MCP_ORIGINS: 'https://admin.example.test,https://athlete.example.test',
    FAP_MCP_PILOT_DB: 'fap_pilot',
    MONGO_DBNAME: 'fap_pilot',
    STRIPE_SECRET_KEY: '',
  };
  expect(readConfig(cfg)?.origin).toBe(config.origin);
  for (const invalid of [
    { MONGO_DBNAME: 'fap' },
    { FAP_MCP_PILOT: 'false' },
    { FAP_MCP_PILOT_USERS: '' },
    { FAP_MCP_PILOT_TOOLS: '*' },
    { FAP_MCP_PILOT_TOOLS: '' },
    { STRIPE_SECRET_KEY: 'sk_live_placeholder' },
    { FAP_MCP_URL: 'https://api.thefreeagentportal.com/api/v1/mcp', FAP_MCP_HOSTS: 'api.thefreeagentportal.com' },
  ])
    expect(() => readConfig({ ...cfg, ...invalid })).toThrow();
});
test('pilot restricts fresh connections and already issued grants to the named testers and tools', async () => {
  const saved = process.env;
  try {
    const clientId = 'pilot-limit';
    await manage({ action: 'register', clientId, name: 'Pilot test', redirectUris: [callback] });
    const body = {
      action: 'connect',
      clientId,
      name: 'Pilot bot',
      modes: { 'athlete.quota': 'allow', 'athlete.publish': 'allow' },
    };
    const g = await player(body);
    process.env = { ...saved, FAP_MCP_PILOT: 'true', FAP_MCP_PILOT_USERS: String(owner) };
    expect((await player({ action: 'state' })).allowed).toEqual(['athlete.quota']);
    expect((await loadActor(g.grantId, clientId)).modes).toEqual({ 'athlete.quota': 'allow' });
    await expect(player(body)).rejects.toThrow();
    process.env.FAP_MCP_PILOT_USERS = String(oid());
    await expect(player({ action: 'state' })).rejects.toThrow('outside');
    await expect(loadActor(g.grantId, clientId)).rejects.toThrow('outside');
    await expect(manage({ action: 'state' })).rejects.toThrow('outside');
    process.env = saved;
    await player({ action: 'manage', change: 'revoke', grantId: g.grantId });
  } finally {
    process.env = saved;
  }
});
test('athlete preview only appears for the selected owner with both linked profiles', async () => {
  const saved = process.env;
  const me = async (userId: Types.ObjectId) =>
    (await new AuthenticationHandler().getMe({ user: { _id: userId } } as any)).payload;
  const other = oid();
  try {
    process.env = { ...saved, FAP_MCP_ENABLED: 'true' };
    delete process.env.FAP_MCP_ATHLETE_PREVIEW_USER;
    expect(await me(owner)).toMatchObject({ athleteAgentPreview: true });
    await User.collection.insertOne({
      _id: other,
      email: 'preview-user@example.test',
      isActive: true,
      isEmailVerified: true,
      profileRefs: { athlete: oid() },
    } as any);
    expect(await me(other)).not.toHaveProperty('athleteAgentPreview');
    await expect(portal(String(other), 'athlete', { action: 'state' })).rejects.toThrow();
    await User.updateOne({ _id: other }, { $set: { 'profileRefs.admin': oid() } });
    expect(await me(other)).not.toHaveProperty('athleteAgentPreview');
    await expect(
      portal(String(other), 'athlete', { action: 'request', name: 'Test', url: callback })
    ).rejects.toThrow();
    process.env.FAP_MCP_OWNERS = [owner, other].join(',');
    expect(await me(owner)).not.toHaveProperty('athleteAgentPreview');
    process.env.FAP_MCP_ATHLETE_PREVIEW_USER = String(owner);
    expect(await me(owner)).toMatchObject({ athleteAgentPreview: true });
    for (const key of ['athlete', 'admin']) {
      await User.updateOne({ _id: owner }, { $unset: { ['profileRefs.' + key]: 1 } });
      expect(await me(owner)).not.toHaveProperty('athleteAgentPreview');
      await expect(player({ action: 'state' })).rejects.toThrow();
      await User.updateOne({ _id: owner }, { $set: { profileRefs: { admin, athlete } } });
    }
    process.env.FAP_MCP_ENABLED = 'false';
    expect(await me(owner)).not.toHaveProperty('athleteAgentPreview');
  } finally {
    await User.updateOne({ _id: owner }, { $set: { profileRefs: { admin, athlete } } });
    process.env = saved;
  }
});
test('affected fields and retries', () => {
  expect(compareChanges({ coachName: 'New', logo: 'new' }, { coachName: 'New' }, { coachName: 'Old' }).fields).toEqual(
    []
  );
  expect(compareChanges({ coachName: 'Other' }, { coachName: 'New' }, { coachName: 'Old' }).conflict).toBe(true);
  const row = { billingAccountId: 'one', renewalDue: new Date(), amount: 30, status: 'failed' };
  expect(summarize([row, row], [{ ...row, status: 'success' }], [])).toMatchObject({
    failedAttempts: 2,
    subscriptionsAffected: 1,
    recoveredRenewals: 1,
    confirmedOutstandingUSD: 0,
  });
});
test('OAuth, refresh, discovery, isolated quota, silent lapse and manual reactivation', async () => {
  await manage({ action: 'register', clientId: 'sample', name: 'Sample', redirectUris: [callback] });
  const g = await player({
    action: 'connect',
    clientId: 'sample',
    name: 'My bot',
    modes: { 'athlete.quota': 'allow' },
  });
  const verifier = 'X'.repeat(64);
  const intent = await oauth.beginConsent({
    client_id: 'sample',
    response_type: 'code',
    redirect_uri: callback,
    resource: config.resource,
    state: 'abc123',
    scope: 'agent',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const redirect = await oauth.finishConsent(
    { intent: intent.intent, csrf: intent.csrf, email, password, connection: g.grantId, decision: 'approve' },
    intent.csrf,
    config.origin
  );
  const first = await exchange({
    grant_type: 'authorization_code',
    client_id: 'sample',
    redirect_uri: callback,
    code_verifier: verifier,
    code: new URL(redirect).searchParams.get('code')!,
  });
  const renewed = await exchange({
    grant_type: 'refresh_token',
    refresh_token: first.refresh_token,
    client_id: 'sample',
  });
  const client = await connect(renewed.access_token);
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['athlete.quota']);
    const quota = await client.callTool({ name: 'athlete.quota', arguments: {} });
    expect(quota.structuredContent).toMatchObject({ result: { remaining: 4 } });
    try {
      await User.updateOne({ _id: owner }, { $unset: { 'profileRefs.admin': 1 } });
      await expect(tokens.verifyAccessToken(renewed.access_token)).rejects.toThrow();
      await User.updateOne({ _id: owner }, { $set: { 'profileRefs.admin': oid() } });
      await expect(tokens.verifyAccessToken(renewed.access_token)).rejects.toThrow();
    } finally {
      await User.updateOne({ _id: owner }, { $set: { 'profileRefs.admin': admin } });
    }
    await Billing.updateOne({ _id: billing }, { $set: { pendingCancellation: true } });
    await tokens.verifyAccessToken(renewed.access_token);
    await Plan.updateOne({ _id: plan }, { $set: { features: [] } });
    await Plan.updateOne({ _id: plan }, { $set: { features: [feature] } });
    await expect(tokens.verifyAccessToken(renewed.access_token)).rejects.toThrow();
    expect((await player({ action: 'state' })).grants[0].isActive).toBe(false);
    await player({ action: 'manage', change: 'reactivate', grantId: g.grantId });
    await expect(tokens.verifyAccessToken(renewed.access_token)).rejects.toThrow();
    expect((await player({ action: 'state' })).grants[0].isActive).toBe(true);
  } finally {
    await client.close();
  }
});
test('admin edits fill blanks and require chat confirmation for each replacement revision', async () => {
  await manage({ action: 'delegate', adminId: String(admin), allowed: ['admin.teamEdit'], machine: true });
  await manage({
    action: 'register',
    clientId: 'machine',
    name: 'Private',
    redirectUris: [],
    machineOwner: String(owner),
  });
  const g = await manage({
    action: 'connect',
    clientId: 'machine',
    name: 'Research',
    modes: { 'admin.teamEdit': 'allow' },
  });
  const token = await exchange({
    grant_type: 'client_credentials',
    client_id: 'machine',
    client_secret: g.secret,
    scope: 'agent',
  });
  const client = await connect(token.access_token);
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['admin.teamEdit']);
    const input = {
      operationId: 'changeCoach1',
      targetId: String(team),
      changes: { coachName: 'New' },
      source: 'https://example.test/coach',
    };
    const edit = (args: Record<string, unknown>) => client.callTool({ name: 'admin.teamEdit', arguments: args });
    const blank = await edit({ ...input, operationId: 'fillBlank1', changes: { bio: 'A local club' } });
    expect(blank.structuredContent).toMatchObject({ result: { status: 'applied' } });
    const result = await edit(input);
    expect(result.structuredContent).toMatchObject({ result: { status: 'confirmation_required' } });
    const preview = (result.structuredContent as any).result;
    expect(preview.reviewUrl).toBeUndefined();
    expect((await manage({ action: 'state' })).requests).toHaveLength(0);
    expect((await Team.findById(team))?.coachName).toBe('Original');
    const confirmed = { ...input, confirmedRevision: preview.confirmedRevision };
    expect((await edit({ ...confirmed, changes: { coachName: 'Different' } })).isError).toBe(true);
    expect((await edit({ ...confirmed, operationId: 'wrongOp01' })).isError).toBe(true);
    await Team.updateOne({ _id: team }, { $set: { location: 'Updated' } });
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await edit(confirmed)).structuredContent).toMatchObject({ result: { status: 'applied' } });
    expect(await Team.findById(team).lean()).toMatchObject({ coachName: 'New', location: 'Updated' });
    const a = await loadActor(g.grantId, g.clientId);
    await expect(
      propose(a, 'admin.teamEdit', { ...input, changes: { coachName: 'Changed' } }, digest(token.access_token))
    ).rejects.toThrow('already used');
    const next = { ...input, operationId: 'changeCoach2', changes: { coachName: 'Revised' } };
    const second = (await edit(next)).structuredContent as any;
    const stale = { ...next, confirmedRevision: second.result.confirmedRevision };
    await Team.updateOne({ _id: team }, { $set: { coachName: 'Concurrent' } });
    const fresh = (await edit(stale)).structuredContent as any;
    expect(fresh.result).toMatchObject({ status: 'confirmation_required', conflict: true });
    expect(fresh.result.confirmedRevision).not.toBe(stale.confirmedRevision);
    expect((await edit(stale)).isError).toBe(true);
    expect((await Team.findById(team))?.coachName).toBe('Concurrent');
    await Team.updateOne({ _id: team }, { $set: { coachName: 'Revised' } });
    expect(
      (await edit({ ...next, confirmedRevision: fresh.result.confirmedRevision })).structuredContent
    ).toMatchObject({ result: { status: 'satisfied' } });
    await manage({ action: 'manage', change: 'revoke', grantId: g.grantId });
    expect(await McpGrant.exists({ _id: g.grantId, isActive: true })).toBeNull();
    expect(await McpCredential.exists({ grantId: g.grantId, revokedAt: null })).toBeNull();
    const replacement = await manage({
      action: 'connect',
      clientId: 'machine',
      name: 'New research',
      modes: { 'admin.teamEdit': 'allow' },
    });
    expect(replacement.secret).not.toEqual(g.secret);
    await expect(
      exchange({ grant_type: 'client_credentials', client_id: 'machine', client_secret: g.secret, scope: 'agent' })
    ).rejects.toThrow();
  } finally {
    await client.close();
  }
});

test('personal session, exact origin and adaptive browser checks on the approval center', async () => {
  const call = (personalLogin: boolean, ua: string, origin = config.origin, iat = Math.floor(Date.now() / 1000)) =>
    fetch(address + '/api/v1/mcp/portal', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mcp-portal': 'admin',
        'user-agent': ua,
        origin,
        authorization: 'Bearer ' + jwt.sign({ userId: String(owner), personalLogin, iat }, process.env.JWT_SECRET!),
      },
      body: JSON.stringify({ action: 'state' }),
    });
  expect((await call(false, 'Browser')).status).toBe(403);
  expect((await call(true, 'Browser', 'https://invalid.example.test')).status).toBe(403);
  expect((await call(true, 'GrokBot')).status).toBe(403);
  expect((await call(true, 'HeadlessChrome', config.origin, 1)).status).toBe(401);
  expect((await call(true, 'HeadlessChrome')).status).toBe(200);
});

test('athlete writes are bound to the profile, enforce quota and cannot survive a lapse', async () => {
  await manage({ action: 'register', clientId: 'writer', name: 'Athlete app', redirectUris: [callback] });
  const g = await player({
    action: 'connect',
    clientId: 'writer',
    name: 'Player bot',
    modes: {
      'athlete.profile.read': 'allow',
      'athlete.profile.update': 'ask',
      'athlete.interest': 'allow',
      'athlete.publish': 'review',
      'athlete.quota': 'allow',
      'athlete.inbox': 'allow',
      'athlete.reply': 'allow',
      'athlete.teams': 'allow',
      'athlete.resume.read': 'allow',
      'athlete.resume.update': 'allow',
    },
  });
  const verifier = 'Y'.repeat(64);
  const intent = await oauth.beginConsent({
    client_id: 'writer',
    response_type: 'code',
    redirect_uri: callback,
    resource: config.resource,
    state: 'abc123',
    scope: 'agent',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const redirect = await oauth.finishConsent(
    { intent: intent.intent, csrf: intent.csrf, email, password, connection: g.grantId, decision: 'approve' },
    intent.csrf,
    config.origin
  );
  const token = await exchange({
    grant_type: 'authorization_code',
    client_id: 'writer',
    redirect_uri: callback,
    code_verifier: verifier,
    code: new URL(redirect).searchParams.get('code')!,
  });
  const client = await connect(token.access_token);
  try {
    const call = (name: string, args: object) => client.callTool({ name, arguments: { ...args } });
    const data = { operationId: 'myProfile1', changes: { bio: 'A new biography' } };
    const tools = (await client.listTools()).tools;
    const profile = tools.find((t) => t.name === 'athlete.profile.update');
    expect(profile?.description).toContain('Ask first');
    expect(profile?.inputSchema.required).toContain('agentConfirmed');
    expect(tools.find((t) => t.name === 'athlete.resume.update')?.inputSchema.required).not.toContain('agentConfirmed');
    expect(tools.some((t) => t.name.startsWith('admin.'))).toBe(false);
    await expect(
      call('admin.publish', { operationId: 'blocked01', body: 'Blocked', agentConfirmed: true })
    ).rejects.toThrow('Tool admin.publish not found');
    expect((await call('athlete.profile.update', data)).isError).toBe(true);
    expect((await AthleteModel.findById(athlete).lean())?.bio).not.toEqual(data.changes.bio);
    expect(writes['athlete.profile.update'].safeParse({ ...data, targetId: String(team) }).success).toBe(false);
    expect((await call('athlete.profile.update', { ...data, agentConfirmed: true })).structuredContent).toMatchObject({
      result: { status: 'applied' },
    });
    const events = await player({ action: 'history', scope: 'admin.activity', filters: { page: 1 } });
    const applied = events.entries.find((e: any) => e.operationId === data.operationId && e.event === 'applied');
    expect(applied.agentConfirmed).toBe(true);
    expect(applied.reviewer).toBeUndefined();
    expect((await AthleteModel.findById(athlete).lean())?.bio).toEqual(data.changes.bio);
    expect((await call('athlete.profile.read', {})).structuredContent).toMatchObject({
      result: { bio: data.changes.bio },
    });
    const award = { operationId: 'award001', section: 'award', changes: { title: 'First team', year: 2025 } };
    expect((await call('athlete.resume.update', award)).structuredContent).toMatchObject({
      result: { status: 'applied' },
    });
    expect((await call('athlete.resume.read', {})).structuredContent).toMatchObject({
      result: { awards: [{ title: 'First team' }] },
    });
    const thread = await ConversationModel.create({ participants: { team, athlete } });
    const another = await ConversationModel.create({ participants: { team, athlete: oid() } });
    const reply = {
      agentConfirmed: true,
      operationId: 'teamReply',
      conversationId: String(thread._id),
      body: 'Thanks for getting in touch',
    };
    expect((await call('athlete.reply', { ...reply, agentConfirmed: false })).isError).toBe(true);
    expect((await call('athlete.inbox', { conversationId: String(another._id) })).isError).toBe(true);
    expect((await call('athlete.reply', { ...reply, conversationId: String(another._id) })).isError).toBe(true);
    await AthleteModel.collection.updateOne({ _id: athlete }, {
      $set: { agent: { profile: oid(), status: 'active' } },
    } as any);
    expect((await call('athlete.reply', reply)).isError).toBe(true);
    await AthleteModel.collection.updateOne({ _id: athlete }, { $unset: { agent: 1 } });
    expect((await call('athlete.reply', reply)).structuredContent).toMatchObject({ result: { status: 'applied' } });
    expect((await call('athlete.inbox', { conversationId: String(thread._id) })).structuredContent).toMatchObject({
      result: [{ content: reply.body }],
    });
    await Team.updateOne(
      { _id: team },
      { $set: { isActivelyRecruiting: true, openToTryouts: true, linkedUsers: [{ user: oid() }] } }
    );
    const outreach = { operationId: 'myInterest', teamId: String(team) };
    expect((await call('athlete.teams', { recruiting: true })).structuredContent).toMatchObject({
      result: [{ name: 'Club' }],
    });
    expect((await call('athlete.interest', outreach)).isError).toBe(true);
    for (let i = 0; i < 2; i++)
      expect((await call('athlete.interest', { ...outreach, agentConfirmed: true })).structuredContent).toMatchObject({
        result: { status: 'applied' },
      });
    expect((await call('athlete.quota', {})).structuredContent).toMatchObject({ result: { remaining: 3 } });
    const publish = { operationId: 'publicPost', body: 'Approved in chat' };
    expect((await call('athlete.publish', publish)).isError).toBe(true);
    expect((await call('athlete.publish', { ...publish, agentConfirmed: true })).structuredContent).toMatchObject({
      result: { status: 'applied' },
    });
    const publishTool = tools.find((t) => t.name === 'athlete.publish');
    expect(publishTool?._meta).toMatchObject({ 'openai/fileParams': ['photos'] });
    expect(publishTool?.inputSchema.properties?.photos).toMatchObject({
      type: 'array',
      items: {
        required: ['download_url', 'file_id'],
        properties: { file_name: { type: 'string' }, mime_type: { type: 'string' } },
      },
    });
    expect(publishTool?.inputSchema.required).toContain('agentConfirmed');
    expect(publishTool?.inputSchema.required).not.toContain('body');
    const video = { kind: 'video', url: 'https://youtu.be/abcdefghijk?t=90' };
    const photo = await sharp(randomBytes(256 * 256 * 3), { raw: { width: 256, height: 256, channels: 3 } })
      .png().withMetadata().toBuffer();
    const inline = { kind: 'image', base64: photo.toString('base64') };
    const mixed = { operationId: 'mixedPost1', media: [inline, video] };
    let uploadCount = 0;
    const upload = jest.spyOn(CloudinaryHandler.prototype, 'uploadFile').mockImplementation(async () => ({
      public_id: 'photo' + ++uploadCount,
      secure_url: 'https://cdn.example.test/photo' + uploadCount + '.png',
      original_filename: 'photo', resource_type: 'image', format: 'png',
    }));
    const remove = jest.spyOn(CloudinaryHandler.prototype, 'deleteFile').mockResolvedValue(undefined);
    try {
      expect((await call('athlete.publish', mixed)).isError).toBe(true);
      for (const invalid of [
        {}, { media: [] }, { media: Array(11).fill(video) },
        { media: [{ kind: 'video', url: 'https://youtube.com.example.test/watch?v=abcdefghijk' }] },
        { media: [{ kind: 'image', url: 'https://127.0.0.1/test.png' }] },
        { media: [{ kind: 'image', url: 'not-a-url' }] },
        { media: [{ kind: 'image', url: 'https://user:pass@cdn.example.test/a.jpg' }] },
        { media: [{ kind: 'image', base64: 'dGVzdA==' }] },
      ]) {
        expect((await call('athlete.publish', { operationId: 'invalid01', agentConfirmed: true, ...invalid })).isError).toBe(true);
      }
      expect(upload).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) {
        expect((await call('athlete.publish', { ...mixed, agentConfirmed: true })).structuredContent).toMatchObject({
          result: { status: 'applied' },
        });
      }
      expect(upload).toHaveBeenCalledTimes(1);
      expect(upload.mock.calls[0][2]).toBe('users/test-' + String(owner).slice(-6) + '/uploads');
      expect((await sharp(upload.mock.calls[0][0]).metadata()).exif).toBeUndefined();
      const saved = await PostModel.findOne({ 'media.url': 'https://cdn.example.test/photo1.png' });
      expect(saved?.body).toBeUndefined();
      expect(String(saved?.profile.id)).toBe(String(athlete));
      expect(saved?.media).toMatchObject([
        { kind: 'image', width: 256, height: 256, processing: 'ready' },
        { kind: 'video', url: 'https://www.youtube.com/embed/abcdefghijk', thumbUrl: 'https://img.youtube.com/vi/abcdefghijk/hqdefault.jpg' },
      ]);
      expect(mapPostCreated(saved!)?.thumbUrl).toBe('https://cdn.example.test/photo1.png');
      expect((await call('athlete.publish', { ...mixed, media: [video], agentConfirmed: true })).isError).toBe(true);
      const failure = { operationId: 'brokenPost', agentConfirmed: true, body: 'Do not post', media: [inline, { kind: 'image', base64: 'dGVzdA==' }] };
      expect((await call('athlete.publish', failure)).isError).toBe(true);
      expect(remove).toHaveBeenCalledWith('photo2');
      expect(await PostModel.exists({ body: failure.body })).toBeNull();
      const read = jest.spyOn(photoReader, 'postPhoto').mockResolvedValue({ data: photo, format: 'png', width: 256, height: 256 });
      try {
        const files = {
          operationId: 'hostedPost', agentConfirmed: true, body: 'Two photos',
          media: [{ kind: 'image', url: 'https://images.example.test/photo.jpg' }],
          photos: [{ file_id: 'file_1', download_url: 'https://files.example.test/download?token=private' }],
        };
        expect((await call('athlete.publish', files)).structuredContent).toMatchObject({ result: { status: 'applied' } });
        files.photos[0].download_url = 'https://files.example.test/download?token=refreshed';
        expect((await call('athlete.publish', files)).structuredContent).toMatchObject({ result: { status: 'applied' } });
        expect(read).toHaveBeenCalledTimes(2);
        const posts = await PostModel.find({ body: files.body }).lean();
        expect(posts).toHaveLength(1);
        expect(posts[0].media).toHaveLength(2);
        expect(JSON.stringify(posts)).not.toContain('token=');
        expect(await Action.findOne({ grantId: g.grantId, operationId: files.operationId }).lean()).not.toHaveProperty('input');
      } finally {
        read.mockRestore();
      }
    } finally {
      upload.mockRestore();
      remove.mockRestore();
    }
    expect((await player({ action: 'state' })).requests).toHaveLength(0);
    // A legacy portal proposal must never be executed by an agent or survive a feature lapse.
    await Action.create({
      grantId: g.grantId,
      ownerId: owner,
      role: 'athlete',
      agent: 'Player bot',
      version: (await loadActor(g.grantId, 'writer')).version,
      operationId: 'reviewMe1',
      tool: 'athlete.publish',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60000),
      input: { operationId: 'reviewMe1', body: 'Private until approved' },
    });

    const [pending] = (await player({ action: 'state' })).requests;
    const decision = { action: 'decide', requestId: String(pending._id), revision: pending.__v, approve: true };
    await expect(manage(decision)).rejects.toThrow();
    await Billing.updateOne({ _id: billing }, { $set: { status: 'inactive' } });
    await Billing.updateOne({ _id: billing }, { $set: { status: 'active' } });
    await expect(player(decision)).rejects.toThrow();
    await player({ action: 'manage', change: 'reactivate', grantId: g.grantId });
    expect((await player(decision)).status).toEqual('expired');
    expect(await PostModel.countDocuments({ body: 'Private until approved' })).toBe(0);
  } finally {
    await client.close();
  }
});

test('separate admin scopes, platform identity, scouting roles and revocation', async () => {
  const scout = oid(),
    other = oid(),
    ticket = oid();
  await Admin.updateOne({ _id: admin }, { $addToSet: { permissions: { $each: ['content.publish', 'support.read'] } } });
  await Ticket.collection.insertOne({
    _id: ticket,
    subject: 'Private thread',
    requesterDetails: { email: 'requester@example.test' },
    status: 'open',
  } as any);
  await AthleteModel.collection.insertOne({
    _id: other,
    userId: oid(),
    isActive: true,
    fullName: 'Another player',
  } as any);
  await ScoutModel.collection.insertOne({
    _id: scout,
    user: owner,
    isActive: true,
    permissions: ['scout.reports.create', 'scout.reports.update'],
  } as any);
  const allowed = ['admin.publish', 'admin.tickets', 'scout.draft', 'scout.submit'];
  await manage({ action: 'delegate', adminId: String(admin), allowed, machine: true });
  await manage({
    action: 'register',
    clientId: 'editor',
    name: 'Publisher',
    redirectUris: [],
    machineOwner: String(owner),
  });
  const connectBody = { action: 'connect', clientId: 'editor', name: 'Assistant' };
  await expect(manage({ ...connectBody, modes: { 'admin.requester': 'allow' } })).rejects.toThrow();
  await expect(manage({ action: 'history', scope: 'admin.profileHistory', filters: {} })).rejects.toThrow();
  await manage({ ...connectBody, modes: Object.fromEntries(allowed.map((k) => [k, 'allow'])) });
  const { secret } = await manage({
    action: 'manage',
    change: 'rotate',
    grantId: String((await manage({ action: 'state' })).grants.find((g: any) => g.clientId === 'editor')._id),
  });
  const response = await fetch(address + '/api/v1/mcp/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'editor',
      client_secret: secret,
      resource: config.resource,
      scope: 'agent',
    }),
  });
  expect(response.status).toEqual(200);
  const token = (await response.json()) as any;
  const client = await connect(token.access_token);
  try {
    const list = async () => (await client.listTools()).tools.map((t) => t.name).sort();
    expect(await list()).toEqual([...allowed].sort());
    const tickets = await client.callTool({ name: 'admin.tickets', arguments: {} });
    expect(tickets.structuredContent).toMatchObject({ result: [{ status: 'open' }] });
    expect(JSON.stringify(tickets)).not.toMatch(/Private thread|requester@/);
    expect(
      (await client.callTool({ name: 'admin.publish', arguments: { operationId: 'myPost001', body: 'News' } })).isError
    ).toBe(true);
    const post = await client.callTool({
      name: 'admin.publish',
      arguments: { operationId: 'myPost001', body: 'News', agentConfirmed: true },
    });
    expect(post.structuredContent).toMatchObject({ result: { status: 'applied' } });
    expect(await PostModel.findOne({ body: 'News' }).lean()).toMatchObject({
      userId: String(owner),
      profile: { type: 'admin' },
    });
    const highlight = { operationId: 'adminVideo', body: 'Highlights', media: [{ kind: 'video', url: 'https://www.youtube.com/shorts/abc1234-_YZ' }] };
    expect((await client.callTool({ name: 'admin.publish', arguments: highlight })).isError).toBe(true);
    expect((await client.callTool({ name: 'admin.publish', arguments: { ...highlight, agentConfirmed: true } })).structuredContent)
      .toMatchObject({ result: { status: 'applied' } });
    expect(await PostModel.findOne({ body: highlight.body }).lean()).toMatchObject({
      userId: String(owner), profile: { type: 'admin' }, media: [{ kind: 'video', url: 'https://www.youtube.com/embed/abc1234-_YZ' }],
    });
    const draft = {
      operationId: 'newReport',
      athleteId: String(other),
      sport: 'Football',
      league: 'Test',
      reportType: 'game',
      observations: 'Good game',
      ratingBreakdown: { Running: { score: 3 }, Passing: { score: 4 }, Timing: { score: 5 } },
    };
    expect(
      (await client.callTool({ name: 'scout.draft', arguments: { ...draft, athleteId: String(athlete) } })).isError
    ).toBe(true);
    const report = await client.callTool({ name: 'scout.draft', arguments: draft });
    expect(report.structuredContent).toMatchObject({ result: { status: 'applied' } });
    const reportId = (report.structuredContent as any).result.id;
    expect(
      (await client.callTool({ name: 'scout.submit', arguments: { operationId: 'submitReport', reportId } })).isError
    ).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'scout.submit',
          arguments: { operationId: 'submitReport', reportId, agentConfirmed: true },
        })
      ).structuredContent
    ).toMatchObject({ result: { status: 'applied' } });
    expect(await ScoutReport.findById(reportId).lean()).toMatchObject({
      status: 'pending',
      isDraft: false,
      isFinalized: false,
    });
    await expect(
      new ScoutReportWorkflowService().decide(String(owner), reportId, { action: 'approve' })
    ).rejects.toThrow('independent');
    await ScoutModel.updateOne({ _id: scout }, { $set: { isActive: false } });
    expect(await list()).toEqual(['admin.publish', 'admin.tickets']);
    await manage({ action: 'delegate', adminId: String(admin), allowed: [], machine: false });
    await expect(tokens.verifyAccessToken(token.access_token)).rejects.toThrow();
  } finally {
    await client.close();
  }
});

test('aggregate reports, directory reads, automatic blanks and owner audit stay separate from account access', async () => {
  const key = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  const allowed = ['admin.activity', 'admin.revenue', 'admin.teams', 'admin.teamEdit'];
  await manage({ action: 'delegate', adminId: String(admin), allowed, machine: true });
  await manage({
    action: 'register',
    clientId: 'finance',
    name: 'Reports',
    redirectUris: [],
    machineOwner: String(owner),
  });
  const g = await manage({
    action: 'connect',
    clientId: 'finance',
    name: 'Monthly reports',
    modes: Object.fromEntries(allowed.map((k) => [k, 'allow'])),
  });
  const token = await exchange({
    grant_type: 'client_credentials',
    client_id: 'finance',
    client_secret: g.secret,
    scope: 'agent',
  });
  const client = await connect(token.access_token);
  try {
    const renewalDue = new Date('2024-03-02T00:00:00Z');
    await Receipt.collection.insertMany(
      ['failed', 'failed', 'success'].map(
        (status) =>
          ({
            transactionId: String(oid()),
            billingAccountId: billing,
            transactionDate: renewalDue,
            renewalDue,
            status,
            revenueCategory: 'subscription',
            type: 'payment',
            amount: 30,
            currency: 'USD',
          }) as any
      )
    );
    const totals = await client.callTool({ name: 'admin.revenue', arguments: { month: '2024-03' } });
    expect(totals.structuredContent).toMatchObject({
      result: { failedAttempts: 2, recoveredRenewals: 1, localSuccessfulReceiptUSD: 30 },
    });
    expect(JSON.stringify(totals)).not.toContain(String(billing));
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('admin.subscription');
    expect(
      (await client.callTool({ name: 'admin.teams', arguments: { id: String(team) } })).structuredContent
    ).toMatchObject({ result: [{ name: 'Club' }] });
    const input = {
      operationId: 'addHistory',
      targetId: String(team),
      source: 'https://club.example.test/aj',
      changes: { history: 'Founded in 1982' },
    };
    expect((await client.callTool({ name: 'admin.teamEdit', arguments: input })).structuredContent).toMatchObject({
      result: { status: 'applied' },
    });
    expect(
      (await client.callTool({ name: 'admin.activity', arguments: { agent: 'Monthly reports', event: 'applied' } }))
        .structuredContent
    ).toMatchObject({ result: [{ code: 'admin.teamEdit', target: String(team) }] });
  } finally {
    await client.close();
    if (key !== undefined) process.env.STRIPE_SECRET_KEY = key;
  }
});

test('persisted plan and feature changes invalidate grants even across a silent lapse', async () => {
  await manage({ action: 'register', clientId: 'watcher', name: 'Watch app', redirectUris: [callback] });
  const g = await player({
    action: 'connect',
    clientId: 'watcher',
    name: 'Observer',
    modes: { 'athlete.quota': 'allow' },
  });
  const access = () => loadActor(g.grantId, g.clientId);
  const current = await Plan.findById(plan).orFail();
  current.set('features', []);
  await current.save({ validateBeforeSave: false });
  current.set('features', [feature]);
  await current.save({ validateBeforeSave: false });
  await expect(access()).rejects.toThrow('Reactivate');
  await player({ action: 'manage', change: 'reactivate', grantId: g.grantId });
  await access();
  await Feature.findOneAndUpdate({ _id: feature }, { isActive: false });
  await Feature.findOneAndUpdate({ _id: feature }, { isActive: true });
  await expect(access()).rejects.toThrow('Reactivate');
  await player({ action: 'manage', change: 'reactivate', grantId: g.grantId });
  await Billing.updateOne(
    { _id: billing },
    {
      $set: {
        pendingCancellation: false,
        scheduledPlanChange: { plan: oid(), effectiveDate: new Date(Date.now() + 3600000) },
      },
    }
  );
  await access();
  await Billing.updateOne({ _id: billing }, { $set: { 'scheduledPlanChange.effectiveDate': new Date(0) } });
  await expect(access()).rejects.toThrow('not in this plan');
  await Billing.updateOne({ _id: billing }, { $unset: { scheduledPlanChange: 1 } });
  await expect(access()).rejects.toThrow('Reactivate');
});

test('different admins have independent delegation and history on a shared app', async () => {
  const user = oid(),
    profile = oid();
  await User.collection.insertOne({
    _id: user,
    email: 'other@example.test',
    isActive: true,
    isEmailVerified: true,
  } as any);
  await Admin.collection.insertOne({
    _id: profile,
    user,
    roles: ['admin'],
    permissions: ['teams.read', 'teams.update', 'imposter.teams'],
  } as any);
  const other = (cmd: object): Promise<any> => portal(String(user), 'admin', cmd);
  await manage({ action: 'register', clientId: 'shared', name: 'Shared application', redirectUris: [callback] });
  await manage({ action: 'delegate', adminId: String(profile), allowed: ['admin.teams'], machine: false });
  const cmd = { action: 'connect', name: 'Second owner', clientId: 'shared' };
  await expect(other({ ...cmd, modes: { 'admin.teamEdit': 'allow' } })).rejects.toThrow();
  const g = await other({ ...cmd, modes: { 'admin.teams': 'allow' } });
  await expect(manage({ action: 'manage', grantId: g.grantId, change: 'pause' })).rejects.toThrow();
  await expect(
    other({ action: 'delegate', adminId: String(profile), allowed: ['admin.teamEdit'], machine: true })
  ).rejects.toThrow();
  const search = { action: 'history', scope: 'admin.activity', filters: { agent: 'Second owner' } };
  expect((await other(search)).entries).toHaveLength(1);
  expect((await manage(search)).entries).toHaveLength(0);
  await manage({ action: 'delegate', adminId: String(admin), allowed: ['admin.adminHistory'], machine: false });
  expect((await manage({ ...search, scope: 'admin.adminHistory' })).entries).toHaveLength(1);
  await expect(manage({ ...search, scope: 'admin.profileHistory' })).rejects.toThrow();
  await Admin.updateOne({ _id: profile }, { $set: { permissions: [] } });
  await expect(loadActor(g.grantId, g.clientId)).rejects.toThrow();
});

test('replaying a rotated refresh token invalidates the whole family', async () => {
  const client_id = 'replay';
  await manage({ action: 'register', clientId: client_id, name: 'Renewals', redirectUris: [callback] });
  const g = await player({
    action: 'connect',
    clientId: client_id,
    name: 'Renewals',
    modes: { 'athlete.quota': 'allow' },
  });
  const verifier = 'W'.repeat(64);
  const intent = await oauth.beginConsent({
    client_id,
    response_type: 'code',
    redirect_uri: callback,
    resource: config.resource,
    state: 'abc123',
    scope: 'agent',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const redirect = await oauth.finishConsent(
    { intent: intent.intent, csrf: intent.csrf, email, password, connection: g.grantId, decision: 'approve' },
    intent.csrf,
    config.origin
  );
  const code = {
    grant_type: 'authorization_code',
    client_id,
    redirect_uri: callback,
    code_verifier: verifier,
    code: new URL(redirect).searchParams.get('code')!,
  };
  const first = await exchange(code);
  await expect(exchange(code)).rejects.toThrow();
  const refresh = { grant_type: 'refresh_token', client_id, refresh_token: first.refresh_token };
  const next = await exchange(refresh);
  await tokens.verifyAccessToken(next.access_token);
  await expect(exchange(refresh)).rejects.toThrow();
  await expect(tokens.verifyAccessToken(next.access_token)).rejects.toThrow();
});

test('existing connections inherit chat policy and keep their original annual deadline', async () => {
  const clientId = 'existing-agent';
  await manage({ action: 'register', clientId, name: 'Existing app', redirectUris: [callback] });
  const connectBody = { action: 'connect', clientId, name: 'Existing account' };
  await expect(player({ ...connectBody, modes: { 'athlete.subscription.cancel': 'allow' } })).rejects.toThrow();
  const { grantId } = await player({ ...connectBody, modes: { 'athlete.profile.update': 'ask' } });
  const original = await McpGrant.findById(grantId).lean();
  const anniversary = new Date(original!.createdAt);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
  if (anniversary.getUTCMonth() !== original!.createdAt.getUTCMonth()) anniversary.setUTCDate(0);
  await McpGrant.updateOne(
    { _id: grantId },
    {
      $unset: { expiresAt: 1 },
      $set: { modes: { 'athlete.profile.update': 'review', 'athlete.publish': 'allow', 'athlete.quota': 'allow' } },
    }
  );
  const expected = { 'athlete.profile.update': 'ask', 'athlete.publish': 'ask', 'athlete.quota': 'allow' };
  const actor = await loadActor(grantId, clientId);
  expect(actor.modes).toEqual(expected);
  expect(actor.expiresAt).toEqual(anniversary);
  const state = await player({ action: 'state' });
  expect(state.grants.find((g: any) => String(g._id) === grantId)).toMatchObject({ modes: expected, expired: false });
  expect(state.alwaysAsk.sort()).toEqual(['athlete.interest', 'athlete.publish', 'athlete.reply']);
  const manageGrant = (change: string) => player({ action: 'manage', grantId, change });
  await expect(manageGrant('reauthorize')).rejects.toThrow();
  await McpGrant.updateOne({ _id: grantId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await expect(loadActor(grantId, clientId)).rejects.toThrow('expired');
  await expect(manageGrant('reactivate')).rejects.toThrow();
  await manageGrant('reauthorize');
  const renewed = await loadActor(grantId, clientId);
  expect(renewed.expiresAt.getTime()).toBeGreaterThan(Date.now() + 364 * 86400000);
  expect(renewed.modes).toEqual(expected);
  await manageGrant('revoke');
});

test('Muse can omit resource without changing the audience, callback, PKCE or grant permissions', async () => {
  const verifier = 'M'.repeat(64);
  const request = {
    client_id: museClientId,
    redirect_uri: museCallback,
    response_type: 'code',
    state: 'muse-test',
    scope: 'mcp:read mcp:write',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  const register = { action: 'register', clientId: museClientId, name: 'Meta Muse' };
  await expect(oauth.beginConsent(request)).rejects.toThrow('preregistered');
  await expect(manage({ ...register, redirectUris: [callback] })).rejects.toThrow();
  await manage({ ...register, redirectUris: [museCallback] });
  const connection = await player({
    action: 'connect',
    clientId: museClientId,
    name: 'Muse test',
    modes: { 'athlete.quota': 'allow' },
  });
  for (const change of [
    { client_id: 'sample', redirect_uri: callback, scope: 'agent' },
    { resource: '' },
    { resource: [config.resource] },
    { resource: 'https://wrong.example.test/mcp' },
    { redirect_uri: callback },
    { code_challenge_method: 'plain' },
    { scope: 'mcp:read' },
  ])
    await expect(oauth.beginConsent({ ...request, ...change })).rejects.toThrow();

  const intent = await oauth.beginConsent(request);
  expect(intent.scopes).toEqual(['agent']);
  const authorize = address + '/api/v1/mcp/oauth/authorize';
  const submit = async (decision: 'approve' | 'deny') => {
    const response = await fetch(authorize + '?' + new URLSearchParams(request));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("form-action 'self';");
    const form = await response.text();
    expect(form).toContain('action="/api/v1/mcp/oauth/authorize"');
    const csrf = form.match(/name="csrf" value="([^"]+)"/)![1];
    const body = new URLSearchParams({
      intent: form.match(/name="intent" value="([^"]+)"/)![1],
      csrf,
      decision,
      ...(decision === 'approve' ? { email, password, connection: connection.grantId } : {}),
    });
    const post = (cookie: string) => fetch(authorize, {
      method: 'POST',
      headers: { origin: config.origin, cookie },
      body,
      redirect: 'manual',
    });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    expect(cookie).toBe('fap_mcp_csrf=' + csrf);
    if (decision === 'approve') expect((await post('fap_mcp_csrf=wrong')).status).toBe(403);
    const result = await post(cookie);
    expect(result.status).toBe(200);
    expect(result.headers.get('location')).toBeNull();
    expect(result.headers.get('content-security-policy')).toContain("form-action 'none'");
    expect(result.headers.get('referrer-policy')).toBe('no-referrer');
    expect(result.headers.get('cache-control')).toBe('no-store');
    const page = await result.text();
    expect(page).not.toMatch(/<script|<form/);
    for (const secret of [password, email, csrf, connection.grantId]) expect(page).not.toContain(secret);
    const target = page.match(/http-equiv="refresh" content="0;url=([^"]+)"/)![1];
    expect(page).toContain(`href="${target}"`);
    return new URL(target.replace(/&amp;/g, '&'));
  };
  const declined = await submit('deny');
  expect(declined.origin + declined.pathname).toBe(museCallback);
  expect(declined.searchParams.get('error')).toBe('access_denied');
  expect(declined.searchParams.has('code')).toBe(false);
  expect(declined.searchParams.get('state')).toBe(request.state);
  const redirect = await submit('approve');
  expect(redirect.origin + redirect.pathname).toBe(museCallback);
  expect(redirect.searchParams.get('state')).toBe(request.state);
  const tokenBody = {
    client_id: museClientId,
    grant_type: 'authorization_code',
    code: redirect.searchParams.get('code'),
    redirect_uri: museCallback,
    code_verifier: verifier,
  };
  const headers = { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '100' };
  for (const change of [
    { resource: '' },
    { resource: 'https://wrong.example.test/mcp' },
    { redirect_uri: callback },
    { client_id: 'sample' },
    { grant_type: 'client_credentials' },
    { code_verifier: undefined },
  ])
    await expect(oauth.exchange({ ...tokenBody, ...change }, headers)).rejects.toThrow();
  await expect(oauth.exchange(tokenBody, { ...headers, authorization: 'Basic abc' })).rejects.toThrow();
  const first = (await oauth.exchange(tokenBody, headers)).body as any;
  const refresh = { client_id: museClientId, grant_type: 'refresh_token', refresh_token: first.refresh_token };
  await expect(oauth.exchange({ ...refresh, resource: 'https://wrong.example.test/mcp' }, headers)).rejects.toThrow();
  await expect(oauth.exchange({ ...refresh, client_id: 'sample' }, headers)).rejects.toThrow();
  const renewed = (await oauth.exchange(refresh, headers)).body as any;
  expect((await tokens.verifyAccessToken(renewed.access_token)).resource?.href).toBe(config.resource);
  const client = await connect(renewed.access_token);
  try {
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['athlete.quota']);
    expect((await client.callTool({ name: 'athlete.quota', arguments: {} })).isError).not.toBe(true);
  } finally {
    await client.close();
    await player({ action: 'manage', grantId: connection.grantId, change: 'revoke' });
  }
});

// Offline interoperability test. No prompt, model turn, real user account or deployment.
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const home = mkdtempSync(join(tmpdir(), 'fap-mcp-codex-'));
const cwd = process.cwd();
process.chdir(home);
const oid = () => new mongoose.Types.ObjectId();
const owner = oid(),
  athlete = oid(),
  feature = oid(),
  plan = oid(),
  admin = oid();
const email = 'pilot@example.test',
  password = randomBytes(24).toString('hex');
const name = 'fap_pilot',
  clientId = 'fap-codex-pilot';
const callback = 'http://127.0.0.1:14557/callback/freeagentportal';
let server, mongo, child;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const requestOptions = { redirect: 'manual', signal: AbortSignal.timeout(90000) };

function startClient(config) {
  writeFileSync(join(home, 'config.toml'), ['mcp_oauth_credentials_store = "file"', config].join('\n'), {
    mode: 0o600,
  });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|windir|temp|tmp|home|userprofile|localappdata|appdata|pathext|comspec|programfiles|programdata)$/i.test(
        k
      )
    )
  );
  child = spawn(process.env.FAP_CODEX_BIN || 'codex', ['app-server'], {
    cwd: home,
    windowsHide: true,
    env: { ...env, CODEX_HOME: home, NO_PROXY: '127.0.0.1,localhost' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const pending = new Map();
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  let next = 1;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(() => reject(new Error(method + ' timed out')), 25000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(method + ' failed (' + msg.error.code + ')'));
        else resolve(msg.result);
      });
      send({ id, method, params });
    });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method && msg.id != null) send({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } });
    else if (pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  child.once('error', () => console.error('Could not start codex. Set FAP_CODEX_BIN to its executable path.'));
  return { call, send };
}
async function run() {
  Object.assign(process.env, {
    JWT_SECRET: randomBytes(32).toString('hex'),
    FAP_MCP_OWNERS: String(owner),
    FAP_MCP_ATHLETE_PREVIEW_USER: String(owner),
    FAP_MCP_FEATURE_ID: String(feature),
    FAP_MCP_PLAYER_ORIGIN: 'https://player.example.test',
    FAP_MCP_ADMIN_ORIGIN: 'https://admin.example.test',
    FAP_MCP_PILOT: 'true',
    FAP_MCP_PILOT_USERS: String(owner),
    FAP_MCP_PILOT_TOOLS: 'athlete.quota',
  });
  const { agentRoutes } = require('../dist/modules/mcp/route');
  const { McpAudit } = require('../dist/modules/mcp/model/McpAudit');
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri(), { dbName: 'fap_isolated_smoke' });
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  const insert = (modulePath, row, key = 'default') =>
    require('../dist/modules/' + modulePath)[key].collection.insertOne(row);
  await insert('auth/model/User', {
    _id: owner,
    profileRefs: { admin, athlete },
    email,
    password: await bcrypt.hash(password, 4),
    isActive: true,
    isEmailVerified: true,
  });
  await insert('profiles/admin/model/AdminModel', { _id: admin, user: owner, roles: ['admin'], permissions: [] });
  await insert(
    'profiles/athlete/models/AthleteModel',
    { _id: athlete, userId: owner, isActive: true, fullName: 'Fixture Athlete' },
    'AthleteModel'
  );
  await insert('auth/model/FeatureSchema', { _id: feature, isActive: true, name: 'AI Agent Access' });
  await insert('auth/model/PlanSchema', {
    _id: plan,
    isActive: true,
    features: [feature],
    entitlements: { teamInterestsPerMonth: 4 },
  });
  await insert('auth/model/BillingAccount', {
    profileId: athlete,
    profileType: 'athlete',
    plan,
    status: 'active',
    nextBillingDate: new Date(Date.now() + 86400000),
  });
  const app = express();
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port,
    origin = 'http://' + host,
    resource = origin + '/api/v1/mcp';
  // Only this isolated local fixture injects HTTP. Production configuration requires HTTPS.
  app.use((req, res, next) => {
    res.on('finish', () => console.log(req.method, req.path, res.statusCode));
    next();
  });
  const portals = [process.env.FAP_MCP_PLAYER_ORIGIN, process.env.FAP_MCP_ADMIN_ORIGIN];
  app.use(agentRoutes({ origin, resource, hosts: [host], origins: [origin, ...portals] }));
  const token = jwt.sign({ userId: String(owner), personalLogin: true }, process.env.JWT_SECRET, { expiresIn: 120 });
  async function portal(role, body) {
    const response = await fetch(resource + '/portal', {
      ...requestOptions,
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-mcp-portal': role, authorization: 'Bearer ' + token },
    });
    assert.equal(response.status, 200, 'Portal ' + body.action + ' returned ' + response.status);
    return response.json();
  }
  await portal('admin', { action: 'register', clientId, name: 'Pilot Codex', redirectUris: [callback] });
  await require('./mcp-preflight.cjs').probe(resource, portals);
  const grant = await portal('athlete', {
    action: 'connect',
    clientId,
    name: 'Codex quota check',
    modes: { 'athlete.quota': 'allow' },
  });
  const state = await portal('athlete', { action: 'state' });
  assert.deepEqual(state.allowed, ['athlete.quota']);
  assert.equal(state.resource, resource);
  assert.ok(state.codexConfig);
  const { call, send } = startClient(state.codexConfig);
  await call('initialize', {
    clientInfo: { name: 'fap_pilot', version: '1.0.0' },
    capabilities: { experimentalApi: true },
  });
  send({ method: 'initialized' });
  const { authorizationUrl } = await call('mcpServer/oauth/login', { name, scopes: ['agent'], timeoutSecs: 50 });
  const url = new URL(authorizationUrl);
  assert.equal(url.origin, origin);
  console.log('Redirect URI', url.searchParams.get('redirect_uri'));
  const consent = await fetch(url, requestOptions);
  if (consent.status !== 200) {
    console.log(
      'Consent fields:',
      [...url.searchParams.keys()],
      url.searchParams.get('scope'),
      url.searchParams.get('resource')
    );
    console.log((await consent.json()).error_description);
  }
  assert.equal(consent.status, 200, 'Consent page unavailable');
  const html = await consent.text();
  const field = (k) => html.match(new RegExp('name="' + k + '" value="([^"]+)"'))[1];
  const response = await fetch(url, {
    ...requestOptions,
    method: 'POST',
    headers: { origin, cookie: consent.headers.get('set-cookie').split(';')[0] },
    body: new URLSearchParams({
      intent: field('intent'),
      csrf: field('csrf'),
      connection: grant.grantId,
      decision: 'approve',
      email,
      password,
    }),
  });
  assert.equal(response.status, 303, 'Consent failed');
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin + location.pathname, callback);
  const accepted = await fetch(location, requestOptions);
  assert.ok(accepted.status < 400, 'Callback failed');
  for (let i = 0; i < 50 && !(await McpAudit.exists({ event: 'oauth_token_issued', grantId: grant.grantId })); i++)
    await wait(100);
  assert.ok(
    await McpAudit.exists({ event: 'oauth_token_issued', grantId: grant.grantId }),
    'Codex did not exchange the code'
  );
  console.log('Codex OAuth authorization and token exchange passed.');
  await call('config/mcpServer/reload', {});
  const { thread } = await call('thread/start', {
    cwd: home,
    ephemeral: true,
    approvalPolicy: 'never',
    sandbox: 'read-only',
  });
  const status = await call('mcpServerStatus/list', { threadId: thread.id, serverName: name });
  const tools = Object.keys(status.data.find((s) => s.name === name)?.tools ?? {});
  assert.deepEqual(tools, ['athlete.quota']);
  const query = { threadId: thread.id, server: name, tool: tools[0], arguments: {} };
  const result = await call('mcpServer/tool/call', query);
  assert.ok(!result.isError && JSON.stringify(result).includes('remaining'), 'Quota response missing');
  assert.ok(await McpAudit.exists({ grantId: grant.grantId, event: 'read', code: 'athlete.quota' }));
  console.log('Codex discovered only athlete.quota and the call was audited.');
  await portal('athlete', { action: 'manage', grantId: grant.grantId, change: 'revoke' });
  await call('mcpServer/tool/call', query).catch(() => null);
  assert.equal(await McpAudit.countDocuments({ grantId: grant.grantId, event: 'read' }), 1);
  assert.ok(await McpAudit.exists({ grantId: grant.grantId, event: 'transport_denied' }));
  console.log('PASS: the same client lost access immediately on revocation.');
}
run()
  .catch((error) => {
    console.error(error.message, error.cause?.code);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (child?.pid && child.exitCode === null) {
      child.stdin.end();
      await Promise.race([once(child, 'exit'), wait(1500)]);
      if (child.exitCode === null) child.kill();
    }
    server?.closeAllConnections();
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
    process.chdir(cwd);
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });

// This command never sends a password or bearer token and never follows redirects.
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { readConfig } = require('../dist/modules/mcp/util/mcpConfig');
const { codexClientId, codexCallback } = require('../dist/modules/mcp/util/pilot');

async function probe(resource, portals) {
  const api = new URL(resource).origin;
  const metadata = api + '/.well-known/oauth-protected-resource/api/v1/mcp';
  async function check(url, status, options = {}) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), redirect: 'manual' });
    assert.equal(
      response.status,
      status,
      new URL(url).pathname + ' returned ' + response.status + ' instead of ' + status
    );
    return response;
  }
  const challenge = await check(resource, 401);
  assert.ok(
    challenge.headers.get('www-authenticate')?.includes('resource_metadata="' + metadata + '"'),
    'Missing OAuth bearer challenge'
  );
  const protectedResource = await (await check(metadata, 200)).json();
  assert.equal(protectedResource.resource, resource);
  assert.deepEqual(protectedResource.authorization_servers, [api]);
  const auth = await (await check(api + '/.well-known/oauth-authorization-server', 200)).json();
  assert.equal(auth.issuer, api);
  assert.equal(auth.authorization_endpoint, resource + '/oauth/authorize');
  assert.equal(auth.token_endpoint, resource + '/oauth/token');
  assert.ok(auth.scopes_supported.includes('agent') && auth.code_challenge_methods_supported.includes('S256'));
  for (const origin of portals) {
    const result = await check(resource + '/portal', 204, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type,x-mcp-portal,x-session-id,x-service-name',
      },
    });
    assert.equal(result.headers.get('access-control-allow-origin'), origin);
    const allowed = result.headers.get('access-control-allow-headers')?.toLowerCase().split(/,\s*/);
    for (const header of ['authorization', 'content-type', 'x-mcp-portal', 'x-session-id', 'x-service-name'])
      assert.ok(allowed?.includes(header));
  }
  console.log('PASS: authentication required, OAuth discovery, audience, PKCE and portal preflights.');
  const consent = new URL(auth.authorization_endpoint);
  consent.search = new URLSearchParams({
    resource,
    client_id: codexClientId,
    response_type: 'code',
    scope: 'agent',
    redirect_uri: codexCallback,
    state: randomBytes(24).toString('base64url'),
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(randomBytes(48)).digest('base64url'),
  }).toString();
  const page = await check(consent, 200);
  assert.ok(
    page.headers.get('set-cookie')?.includes('fap_mcp_csrf=') && /secure/i.test(page.headers.get('set-cookie'))
  );
  assert.ok((await page.text()).includes('name="connection"'), 'Connection consent field is missing');
  console.log('PASS: Codex pilot registration, exact callback and consent form. No authorization granted.');
}
async function main() {
  if (process.argv[2] === '--config-only') {
    assert.equal(process.env.FAP_MCP_PILOT, 'true', 'Set FAP_MCP_PILOT=true in the staging environment.');
    assert.ok(readConfig(), 'Enable MCP for config validation.');
    for (const key of ['CLUSTER_STRING', 'MONGO_USER', 'MONGO_PASS']) assert.ok(process.env[key], key + ' is missing');
    console.log('PASS: pilot settings validated locally. Database and ingress have not been contacted.');
    return;
  }
  const { FAP_MCP_URL, FAP_MCP_PLAYER_ORIGIN, FAP_MCP_ADMIN_ORIGIN } = process.env;
  const resource = new URL(FAP_MCP_URL);
  const portals = [FAP_MCP_PLAYER_ORIGIN, FAP_MCP_ADMIN_ORIGIN];
  assert.equal(FAP_MCP_URL, resource.origin + '/api/v1/mcp', 'Use the canonical MCP URL');
  for (const raw of [resource.origin, ...portals]) {
    const url = new URL(raw);
    assert.ok(
      raw === url.origin && url.protocol === 'https:' && /(^|[.-])(pilot|stag(e|ing)|test)([.-]|$)/i.test(url.hostname),
      'Use only dedicated HTTPS pilot origins.'
    );
  }
  await probe(resource.href, portals);
}
if (require.main === module)
  main().catch((error) => {
    console.error('Pilot check failed:', error.message);
    process.exitCode = 1;
  });
module.exports = { probe };

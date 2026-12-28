import { registry, requireAccess } from '../service/permissions';

export const codexClientId = 'fap-codex-pilot';
export const codexCallback = 'http://127.0.0.1:14557/callback/freeagentportal';
const ids = (value?: string) =>
  (value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

export function pilotUsers(env = process.env) {
  return env.FAP_MCP_PILOT === 'true' ? ids(env.FAP_MCP_PILOT_USERS) : null;
}
export function checkPilotUser(ownerId: string) {
  const users = pilotUsers();
  requireAccess(users === null || users.includes(ownerId), 'This account is outside the AI Agents pilot.');
}
export function pilotTools(allowed: string[], env = process.env) {
  if (env.FAP_MCP_PILOT !== 'true') return allowed;
  const ceiling = ids(env.FAP_MCP_PILOT_TOOLS ?? 'athlete.quota');
  return allowed.filter((key) => ceiling.includes(key));
}

// Fail closed at startup. A pilot should never inherit the normal production defaults.
export function checkPilotConfig(env: NodeJS.ProcessEnv, resource: URL, origins: string[]) {
  if (env.FAP_MCP_PILOT !== undefined && !['true', 'false'].includes(env.FAP_MCP_PILOT))
    throw new Error('FAP_MCP_PILOT must be true or false.');
  const users = pilotUsers(env);
  if (!users) {
    if (
      env.FAP_MCP_PILOT_USERS !== undefined ||
      env.FAP_MCP_PILOT_TOOLS !== undefined ||
      env.FAP_MCP_PILOT_DB !== undefined
    )
      throw new Error('Pilot restrictions require FAP_MCP_PILOT=true.');
    return;
  }
  const admins = ids(env.FAP_MCP_OWNERS);
  const tools = ids(env.FAP_MCP_PILOT_TOOLS ?? 'athlete.quota');
  if (
    !users.length ||
    !admins.length ||
    !admins.every((id) => users.includes(id)) ||
    ![...users, env.FAP_MCP_FEATURE_ID || ''].every((id) => /^[a-f0-9]{24}$/.test(id))
  )
    throw new Error('Pilot requires user IDs including the platform owners, and an AI feature ID.');
  if (!tools.length || tools.some((key) => !Object.prototype.hasOwnProperty.call(registry, key)))
    throw new Error('Invalid FAP_MCP_PILOT_TOOLS.');
  if (
    !env.FAP_MCP_PILOT_DB ||
    env.MONGO_DBNAME !== env.FAP_MCP_PILOT_DB ||
    !/(^|[-_])(pilot|stag(e|ing)|test)([-_]|$)/i.test(env.MONGO_DBNAME)
  )
    throw new Error('Point MONGO_DBNAME and FAP_MCP_PILOT_DB at the same isolated pilot database.');
  if (
    [resource.origin, ...origins].some(
      (value) => !/(^|[.-])(pilot|stag(e|ing)|test)([.-]|$)/i.test(new URL(value).hostname)
    )
  )
    throw new Error('Use dedicated HTTPS pilot, stage, staging or test domains for the pilot.');
  if (env.STRIPE_SECRET_KEY && !/^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY))
    throw new Error('Pilot requires test payment credentials or no Stripe key.');
  if (!env.JWT_SECRET) throw new Error('Pilot requires an isolated JWT secret.');
}

export function codexSetup(resource: string) {
  return [
    'mcp_oauth_callback_port = 14557',
    '',
    '[mcp_servers.fap_pilot]',
    'url = ' + JSON.stringify(resource),
    'scopes = ["agent"]',
    '',
    '[mcp_servers.fap_pilot.oauth]',
    'client_id = "' + codexClientId + '"',
    'callback_url = "' + codexCallback + '"',
  ].join('\n');
}

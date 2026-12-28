import { MCP_PATH, McpConfig } from '../types/McpTypes';
import { checkPilotConfig } from './pilot';

/** Read the opt-in MCP configuration and reject unsafe public URLs or wildcard allowlists. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): McpConfig | null {
  if (env.FAP_MCP_ENABLED !== 'true') return null;
  const resource = new URL(env.FAP_MCP_URL || '');
  if (
    resource.protocol !== 'https:' ||
    resource.pathname !== MCP_PATH ||
    resource.search ||
    resource.hash ||
    resource.username ||
    resource.password
  ) {
    throw new Error(`FAP_MCP_URL must be an HTTPS URL ending in ${MCP_PATH}.`);
  }
  const hosts = (env.FAP_MCP_HOSTS || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  const origins = (env.FAP_MCP_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (
    !hosts.length ||
    !hosts.includes(resource.host.toLowerCase()) ||
    hosts.some((h) => h.includes('*') || h.includes('/') || h.includes('@'))
  )
    throw new Error('FAP_MCP_HOSTS must explicitly allow the canonical host (including its port).');
  if (
    !origins.length ||
    origins.some((o) => {
      const u = new URL(o);
      return u.protocol !== 'https:' || u.origin !== o;
    })
  )
    throw new Error('FAP_MCP_ORIGINS must contain exact HTTPS origins.');
  for (const key of ['FAP_MCP_PLAYER_ORIGIN', 'FAP_MCP_ADMIN_ORIGIN']) {
    if (!origins.includes(env[key] || '')) throw new Error(key + ' must be an exact origin in FAP_MCP_ORIGINS.');
  }
  checkPilotConfig(env,resource,origins);
  return {
    resource: resource.href,
    origin: resource.origin,
    hosts,
    origins: [...new Set([...origins, resource.origin])],
  };
}

import { z } from 'zod';
import { CAPABILITIES } from '../types/McpTypes';

export const museClientId = 'fap-muse-pilot';
export const museCallback = 'https://agent.meta.ai/api/hatch/oauth/callback';

/** Muse may omit the audience and request its read/write scope pair. Only normalize
 * the public, pre-registered Muse flow. The normal schemas and audience checks still run.
 */
export function museParameters(input: unknown, resource: string, phase: 'authorize' | 'token'): unknown {
  if (!input || typeof input !== 'object' || !('client_id' in input) || input.client_id !== museClientId) return input;
  const params = input as Record<string, unknown>;
  const refresh = phase === 'token' && params.grant_type === 'refresh_token';
  if (phase === 'token' && !refresh && params.grant_type !== 'authorization_code') return input;
  if (!refresh && params.redirect_uri !== museCallback) return input;
  if (refresh && params.redirect_uri !== undefined && params.redirect_uri !== museCallback) return input;

  // Never widen a read-only request or replace an explicitly supplied resource.
  const pairedScopes = params.scope === 'mcp:read mcp:write' || params.scope === 'mcp:write mcp:read';
  return {
    ...params,
    ...(!('resource' in params) ? { resource } : {}),
    ...(pairedScopes ? { scope: 'agent' } : {}),
  };
}

/** Browser authorization parameters are validated before any callback is trusted or consent is displayed. */
export const authorizationSchema = z.object({
  client_id: z.string().min(1).max(128),
  redirect_uri: z.string().url().max(2048),
  response_type: z.literal('code'),
  resource: z.string().url(),
  state: z.string().min(1).max(1024),
  scope: z.string().max(500).optional(),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
});
/** Accept only supported OAuth flows and known scalar parameters. The library checks grant-specific requirements. */
export const tokenSchema = z.strictObject({
  grant_type: z.enum(['authorization_code', 'client_credentials', 'refresh_token']),
  resource: z.string().url(),
  client_id: z.string().max(128).optional(),
  client_secret: z.string().max(512).optional(),
  code: z.string().max(512).optional(),
  redirect_uri: z.string().url().max(2048).optional(),
  code_verifier: z
    .string()
    .regex(/^[A-Za-z0-9._~-]{43,128}$/)
    .optional(),
  refresh_token: z.string().max(512).optional(),
  scope: z.string().max(500).optional(),
});
/** Declining needs only the bound consent intent; account credentials are required only for approval. */
export const consentSchema = z.discriminatedUnion('decision', [
  z.strictObject({
    intent: z.string().max(128),
    csrf: z.string().max(128),
    email: z.string().email().max(254),
    password: z.string().min(1).max(256),
    connection: z.string().regex(/^[a-f\d]{24}$/i),
    decision: z.literal('approve'),
  }),
  z.strictObject({
    intent: z.string().max(128),
    csrf: z.string().max(128),
    email: z.string().max(254).optional(),
    password: z.string().max(256).optional(),
    connection: z.string().max(128).optional(),
    decision: z.literal('deny'),
  }),
]);

/** Parse requested scopes independently from client names and other untrusted metadata. */
export function requestedScopes(scope?: string): string[] {
  const scopes = scope?.split(' ').filter(Boolean) || ['agent'];
  z.array(z.enum(CAPABILITIES)).min(1).max(CAPABILITIES.length).parse(scopes);
  return [...new Set(scopes)];
}

import { createHash, ECDH } from 'crypto';
import { ErrorUtil } from '../../../middleware/ErrorUtil';

const allowedHosts = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
]);

export const MAX_PUSH_DEVICES = 12;

// Browser-controlled endpoints must not become an arbitrary outbound HTTP proxy.
// Accept only known push-provider hosts; do not follow redirects during sending.
export function isAllowedPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.href === value && url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      !url.hash && url.pathname !== '/' &&
      (allowedHosts.has(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch {
    return false;
  }
}

export function endpointHash(endpoint: string) {
  return createHash('sha256').update(endpoint).digest('hex');
}

function validKey(value: unknown, length: number): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) &&
    Buffer.from(value, 'base64url').length === length &&
    Buffer.from(value, 'base64url').toString('base64url') === value;
}

export function parsePushRegistration(body: unknown) {
  const input = body as {
    installationId?: unknown; deviceName?: unknown;
    subscription?: { endpoint?: unknown; expirationTime?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  } | null;
  const sub = input?.subscription;
  if (!input || typeof input.installationId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.installationId) ||
      !isAllowedPushEndpoint(sub?.endpoint) ||
      !validKey(sub?.keys?.p256dh, 65) || !validKey(sub?.keys?.auth, 16)) {
    throw new ErrorUtil('Invalid or unsupported push subscription.', 400);
  }
  const publicKey = Buffer.from(sub.keys.p256dh, 'base64url');
  try {
    if (publicKey[0] !== 4) throw new Error();
    ECDH.convertKey(publicKey, 'prime256v1', undefined, undefined, 'uncompressed');
  } catch { throw new ErrorUtil('Invalid push subscription key.', 400); }
  const expirationTime = sub.expirationTime ?? null;
  if (expirationTime !== null && (typeof expirationTime !== 'number' ||
      !Number.isSafeInteger(expirationTime) || expirationTime <= Date.now())) {
    throw new ErrorUtil('Push subscription has expired.', 400);
  }
  const deviceName = typeof input.deviceName === 'string'
    ? input.deviceName.trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 80) || 'Web browser'
    : 'Web browser';
  return {
    installationId: input.installationId.toLowerCase(), deviceName,
    endpoint: sub.endpoint, endpointHash: endpointHash(sub.endpoint),
    keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, expirationTime,
  };
}

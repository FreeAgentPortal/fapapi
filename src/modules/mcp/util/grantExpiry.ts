/** One calendar year in UTC. A Feb 29 authorization expires on Feb 28 the next year. */
export function nextGrantExpiry(start = new Date()): Date {
  const expiry = new Date(start.getTime());
  expiry.setUTCFullYear(start.getUTCFullYear() + 1);
  if (expiry.getUTCMonth() !== start.getUTCMonth()) expiry.setUTCDate(0);
  return expiry;
}

// Connections created before expiry was stored keep their original anniversary.
// Never calculate a fresh term from a read, token refresh or permission change.
export function grantExpiry(expiresAt: Date | undefined, createdAt: Date | undefined): Date {
  const end = expiresAt === undefined && createdAt instanceof Date ? nextGrantExpiry(createdAt) : expiresAt;
  return end instanceof Date && Number.isFinite(end.getTime()) ? end : new Date(0);
}

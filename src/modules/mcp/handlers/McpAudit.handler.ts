import { ClientSession } from 'mongoose';
import { Actor } from '../types/McpTypes';
import { McpAudit } from '../model/McpAudit';
import { McpGrant } from '../model/McpGrant';

/** Persist an audit event, optionally in the same transaction as its content mutation. */
export async function audit(
  actor: Actor | string | undefined,
  event: string,
  detail: Record<string, any> = {},
  session?: ClientSession
) {
  const identity =
    typeof actor === 'object'
      ? {
          actorKey: `grant:${actor.grantId}`,
          clientId: actor.clientId,
          ownerId: actor.ownerId,
          grantId: actor.grantId,
          role: actor.role,
          profileId: actor.profileId,
          agent: actor.name,
        }
      : { actorKey: actor };
  if (typeof actor === 'object' && detail.role === 'scout') identity.profileId = actor.scoutId;
  await McpAudit.create([{ ...identity, event, ...detail }], { session });
}

// Link failures to an actor only when a credential in our own store identifies it.
export async function auditCredential(event: string, grantId: unknown, code?: string, session?: ClientSession) {
  const grant = grantId
    ? await McpGrant.findById(grantId)
        .session(session ?? null)
        .lean()
    : null;
  await audit(
    undefined,
    event,
    grant
      ? {
          actorKey: 'grant:' + grant._id,
          agent: grant.name,
          grantId: grant._id,
          profileId: grant.profileId,
          clientId: grant.clientId,
          ownerId: grant.ownerId,
          role: grant.role,
          code,
        }
      : { code },
    session
  );
}

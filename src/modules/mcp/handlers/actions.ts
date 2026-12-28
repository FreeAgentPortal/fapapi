import { ClientSession } from 'mongoose';
import { Actor } from '../types/McpTypes';
import { Action, McpGrant } from '../model/McpGrant';
import { McpCredential } from '../model/McpCredential';
import { audit } from './McpAudit.handler';
import { loadActor, touchActor } from './McpAccess.handler';
import { requireAccess } from '../service/permissions';
import { prepare } from '../service/writes';
import { transaction } from '../util/mcpTransaction';
import { digest, stable } from '../util/mcpCredentials';
import { McpError } from '../util/McpError';
import Notification from '../../notification/model/Notification';

export function result(row: any) {
  const origin = row.role === 'athlete' ? process.env.FAP_MCP_PLAYER_ORIGIN : process.env.FAP_MCP_ADMIN_ORIGIN;
  return {
    requestId: String(row._id),
    status: row.status,
    ...row.outcome,
    ...(row.status === 'pending'
      ? {
          reviewUrl: origin + '/account_details/ai-agents?request=' + row._id,
          expiresAt: row.expiresAt,
        }
      : {}),
  };
}
export function roleFor(tool: string) {
  return tool.split('.')[0] as Actor['role'];
}
async function apply(actor: Actor, row: any, session: ClientSession, review = false) {
  const { tool, input } = row;
  requireAccess(actor.modes[tool] && row.version === actor.version);
  const plan = await prepare(actor, tool, input, session, review ? row.before : undefined);
  const log = {
    role: roleFor(tool),
    operationId: row.operationId,
    target: plan.target,
    fields: plan.fields,
    source: input.source?.split(/[?#]/)[0],
    code: tool,
    reviewer: review ? actor.ownerId : undefined,
  };
  if (!plan.fields.length) row.status = 'satisfied';
  else if (plan.conflict || (!review && (actor.modes[tool] === 'review' || plan.forceReview))) {
    row.before = plan.baseline;
    row.status = 'pending';
    row.increment();
    if (!review)
      await Notification.create(
        [
          {
            userTo: actor.ownerId,
            message: 'AI agent approval requested',
            description: actor.name + ' · ' + tool,
            entityId: row._id,
            notificationType: 'mcp.approval',
            dedupeKey: 'mcp:' + row._id,
          },
        ],
        { session }
      );
  } else {
    row.outcome = await plan.apply();
    row.status = 'applied';
  }
  if (row.status !== 'pending') {
    if (review) row.reviewer = actor.ownerId;
    row.input = undefined;
    row.before = undefined;
  }
  await row.save({ session });
  await audit(actor, plan.conflict ? 'conflict' : row.status, log, session);
  return { ...result(row), conflict: plan.conflict };
}
export function propose(a: Actor, tool: string, input: any, tokenHash: string) {
  return transaction(async (session) => {
    const actor = await touchActor(a, session);
    requireAccess(actor.modes[tool]);
    const valid = await McpCredential.updateOne(
      { grantId: a.grantId, kind: 'access', hash: tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { updatedAt: new Date() } },
      { session }
    );
    requireAccess(valid.matchedCount);
    const identity = { grantId: a.grantId, operationId: input.operationId };
    const fingerprint = digest(stable({ tool, input }));
    const previous = await Action.findOne(identity).session(session);
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.version !== a.version)
        throw new McpError('conflict', 'Operation ID already used.', 409);
      if (previous.status === 'pending' && previous.expiresAt <= new Date()) {
        previous.status = 'expired';
        previous.input = undefined;
        previous.before = undefined;
        await previous.save({ session });
      }
      await audit(
        actor,
        'retried',
        { role: roleFor(tool), code: tool, operationId: input.operationId, target: String(previous._id) },
        session
      );
      return result(previous);
    }
    const row = new Action({
      ...identity,
      ownerId: a.ownerId,
      role: a.role,
      agent: a.name,
      tool,
      input,
      version: a.version,
      fingerprint,
      expiresAt: new Date(Date.now() + 86400000),
    });
    return apply(actor, row, session);
  });
}

export function decide(ownerId: string, role: string, requestId: string, revision: number, approve: boolean) {
  return transaction(async (session) => {
    const row = await Action.findOne({ _id: requestId, ownerId, role }).session(session);
    requireAccess(row);
    if (row.status !== 'pending') return result(row);
    if (row.__v !== revision) throw new McpError('conflict', 'Review the latest changes first.', 409);
    const grant = await McpGrant.findById(row.grantId).session(session);
    requireAccess(grant);
    if (!approve || row.expiresAt <= new Date()) {
      row.status = approve ? 'expired' : 'rejected';
      row.reviewer = ownerId;
      row.input = undefined;
      row.before = undefined;
      await row.save({ session });
      await audit(
        'human:' + ownerId,
        row.status,
        { ownerId, role, agent: row.agent, grantId: row.grantId, operationId: row.operationId, code: row.tool },
        session
      );
      return result(row);
    }
    const actor = await touchActor(await loadActor(String(row.grantId), grant.clientId, undefined, session), session);
    return apply(actor, row, session, true);
  });
}

import { ClientSession } from 'mongoose';
import { Actor } from '../types/McpTypes';
import { Action, McpGrant } from '../model/McpGrant';
import { McpCredential } from '../model/McpCredential';
import { audit } from './McpAudit.handler';
import { loadActor, touchActor } from './McpAccess.handler';
import { askOnReplacement, requireAccess } from '../service/permissions';
import { prepare } from '../service/writes';
import { transaction } from '../util/mcpTransaction';
import { digest, stable } from '../util/mcpCredentials';
import { McpError } from '../util/McpError';

export function result(row: any) {
  const origin = row.role === 'athlete' ? process.env.FAP_MCP_PLAYER_ORIGIN : process.env.FAP_MCP_ADMIN_ORIGIN;
  return {
    requestId: String(row._id),
    status: row.status,
    ...row.outcome,
    ...(row.status === 'confirmation_required'
      ? {
          confirmedRevision: String(row._id) + ':' + row.__v,
          expiresAt: row.expiresAt,
          fields: Object.keys(row.input.changes),
          instructions:
            'No changes applied. Show the target and proposed edits to your human. Ask in chat. Only if approved, repeat the exact operation including operationId with this confirmedRevision.',
        }
      : {}),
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
async function apply(actor: Actor, row: any, session: ClientSession, confirmation?: 'portal' | 'agent') {
  const { tool, input } = row;
  requireAccess(actor.modes[tool] && row.version === actor.version);
  const plan = await prepare(actor, tool, input, session, confirmation ? row.before : undefined);
  const log = {
    role: roleFor(tool),
    operationId: row.operationId,
    target: plan.target,
    fields: plan.fields,
    source: input.source?.split(/[?#]/)[0],
    code: tool,
    reviewer: confirmation === 'portal' ? actor.ownerId : undefined,
    agentConfirmed: confirmation === 'agent' || undefined,
  };
  if (!plan.fields.length) row.status = 'satisfied';
  else if (plan.conflict || (!confirmation && (actor.modes[tool] === 'ask' || plan.forceReview))) {
    // The agent can continue an admin preview in chat. Legacy portal decisions remain human-only.
    row.before = plan.baseline;
    row.status = confirmation === 'portal' ? 'pending' : 'confirmation_required';
    row.increment();
  } else {
    row.outcome = await plan.apply();
    row.status = 'applied';
  }
  if (row.status !== 'pending' && row.status !== 'confirmation_required') {
    if (confirmation === 'portal') row.reviewer = actor.ownerId;
    row.input = undefined;
    row.before = undefined;
  }
  await row.save({ session });
  await audit(actor, plan.conflict ? 'conflict' : row.status, log, session);
  return { ...result(row), conflict: plan.conflict };
}
export function propose(a: Actor, tool: string, raw: any, tokenHash: string) {
  return transaction(async (session) => {
    const actor = await touchActor(a, session);
    requireAccess(actor.modes[tool]);
    const valid = await McpCredential.updateOne(
      { grantId: a.grantId, kind: 'access', hash: tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { updatedAt: new Date() } },
      { session }
    );
    requireAccess(valid.matchedCount);
    // Agent confirmation is a declaration, never an independently verified reviewer identity.
    const { agentConfirmed, confirmedRevision, ...input } = raw;
    const edit = askOnReplacement.has(tool);
    const ask = actor.modes[tool] === 'ask' && !edit;
    if (ask) requireAccess(agentConfirmed === true, 'Ask your human before performing this action.');
    const identity = { grantId: a.grantId, operationId: input.operationId };
    const fingerprint = digest(stable({ tool, input }));
    const previous = await Action.findOne(identity).session(session);
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.version !== a.version)
        throw new McpError('conflict', 'Operation ID already used.', 409);
      if (['pending', 'confirmation_required'].includes(previous.status) && previous.expiresAt <= new Date()) {
        previous.status = 'expired';
        previous.input = undefined;
        previous.before = undefined;
        await previous.save({ session });
      }
      if (previous.status === 'confirmation_required' && confirmedRevision !== undefined) {
        requireAccess(edit);
        if (confirmedRevision !== String(previous._id) + ':' + previous.__v)
          throw new McpError('conflict', 'Ask about the latest revision before continuing.', 409);
        return apply(actor, previous, session, 'agent');
      }
      await audit(
        actor,
        'retried',
        { role: roleFor(tool), code: tool, operationId: input.operationId, target: String(previous._id) },
        session
      );
      return result(previous);
    }
    if (confirmedRevision !== undefined)
      throw new McpError('conflict', 'Use the original operation ID and unchanged edits.', 409);
    const row = new Action({
      ...identity,
      ownerId: a.ownerId,
      role: a.role,
      agent: a.name,
      tool,
      input,
      version: a.version,
      fingerprint,
      expiresAt: new Date(Math.min(Date.now() + 86400000, actor.expiresAt.getTime())),
    });
    return apply(actor, row, session, ask ? 'agent' : undefined);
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
    return apply(actor, row, session, 'portal');
  });
}

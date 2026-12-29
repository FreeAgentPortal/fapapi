import { Schema } from 'mongoose';
import { model, options } from './mcpModel';
const id = Schema.Types.ObjectId;
const grant = new Schema(
  {
    clientId: { type: String, required: true },
    ownerId: { type: id, required: true },
    kind: { type: String, enum: ['interactive', 'machine'], required: true },
    role: { type: String, enum: ['athlete', 'admin'], required: true },
    profileId: { type: id, required: true },
    name: { type: String, required: true },
    modes: Schema.Types.Mixed,
    epoch: String,
    scoutId: id,
    isActive: { type: Boolean, default: true },
    expiresAt: Date,
    revokedAt: Date,
    version: { type: Number, default: 1 },
    useCount: { type: Number, default: 0 },
  },
  options('fap_mcp_grants')
);
grant.index({ ownerId: 1, role: 1, profileId: 1 });
grant.index({ clientId: 1 }, { unique: true, partialFilterExpression: { kind: 'machine', revokedAt: null } });
export const McpGrant = model('FapMcpGrant', grant);
export const Delegation = model(
  'FapMcpDelegation',
  new Schema(
    {
      adminId: { type: id, unique: true, required: true },
      allowed: [String],
      machine: Boolean,
      uses: Number,
    },
    options('fap_mcp_delegations')
  )
);
export const RequestApp = model(
  'FapMcpRequest',
  new Schema(
    {
      ownerId: id,
      name: String,
      url: String,
      resolved: Boolean,
    },
    options('fap_mcp_requests')
  )
);
const action = new Schema(
  {
    grantId: { type: id, required: true },
    ownerId: id,
    role: String,
    agent: String,
    version: Number,
    operationId: { type: String, required: true },
    tool: String,
    fingerprint: String,
    input: Schema.Types.Mixed,
    before: Schema.Types.Mixed,
    outcome: Schema.Types.Mixed,
    status: { type: String, enum: ['pending', 'confirmation_required', 'applied', 'satisfied', 'rejected', 'expired'] },
    reviewer: id,
    expiresAt: Date,
  },
  options('fap_mcp_actions')
);
action.index({ grantId: 1, operationId: 1 }, { unique: true });
action.index({ ownerId: 1, status: 1, expiresAt: 1 });
action.index({ status: 1, expiresAt: 1 });
export const Action = model('FapMcpAction', action);
export const Delivery = model(
  'FapMcpDelivery',
  new Schema(
    {
      key: { type: String, unique: true },
      event: String,
      reference: id,
      due: Date,
      attempts: { type: Number, default: 0 },
    },
    options('fap_mcp_delivery')
  )
);

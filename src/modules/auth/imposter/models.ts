import mongoose, { Schema } from 'mongoose';

const sessionSchema = new Schema({
  actor: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  admin: { type: Schema.Types.ObjectId, ref: 'Admin', required: true, immutable: true },
  profileType: { type: String, enum: ['team'], required: true, immutable: true },
  profileId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  codeHash: { type: String, unique: true, sparse: true },
  tokenHash: { type: String, unique: true, sparse: true },
  // Only unused handoffs expire from storage. Redeemed sessions are audit history.
  discardAt: { type: Date, expires: 0 },
  startedAt: Date,
  expiresAt: { type: Date, required: true },
  extensions: [Date],
  endedAt: Date,
  endReason: { type: String, enum: ['exit', 'revoked'] },
});
sessionSchema.index({ profileId: 1, startedAt: -1, _id: -1 });

const actionSchema = new Schema({
  session: { type: Schema.Types.ObjectId, required: true },
  actor: { type: Schema.Types.ObjectId, required: true },
  profileId: { type: Schema.Types.ObjectId, required: true },
  action: { type: String, required: true },
  resource: String,
  fields: [String],
  at: { type: Date, default: Date.now },
  outcome: { type: String, enum: ['pending', 'success', 'failed', 'unknown'], default: 'pending' },
});
actionSchema.index({ session: 1, profileId: 1, at: 1 });

export const SupportSession = mongoose.model('ImposterSession', sessionSchema);
export const SupportAction = mongoose.model('ImposterAction', actionSchema);

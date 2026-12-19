import mongoose from 'mongoose';

// Keep admin notes out of billing documents returned to account holders.
const schema = new mongoose.Schema({
  billingAccountId: { type: mongoose.Schema.Types.ObjectId, ref: 'Billing', required: true },
  kind: { type: String, enum: ['adjustment', 'renewal'], required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required(this: { kind: string }) { return this.kind === 'adjustment'; } },
  actorName: { type: String, required: true, trim: true },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  beforeCents: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  changeCents: { type: Number, required: true, validate: Number.isSafeInteger },
  afterCents: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  receiptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt', required(this: { kind: string }) { return this.kind === 'renewal'; } },
  createdAt: { type: Date, required: true, default: Date.now },
}, { versionKey: false });

schema.index({ billingAccountId: 1, createdAt: -1, _id: -1 });

export default mongoose.model('BillingCreditEntry', schema);

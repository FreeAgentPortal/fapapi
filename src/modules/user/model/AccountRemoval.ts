import mongoose, { Schema } from 'mongoose';

// One durable request per login. Keep only identifiers and progress for audit and recovery.
const schema = new Schema({
  _id: { type: Schema.Types.ObjectId, required: true },
  athlete: { type: Schema.Types.ObjectId, required: true },
  requestedBy: { type: Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ['queued', 'processing', 'pending', 'failed', 'complete'], required: true },
  message: String,
  leaseUntil: Date,
  lease: Schema.Types.ObjectId,
  finishedAt: Date,
  // Earlier balances may predate the credit ledger. Keep the closing amount without vault credentials.
  closingBalances: { type: [new Schema({ billingAccountId: Schema.Types.ObjectId, credits: Number }, { _id: false })], default: undefined },
}, { timestamps: true });
schema.index({ status: 1, updatedAt: 1 });
export const AccountRemoval = mongoose.model('AccountRemoval', schema);

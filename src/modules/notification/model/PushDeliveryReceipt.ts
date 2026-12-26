import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  key: { type: String, required: true, unique: true },
  createdAt: { type: Date, default: Date.now, expires: 7 * 24 * 60 * 60 },
});
export const PushDeliveryReceipt = mongoose.model('PushDeliveryReceipt', schema);

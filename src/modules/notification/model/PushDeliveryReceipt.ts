import mongoose, { Schema } from 'mongoose';

export const PUSH_RECEIPT_TTL_SECONDS = 7 * 24 * 60 * 60;

const schema = new Schema({
  key: { type: String, required: true, unique: true },
  // Only the authenticated owner may acknowledge the linked inbox item.
  bell: {
    type: new Schema({
      userId: { type: Schema.Types.ObjectId, required: true },
      profileId: { type: Schema.Types.ObjectId, required: true },
      notificationId: { type: Schema.Types.ObjectId, required: true },
    }, { _id: false }),
    select: false,
  },
  // Announcements have no separate detail page when the bell is muted.
  // Keep the signed-in copy for the lifetime of this delivery receipt only.
  announcement: {
    type: new Schema({
      userId: { type: Schema.Types.ObjectId, required: true },
      profileId: { type: Schema.Types.ObjectId, required: true },
      title: String,
      message: String,
    }, { _id: false }),
    select: false,
  },
  createdAt: { type: Date, default: Date.now, expires: PUSH_RECEIPT_TTL_SECONDS },
});
export const PushDeliveryReceipt = mongoose.model('PushDeliveryReceipt', schema);

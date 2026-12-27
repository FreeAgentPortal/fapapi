import mongoose, { Schema } from 'mongoose';

// Keyed by the authenticated user. Account form saves replace notificationSettings,
// so channel choices live separately and only explicit overrides need storage.
const schema = new Schema({
  _id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  choices: { type: Map, of: Boolean, required: true },
}, { timestamps: true, versionKey: false });

export const NotificationPreferences = mongoose.model('NotificationPreferences', schema);

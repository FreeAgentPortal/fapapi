import mongoose, { Schema, Model, ObjectId } from 'mongoose';
import { allowsNotification } from '../services/NotificationPreferences.service';

export interface NotificationType extends mongoose.Document {
  userTo: ObjectId;
  userFrom: ObjectId;
  message: string;
  description: string;
  notificationType: string;
  opened: boolean;
  reminderOnly?: boolean;
  entityId: ObjectId;
  appealActionId?: ObjectId;
  dedupeKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

interface NotificationAttributes extends NotificationType {
  // Define any additional fields or methods for the document
}

interface NotificationModel extends Model<NotificationAttributes> {
  insertNotification: (
    userTo: mongoose.Types.ObjectId | string,
    userFrom: mongoose.Types.ObjectId | string | null | undefined,
    description: string,
    message: string,
    notificationType: string,
    entityId?: mongoose.Types.ObjectId | string,
    dedupeKey?: string
  ) => Promise<NotificationAttributes | null>;
}

const NotificationSchema = new Schema<NotificationAttributes>(
  {
    userTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    userFrom: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    message: String,
    description: String,
    notificationType: String,
    reminderOnly: { type: Boolean, immutable: true },
    opened: {
      type: Boolean,
      default: false,
    },
    entityId: mongoose.Schema.Types.ObjectId,
    appealActionId: { type: mongoose.Schema.Types.ObjectId, immutable: true },
    dedupeKey: { type: String, trim: true },
  },
  {
    timestamps: true,
  }
);

// Define the static method
NotificationSchema.statics.insertNotification = async function (
  userTo,
  userFrom,
  description,
  message,
  notificationType,
  entityId,
  dedupeKey
) {
  if (!await allowsNotification(String(userTo), notificationType, 'bell')) {
    // Two schedulers use recent records to throttle email/SMS. Keep a content-free
    // timestamp for those checks, excluded from bell results and unread counts.
    if (notificationType === 'message' || notificationType === 'profile.completion') {
      return this.create({ userTo, notificationType, entityId, reminderOnly: true, opened: true });
    }
    return null;
  }

  if (dedupeKey) {
    return await this.findOneAndUpdate(
      { dedupeKey },
      {
        $setOnInsert: {
          userTo,
          userFrom,
          description,
          message,
          notificationType,
          entityId,
          dedupeKey,
          opened: false,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }

  const notification = new this({
    userTo,
    userFrom,
    description,
    message,
    notificationType,
    entityId,
  });

  await this.deleteOne({
    userTo,
    userFrom,
    description,
    message,
    notificationType,
    entityId,
  }).catch((err: any) => console.error(err));

  return await notification.save().catch((err: any) => console.error(err));
};

// Add indexes for performance
// Index TTL for automatic removal of old notifications > 60 days old
NotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 60 }); // 60 days
NotificationSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });



// Export the model with proper typing
const Notification = mongoose.model<NotificationAttributes, NotificationModel>(
  'Notification',
  NotificationSchema
);

export default Notification;

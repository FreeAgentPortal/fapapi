import mongoose, { Schema, Types } from 'mongoose';

export interface PushDeviceRecord {
  userId: Types.ObjectId;
  profileId: Types.ObjectId;
  portal: 'athlete' | 'team' | 'agent' | 'scout' | 'professional' | 'admin';
  installationId: string;
  slot: number;
  endpointHash: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime: number | null;
  deviceName: string;
  lastSeenAt: Date;
  lastTestAt?: Date;
  createdAt: Date;
}

const keySchema = new Schema({ p256dh: { type: String, required: true }, auth: { type: String, required: true } }, { _id: false });
const schema = new Schema<PushDeviceRecord>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  profileId: { type: Schema.Types.ObjectId, required: true },
  portal: { type: String, required: true, enum: ['athlete', 'team', 'agent', 'scout', 'professional', 'admin'] },
  installationId: { type: String, required: true },
  slot: { type: Number, required: true, min: 0, max: 11 },
  endpointHash: { type: String, required: true, unique: true },
  endpoint: { type: String, required: true, select: false },
  keys: {
    type: keySchema,
    required: true,
    select: false,
  },
  expirationTime: { type: Number, default: null },
  deviceName: { type: String, required: true },
  lastSeenAt: { type: Date, required: true },
  lastTestAt: Date,
}, { timestamps: true });
schema.index({ userId: 1, portal: 1, installationId: 1 }, { unique: true });
schema.index({ userId: 1, slot: 1 }, { unique: true });

export const PushDevice = mongoose.model<PushDeviceRecord>('PushDevice', schema);

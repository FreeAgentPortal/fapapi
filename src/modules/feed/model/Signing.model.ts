import mongoose, { Schema, Document } from 'mongoose';

export const signingStatuses = ['pending', 'approved', 'rejected'] as const;
export type SigningStatus = typeof signingStatuses[number];

export interface ISigning extends Document {
  athlete: mongoose.Types.ObjectId;
  team: mongoose.Types.ObjectId;
  signedDate: Date;
  status: SigningStatus;
  submittedByRole: 'athlete' | 'team' | 'admin';
  submittedBy?: mongoose.Types.ObjectId;
  admin?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  notes?: string;
  announcement?: string;
  socialPosted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const SigningSchema = new Schema<ISigning>(
  {
    athlete: {
      type: Schema.Types.ObjectId,
      ref: 'AthleteProfile',
      required: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: 'TeamProfile',
      required: true,
    },
    signedDate: {
      type: Date,
      required: true,
    },
    status: { type: String, enum: signingStatuses, required: true, default: 'pending' },
    submittedByRole: { type: String, enum: ['athlete', 'team', 'admin'], required: true },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    admin: { type: Schema.Types.ObjectId, ref: 'Admin' },
    reviewedAt: Date,
    announcement: { type: String, trim: true, maxlength: 3000 },
    socialPosted: { type: Boolean, default: false },
    notes: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index to prevent duplicate signings
SigningSchema.index({ athlete: 1, team: 1, signedDate: 1 }, { unique: true });
SigningSchema.index({ status: 1, createdAt: -1 });
SigningSchema.index({ team: 1, submittedByRole: 1, createdAt: -1 });
SigningSchema.index({ athlete: 1, submittedByRole: 1, createdAt: -1 });

export const SigningModel = mongoose.model<ISigning>('Signing', SigningSchema);

import mongoose, { Schema } from 'mongoose';

// One job per uploaded asset version, even when the thumbnail and image are identical.
const cleanup = new Schema({
  _id: { type: String, required: true },
  cloud: { type: String, required: true },
  publicId: { type: String, required: true },
  resourceType: { type: String, enum: ['image', 'video'], required: true },
  version: { type: Number, required: true },
  due: { type: Date, index: true },
  lease: Schema.Types.ObjectId,
  attempts: { type: Number, default: 0 },
}, { collection: 'post_media_cleanup', versionKey: false });

export const PostMediaCleanup = mongoose.model('PostMediaCleanup', cleanup);

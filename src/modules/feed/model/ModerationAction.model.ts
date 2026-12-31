import mongoose, { Schema } from 'mongoose';

const appeal = new Schema({
  message: { type: String, required: true, maxlength: 1500 },
  submittedAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'accepted', 'denied', 'superseded'], required: true },
  reviewedAt: Date,
  reviewedBy: Schema.Types.ObjectId,
  reviewerName: String,
  reply: { type: String, maxlength: 500 },
}, { _id: false });

// An admin-only audit trail. Never copy post bodies, media or reporter details into it.
const schema = new Schema({
  postId: { type: Schema.Types.ObjectId, required: true },
  commentId: Schema.Types.ObjectId,
  action: { type: String, enum: ['auto-hidden', 'removed', 'limited', 'clean', 'none', 'delete'], required: true },
  previousStatus: String,
  authorId: Schema.Types.ObjectId,
  appealable: Boolean,
  appeal,
  moderatorId: Schema.Types.ObjectId,
  moderatorName: String,
  reportIds: [Schema.Types.ObjectId],
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

schema.index({ postId: 1, createdAt: -1, _id: -1 });
schema.index({ authorId: 1, createdAt: -1, _id: -1 });
schema.index({ 'appeal.status': 1, 'appeal.submittedAt': 1, _id: 1 });
schema.index({ commentId: 1, appealable: 1 });
export const ModerationAction = mongoose.models.ModerationAction || mongoose.model('ModerationAction', schema);

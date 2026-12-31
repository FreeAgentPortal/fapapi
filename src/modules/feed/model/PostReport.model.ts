import mongoose, { Schema } from 'mongoose';

export const reportReasons = ['Spam or scam', 'Harassment or bullying', 'Hate speech', 'Violence or threats',
  'Inappropriate content', 'Impersonation', 'Harmful content', 'Pretending to be someone else', 'Other'];

const fields = {
  reporterId: { type: Schema.Types.ObjectId, required: true },
  reason: { type: String, required: true, enum: reportReasons },
  details: { type: String, trim: true, maxlength: 500 },
  reviewedAt: { type: Date, default: null },
  reviewedBy: Schema.Types.ObjectId,
};
const options = { timestamps: { createdAt: true, updatedAt: false }, versionKey: false } as const;
const PostReportSchema = new Schema({ postId: { type: Schema.Types.ObjectId, required: true }, ...fields }, options);
const CommentReportSchema = new Schema({ commentId: { type: Schema.Types.ObjectId, required: true }, ...fields }, options);

PostReportSchema.index({ postId: 1, reporterId: 1 }, { unique: true, partialFilterExpression: { reviewedAt: null } });
PostReportSchema.index({ postId: 1, reviewedAt: 1, createdAt: 1, _id: 1 });

export const PostReportModel = mongoose.models.PostReport || mongoose.model('PostReport', PostReportSchema);

CommentReportSchema.index({ commentId: 1, reporterId: 1 }, { unique: true, partialFilterExpression: { reviewedAt: null } });
CommentReportSchema.index({ commentId: 1, reviewedAt: 1, createdAt: 1, _id: 1 });
export const CommentReportModel = mongoose.models.CommentReport || mongoose.model('CommentReport', CommentReportSchema);

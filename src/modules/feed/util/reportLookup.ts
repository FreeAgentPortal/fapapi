import type { PipelineStage } from 'mongoose';
import { CommentReportModel, PostReportModel } from '../model/PostReport.model';
import { reviewBatchSize } from './moderationPolicy';

export function reportLookup(comment: boolean, history = false): PipelineStage.Lookup {
  return { $lookup: {
    from: (comment ? CommentReportModel : PostReportModel).collection.name,
    localField: history ? 'reportIds' : '_id',
    foreignField: history ? '_id' : comment ? 'commentId' : 'postId',
    as: comment ? 'commentReports' : 'postReports',
    pipeline: [
      { $match: history ? {} : { reviewedAt: null } },
      { $sort: { createdAt: 1, _id: 1 } },
      { $limit: reviewBatchSize },
      { $project: { reason: 1, details: 1, createdAt: 1 } },
    ],
  } };
}

export function originalReports(): PipelineStage[] {
  return [
    reportLookup(false, true), reportLookup(true, true),
    { $set: { reports: { $cond: ['$commentId', '$commentReports', '$postReports'] } } },
    { $unset: ['postReports', 'commentReports', 'reportIds'] },
  ];
}

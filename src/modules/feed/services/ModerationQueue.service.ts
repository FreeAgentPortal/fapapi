import mongoose, { isObjectIdOrHexString, Types } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { ActivityModel } from '../model/Activity.model';
import { PostModel } from '../model/Post.model';
import { ModerationAction } from '../model/ModerationAction.model';
import { postCollection } from '../util/postVisibility';
import { PostCommentModel } from '../model/PostInteraction.model';
import { originalReports, reportLookup } from '../util/reportLookup';
import { reportPolicy, reviewBatchSize } from '../util/moderationPolicy';

const awaitingReview = { pendingReportCount: { $gt: 0 } };

export async function countAwaitingReview() {
  const [posts, comments, appeals] = await Promise.all([
    PostModel.countDocuments(awaitingReview),
    PostCommentModel.countDocuments({ ...awaitingReview, isDeleted: false }),
    ModerationAction.countDocuments({ 'appeal.status': 'pending' }),
  ]);
  return { pending: posts + comments + appeals, posts, comments, appeals };
}

const postFields = { body: 1, media: 1, profile: 1, authorId: 1, createdAt: 1, 'moderation.status': 1,
  visibility: 1, isDeleted: 1, pendingReportCount: 1, reportEscalation: 1 };

export async function listPosts(page: number, status: string, search: string, kind: string) {
  const limit = 20;
  const posts: Record<string, unknown> = {};
  const comments: Record<string, unknown> = { isDeleted: false };
  if (!['all', 'post', 'comment'].includes(kind)) throw new ErrorUtil('Invalid content type.', 400);
  if (status === 'reported') {
    Object.assign(posts, awaitingReview);
    Object.assign(comments, awaitingReview);
  } else if (status === 'limited' || status === 'removed') {
    posts['moderation.status'] = status;
    comments['moderation.status'] = status === 'removed' ? { $in: ['removed', 'flagged'] } : status;
  } else if (status !== 'all') throw new ErrorUtil('Invalid moderation filter.', 400);

  if (search) {
    const literal = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches: object[] = [{ body: { $regex: literal, $options: 'i' } }];
    const commentMatches: object[] = [{ content: { $regex: literal, $options: 'i' } }, { authorName: { $regex: literal, $options: 'i' } }];
    if (isObjectIdOrHexString(search)) {
      const activity = await ActivityModel.findOne({ _id: search, 'object.collection': postCollection }).select('object');
      const id = new Types.ObjectId(search);
      const activities = await ActivityModel.distinct('_id', { 'object.collection': postCollection, 'object.id': String(id) });
      commentMatches.push({ _id: id }, { postId: { $in: [id, ...activities] } }, { 'profile.id': id }, { userId: id });
      matches.push({ _id: id }, { activityIds: id }, { 'profile.id': id }, { userId: search });
      if (isObjectIdOrHexString(activity?.object.id)) matches.push({ _id: new Types.ObjectId(activity.object.id) });
    }
    posts.$or = matches;
    comments.$or = commentMatches;
  }

  const sort: Record<string, 1 | -1> = status === 'reported'
    ? { reportEscalation: -1, pendingReportCount: -1, createdAt: -1, _id: -1 }
    : { createdAt: -1, _id: -1 };
  const commentStages = [
    { $match: comments }, { $sort: sort }, { $limit: page * limit },
    { $project: { kind: { $literal: 'comment' }, body: '$content', profile: { fullName: '$authorName', type: '$profile.type' },
      createdAt: 1, 'moderation.status': 1, pendingReportCount: 1, reportEscalation: 1, activityId: '$postId' } },
  ];
  const pipeline: mongoose.PipelineStage[] = kind === 'comment' ? commentStages : [
    { $match: posts }, { $sort: sort }, { $limit: page * limit },
    { $project: { ...postFields, kind: { $literal: 'post' } } },
  ];
  if (kind === 'all') pipeline.push({ $unionWith: { coll: PostCommentModel.collection.name, pipeline: commentStages } }, { $sort: sort });
  pipeline.push({ $skip: (page - 1) * limit }, { $limit: limit },
    reportLookup(false), reportLookup(true),
    { $set: { reports: { $cond: [{ $eq: ['$kind', 'comment'] }, '$commentReports', '$postReports'] } } },
    { $unset: ['commentReports', 'postReports'] });
  if (kind !== 'post') pipeline.push(
    { $lookup: { from: ActivityModel.collection.name, localField: 'activityId', foreignField: '_id', as: 'activity',
      pipeline: [{ $project: { object: 1 } }] } },
    { $set: { parentId: { $convert: { input: { $first: '$activity.object.id' }, to: 'objectId', onError: null, onNull: '$activityId' } } } },
    { $lookup: { from: PostModel.collection.name, localField: 'parentId', foreignField: '_id', as: 'parent',
      pipeline: [{ $project: { body: 1 } }] } },
    { $set: { parent: { $first: '$parent' } } }, { $unset: ['activity', 'parentId'] });
  const [entries, postCount, commentCount] = await Promise.all([
    (kind === 'comment' ? PostCommentModel : PostModel).aggregate(pipeline),
    kind === 'comment' ? 0 : PostModel.countDocuments(posts),
    kind === 'post' ? 0 : PostCommentModel.countDocuments(comments),
  ]);
  const totalCount = postCount + commentCount;
  return { posts: entries, metadata: { page, pages: Math.ceil(totalCount / limit), totalCount, reportPolicy } };
}

export async function moderationHistory(id: string, page: number) {
  if (!isObjectIdOrHexString(id) || !Number.isSafeInteger(page) || page < 1) throw new ErrorUtil('Invalid post or page.', 400);
  const limit = 20;
  const postId = new Types.ObjectId(id);
  const [[post], actions, total] = await Promise.all([
    PostModel.aggregate([
      { $match: { _id: postId } }, { $project: postFields }, reportLookup(false),
      { $set: { kind: 'post', reports: '$postReports' } }, { $unset: 'postReports' },
    ]),
    ModerationAction.aggregate([
      { $match: { postId } }, { $sort: { createdAt: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit },
      ...originalReports(), { $unset: ['authorId', 'appealable'] },
    ]),
    ModerationAction.countDocuments({ postId }),
  ]);
  if (!post && !total) throw new ErrorUtil('Post unavailable.', 404);
  return { post: post ?? null, actions, pages: Math.ceil(total / limit) };
}

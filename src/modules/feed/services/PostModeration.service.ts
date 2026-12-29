import mongoose, { isObjectIdOrHexString } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import AdminModel from '../../profiles/admin/model/AdminModel';
import Notification from '../../notification/model/Notification';
import { ActivityModel } from '../model/Activity.model';
import { PostModel } from '../model/Post.model';
import { PostCommentModel, PostReactionModel, PostShareModel, PostViewModel } from '../model/PostInteraction.model';
import { postCollection } from '../util/postVisibility';
import { queuePostMedia } from './PostMediaCleanup.service';

type Permission = 'content.moderate' | 'content.delete';

export async function canManagePosts(userId: string, permissions: Permission[]) {
  return !!userId && !!await AdminModel.exists({
    user: userId,
    $or: [{ roles: 'admin' }, { permissions: { $in: ['*', 'admin', ...permissions] } }],
  });
}

export async function listPosts(page: number, status: string, search: string) {
  const limit = 20;
  const filter: Record<string, unknown> = {};
  if (status === 'limited' || status === 'removed') filter['moderation.status'] = status;
  else if (status !== 'all') throw new ErrorUtil('Invalid moderation filter.', 400);

  if (search) {
    const literal = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches: object[] = [{ body: { $regex: literal, $options: 'i' } }];
    if (isObjectIdOrHexString(search)) {
      const activity = await ActivityModel.findOne({ _id: search, 'object.collection': postCollection }).select('object');
      matches.push({ _id: search }, { activityIds: search }, { 'profile.id': search }, { userId: search });
      if (isObjectIdOrHexString(activity?.object.id)) matches.push({ _id: activity.object.id });
    }
    filter.$or = matches;
  }

  const [posts, totalCount] = await Promise.all([
    PostModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)
      .select('body media profile authorId createdAt moderation.status visibility isDeleted').lean(),
    PostModel.countDocuments(filter),
  ]);
  return { posts, metadata: { page, pages: Math.ceil(totalCount / limit), totalCount } };
}

export async function moderatePost(id: string, status: unknown) {
  if (!isObjectIdOrHexString(id) || typeof status !== 'string' || !['clean', 'limited', 'removed'].includes(status)) {
    throw new ErrorUtil('Invalid post or moderation action.', 400);
  }
  const result = await PostModel.updateOne({ _id: id, isDeleted: { $ne: true } }, {
    $set: { 'moderation.status': status, 'moderation.updatedAt': new Date() },
  }, { runValidators: true, timestamps: false });
  if (!result.matchedCount) throw new ErrorUtil('Post unavailable.', 404);
}

// Both activity IDs (current clients) and post IDs (legacy records) can own
// interactions. Never follow a client-supplied repostId to delete another post.
export async function deletePost(id: string, scope: object) {
  if (!isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid post ID.', 400);
  await mongoose.connection.transaction(async session => {
    const post = await PostModel.findOneAndDelete({ _id: id, ...scope }, { session }).select('+activityIds');
    if (!post) throw new ErrorUtil('Post unavailable.', 404);
    await queuePostMedia(post, session);
    const references = { 'object.collection': postCollection, 'object.id': new RegExp('^' + post._id + '$', 'i') };
    const activities = await ActivityModel.distinct('_id', references).session(session);
    const ids = { $in: [post._id, ...activities, ...(post.activityIds ?? [])] };
    await PostCommentModel.deleteMany({ postId: ids }, { session });
    await PostReactionModel.deleteMany({ postId: ids }, { session });
    await PostViewModel.deleteMany({ postId: ids }, { session });
    await PostShareModel.deleteMany({ $or: [{ postId: ids }, { repostId: ids }] }, { session });
    await Notification.deleteMany({ entityId: ids, notificationType: { $in: ['post.comment', 'post.reaction'] } }, { session });
    await ActivityModel.deleteMany(references, { session });
  });
}

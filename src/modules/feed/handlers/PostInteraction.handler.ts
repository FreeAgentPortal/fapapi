// handlers/PostInteraction.handler.ts
import mongoose from 'mongoose';
import { PostModel } from '../model/Post.model';
import { PostReactionModel, PostViewModel, PostShareModel } from '../model/PostInteraction.model';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { visiblePost } from '../util/postVisibility';

export class PostInteractionHandler {
  // Write to the canonical post in the interaction transaction so a racing
  // takedown conflicts instead of leaving a new orphan interaction.
  private async increment(postId: string, field: string, session: mongoose.ClientSession, sourceId?: string) {
    const change = { $inc: { ['counts.' + field]: 1 } };
    if (!sourceId) return PostModel.findByIdAndUpdate(postId, change, { session });
    const result = await PostModel.updateOne(
      { _id: sourceId, ...visiblePost(false) },
      { ...change, $addToSet: { activityIds: postId } }, { session, timestamps: false }
    );
    if (!result.matchedCount) throw new ErrorUtil('Post unavailable.', 404);
  }

  /**
   * Add or update a reaction to a post
   * Returns true if it's a new reaction, false if updated existing
   */
  async addReaction(postId: string, userId: string, reactionType: 'like' | 'love' | 'fire' | 'clap' | 'trophy' = 'like', sourceId?: string): Promise<{ isNew: boolean; reaction: any }> {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      // Upsert the reaction (update if exists, insert if new)
      const result = await PostReactionModel.findOneAndUpdate(
        { postId: new mongoose.Types.ObjectId(postId), userId: new mongoose.Types.ObjectId(userId) },
        { reactionType },
        { upsert: true, new: true, includeResultMetadata: true, session }
      );

      const isNew = Boolean(result.lastErrorObject?.upserted);

      // If it's a new reaction, increment the counter
      if (isNew) {
        await this.increment(postId, 'reactions', session, sourceId);
      }

      await session.commitTransaction();
      return { isNew, reaction: result.value };
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  /**
   * Remove a reaction from a post
   */
  async removeReaction(postId: string, userId: string, sourceId?: string): Promise<boolean> {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const reaction = await PostReactionModel.findOneAndDelete({ postId: new mongoose.Types.ObjectId(postId), userId: new mongoose.Types.ObjectId(userId) }, { session });

      if (reaction) {
        await PostModel.updateOne({ _id: sourceId ?? postId, 'counts.reactions': { $gt: 0 } }, { $inc: { 'counts.reactions': -1 } }, { session, timestamps: false });
      }

      await session.commitTransaction();
      return !!reaction;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  /**
   * Check if a user has reacted to a post
   */
  async hasUserReacted(postId: string, userId: string): Promise<string | null> {
    const reaction = await PostReactionModel.findOne({
      postId: new mongoose.Types.ObjectId(postId),
      userId: new mongoose.Types.ObjectId(userId),
    }).lean();

    return reaction ? (reaction as any).reactionType : null;
  }

  /**
   * Record a view (idempotent - only counts unique views)
   */
  async recordView(postId: string, userId: string, viewDurationMs: number = 0, sourceId?: string): Promise<boolean> {
    await PostViewModel.init();
    const session = await mongoose.startSession();

    try {
      return await session.withTransaction(async () => {
        const result = await PostViewModel.updateOne(
          { postId: new mongoose.Types.ObjectId(postId), userId: new mongoose.Types.ObjectId(userId) },
          { $set: { viewDurationMs }, $setOnInsert: { createdAt: new Date() } },
          { upsert: true, session }
        );
        const isNew = result.upsertedCount === 1;
        if (isNew) {
          await this.increment(postId, 'views', session, sourceId);
        }
        return isNew;
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } catch (error: any) {
      // A racing first insert can lose to the unique viewer/post index.
      if (error.code === 11000) return false;
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Record a share
   */
  async recordShare(postId: string, userId: string, shareType: 'repost' | 'link' | 'external' = 'link', repostId?: string, sourceId?: string): Promise<any> {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const share = await PostShareModel.create(
        [
          {
            postId: new mongoose.Types.ObjectId(postId),
            userId: new mongoose.Types.ObjectId(userId),
            shareType,
            ...(repostId && { repostId: new mongoose.Types.ObjectId(repostId) }),
          },
        ],
        { session }
      );

      await this.increment(postId, 'shares', session, sourceId);

      await session.commitTransaction();
      return share[0];
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  /**
   * Get reactions for a post (paginated)
   */
  async getPostReactions(postId: string, limit: number = 50, skip: number = 0) {
    return await PostReactionModel.find({ postId: new mongoose.Types.ObjectId(postId) })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
  }

  /**
   * Get reaction breakdown by type
   */
  async getReactionBreakdown(postId: string): Promise<Record<string, number>> {
    const breakdown = await PostReactionModel.aggregate([{ $match: { postId: new mongoose.Types.ObjectId(postId) } }, { $group: { _id: '$reactionType', count: { $sum: 1 } } }]);

    return breakdown.reduce((acc, item) => {
      acc[item._id] = item.count;
      return acc;
    }, {} as Record<string, number>);
  }
}

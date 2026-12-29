import { PipelineStage } from 'mongoose';
import { PostModel } from '../model/Post.model';

export const postCollection = /^posts?$/i;

// Limited posts remain accessible through a direct link, never through discovery.
export function visiblePost(discovery: boolean) {
  return {
    visibility: 'public',
    isDeleted: { $ne: true },
    'moderation.status': { $nin: discovery ? ['removed', 'limited'] : ['removed'] },
  };
}

// Filter the underlying post before counting or paginating. Activity summaries
// and thumbnails may still contain content even when the source is unavailable.
export function visibleActivityStages(discovery: boolean): PipelineStage[] {
  return [
    { $match: { visibility: 'public' } },
    { $set: { postRef: { $cond: [
      { $regexMatch: { input: { $ifNull: ['$object.collection', ''] }, regex: postCollection } },
      { $convert: { input: '$object.id', to: 'objectId', onError: null, onNull: null } },
      null,
    ] } } },
    { $lookup: {
      from: PostModel.collection.name, localField: 'postRef', foreignField: '_id',
      pipeline: [{ $match: visiblePost(discovery) }, { $project: { _id: 1 } }], as: 'visibleSource',
    } },
    { $match: { $or: [{ 'object.collection': { $not: postCollection } }, { 'visibleSource.0': { $exists: true } }] } },
    { $unset: ['postRef', 'visibleSource'] },
  ];
}

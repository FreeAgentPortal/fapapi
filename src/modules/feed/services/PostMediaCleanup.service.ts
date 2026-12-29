import { ClientSession, isObjectIdOrHexString, Types } from 'mongoose';
import logger from '../../../utils/logger';
import User from '../../auth/model/User';
import { Media } from '../model/Post.model';
import { PostMediaCleanup } from '../model/PostMediaCleanup.model';
import { attachedUploads, currentUpload, destroyUpload } from '../util/postMedia';
import { withMediaReferences } from './PostMediaReferences';

const minute = 60_000;

// Only the uploader's post can authorize disposal. A subsequent deletion by
// another author can wake that request, never authorize one on its own.
export async function queuePostMedia(post: { userId: string; media?: Media[] }, session: ClientSession) {
  const uploads = attachedUploads(post.media);
  if (!uploads.size) return;
  const user = isObjectIdOrHexString(post.userId)
    ? await User.findById(post.userId).select('+accessKey').session(session).lean() : null;
  const key = user?.accessKey;
  const trusted = key && /^[a-z0-9_-]+$/i.test(key) && key.endsWith('-' + String(user._id).slice(-6))
    && !await User.exists({ accessKey: key, _id: { $ne: user._id } }).session(session);

  for (const [_id, asset] of uploads) {
    if (process.env.CLOUDINARY_CLOUD_NAME && asset.cloud !== process.env.CLOUDINARY_CLOUD_NAME) continue;
    const owned = !!trusted && asset.publicId.startsWith('users/' + key + '/uploads/');
    await PostMediaCleanup.updateOne({ _id }, {
      ...(owned && { $setOnInsert: asset }),
      $set: { due: new Date(), attempts: 0 }, $unset: { lease: 1 },
    }, { upsert: owned, session });
  }
}

export async function cleanPostMedia() {
  const now = new Date();
  const due = { $lte: now };
  const batch = await PostMediaCleanup.find({ due }).sort({ due: 1 }).limit(30).select('_id').lean();
  const ids = batch.map(row => row._id);
  if (!ids.length) return;

  // Multiple API workers run the scheduler. Lease a batch and reclaim it
  // automatically if a worker stops before finishing.
  if (await PostMediaCleanup.exists({ due: { $gt: now }, lease: { $exists: true } })) return;
  const lease = new Types.ObjectId();
  const expires = new Date(Date.now() + 15 * minute);
  await PostMediaCleanup.updateMany({ _id: { $in: ids }, due }, { $set: { lease, due: expires } });
  const jobs = await PostMediaCleanup.find({ _id: { $in: ids }, lease }).lean();
  if (!jobs.length) return;
  await withMediaReferences(jobs.map(job => job.publicId), async isUsed => {
    for (const job of jobs) {
      const filter = { _id: job._id, lease };
      if (Date.now() >= expires.getTime()) return;
      try {
        const keep = async () => {
          // Retain the uploader's authorization in case another post still
          // uses this file and is deleted later. No repeated background scans.
          await PostMediaCleanup.updateOne(filter, { $unset: { due: 1, lease: 1 } });
        };
        if (await isUsed(job.publicId)) {
          await keep();
          continue;
        }
        if (await currentUpload(job)) {
          if (!await PostMediaCleanup.exists(filter)) continue;
          if (await isUsed(job.publicId)) {
            await keep();
            continue;
          }
          if (Date.now() >= expires.getTime()) return;
          await destroyUpload(job);
        }
        await PostMediaCleanup.deleteOne(filter);
      } catch {
        const delay = Math.min(2 ** job.attempts, 360) * minute;
        await PostMediaCleanup.updateOne(filter, {
          $set: { due: new Date(Date.now() + delay) }, $unset: { lease: 1 }, $inc: { attempts: 1 },
        });
        logger.warn({ attempt: job.attempts + 1 }, '[PostMedia] Cleanup deferred; will retry.');
      }
    }
  });
}

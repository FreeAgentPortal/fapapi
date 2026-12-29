import User from '../../auth/model/User';
import type { Media } from '../../feed/model/Post.model';
import { CloudinaryHandler } from '../../upload/handlers/CloudinaryHandler';
import { McpError } from '../util/McpError';
import { photoLimit, PostAttachments, youtubeMedia } from '../util/postMedia';
import { postPhoto } from '../util/postPhoto';
import { requireAccess } from './permissions';

/** Prepare photos outside the retryable database transaction. Only CDN URLs reach the post. */
export async function stageAttachments(ownerId: string, input: PostAttachments) {
  const sources = [
    ...(input.media ?? []),
    ...(input.photos ?? []).map((file) => ({ kind: 'image' as const, url: file.download_url })),
  ];
  const videos = sources.map((item) => item.kind === 'video' ? youtubeMedia(new URL(item.url)) : undefined);
  const inlineBytes = sources.reduce((n, item) => n + ('base64' in item ? Buffer.byteLength(item.base64, 'base64') : 0), 0);
  if (inlineBytes > photoLimit) throw new McpError('validation', 'Inline photos must total at most 10 MiB.');

  const media: Media[] = [];
  if (videos.every((item) => item !== undefined)) return { media: videos, discard: async () => {} };
  const owner = await User.findById(ownerId).select('+accessKey').lean();
  const key = owner?.accessKey;
  requireAccess(key && /^[a-z0-9_-]+$/i.test(key), 'No upload folder is available for this account.');
  const storage = new CloudinaryHandler();
  const uploads: string[] = [];
  const discard = async () => {
    const results = await Promise.allSettled(uploads.map((id) => storage.deleteFile(id)));
    if (results.some((result) => result.status === 'rejected'))
      console.warn('MCP could not clean up all unpublished post photos.');
  };
  try {
    for (const [index, source] of sources.entries()) {
      if (videos[index]) {
        media.push(videos[index]);
        continue;
      }
      const photo = await postPhoto(source);
      const uploaded = await storage.uploadFile(photo.data, 'photo.' + photo.format, 'users/' + key + '/uploads');
      uploads.push(uploaded.public_id);
      if (uploaded.resource_type !== 'image' || !uploaded.secure_url.startsWith('https://')) throw new Error();
      media.push({
        kind: 'image',
        url: uploaded.secure_url,
        thumbUrl: uploaded.secure_url,
        width: photo.width,
        height: photo.height,
      });
    }
    return { media, discard };
  } catch (error) {
    await discard();
    if (error instanceof McpError) throw error;
    throw new McpError('unavailable', 'Photo upload failed. No post was published.', 503);
  }
}

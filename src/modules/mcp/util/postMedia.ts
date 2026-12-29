import { McpError } from './McpError';
import type { Media } from '../../feed/model/Post.model';
import { z } from 'zod';

export const photoLimit = 10 * 1024 * 1024;
export const mediaLimit = 10;
export const isPublish = (key: string) => key === 'athlete.publish' || key === 'admin.publish';
export const publishHelp = 'Public post with text, JPG/PNG photos or YouTube videos. Show the exact caption and every attachment together for approval. ' +
  'Use photos for chat files, media for direct HTTPS images, base64 images or YouTube URLs. Up to 10 items. Omit body for media-only posts. Never substitute a text post if an attachment fails.';

const httpsUrl = z.url({ protocol: /^https$/ }).max(4096).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.port;
}, 'Use an HTTPS link without credentials or a custom port.');

export const postAttachments = {
  media: z.array(z.union([
    z.strictObject({ kind: z.enum(['image', 'video']), url: httpsUrl }),
    z.strictObject({
      kind: z.literal('image'),
      base64: z.string().min(4).max(4 * Math.ceil(photoLimit / 3)).describe('Raw JPG or PNG base64. 10 MiB total inline.'),
    }),
  ])).min(1).max(mediaLimit).optional().describe('Ordered photos and YouTube videos. Use a direct image URL, not a web page.'),
  photos: z.array(z.strictObject({
    download_url: httpsUrl,
    file_id: z.string().min(1).max(512),
    mime_type: z.string().max(128).optional(),
    file_name: z.string().max(512).optional(),
  })).min(1).max(mediaLimit).optional().describe('Attached JPG or PNG files, up to 10 MiB each. Appended after media.'),
};
export type PostAttachments = z.infer<z.ZodObject<typeof postAttachments>>;

/** The social board's video viewer expects an embed URL with the video ID as the last path segment. */
export function youtubeMedia(url: URL): Media {
  let id: string | null | undefined;
  if (url.hostname === 'youtu.be') {
    id = url.pathname.slice(1);
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
    id = url.pathname === '/watch'
      ? url.searchParams.get('v')
      : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)\/?$/)?.[1];
  }
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id))
    throw new McpError('validation', 'Provide a YouTube watch, Shorts, live, embed or youtu.be video URL.');
  return {
    kind: 'video',
    url: 'https://www.youtube.com/embed/' + id,
    thumbUrl: 'https://img.youtube.com/vi/' + id + '/hqdefault.jpg',
  };
}

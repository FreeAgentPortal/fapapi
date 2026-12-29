import { v2 as cloudinary } from 'cloudinary';
import { Media } from '../model/Post.model';

export interface PostAsset {
  cloud: string;
  publicId: string;
  resourceType: 'image' | 'video';
  version: number;
}

// Used by the player app's built-in Pro Showcase announcement, outside MongoDB.
const pinned = new Set(['users/Admin-29501/uploads/file_phnumo']);

// Only versioned URLs in our generic uploader's folder can nominate an asset.
// Link previews, bodies, external URLs and other Cloudinary namespaces never do.
function parseUpload(value?: string): PostAsset | undefined {
  if (typeof value !== 'string' || !value.startsWith('https://res.cloudinary.com/')) return;
  try {
    const path = decodeURIComponent(new URL(value).pathname);
    const match = /^\/([\w-]+)\/(image|video)\/upload\/(?:[^/]+\/)*?v([1-9]\d*)\/(users\/[\w-]+\/uploads\/[^/\\?#\x00-\x1f]+)\.[a-z0-9]+$/i.exec(path);
    if (!match || pinned.has(match[4]) || !Number.isSafeInteger(Number(match[3]))) return;
    const [, cloud, kind, version, publicId] = match;
    if (kind !== 'image' && kind !== 'video') return;
    return { cloud, resourceType: kind, version: Number(version), publicId };
  } catch {
    return;
  }
}

export function attachedUploads(media: Media[] = []) {
  const uploads = new Map<string, PostAsset>();
  if (!Array.isArray(media)) return uploads;
  for (const item of media) {
    for (const value of [item?.url, item?.thumbUrl]) {
      const asset = parseUpload(value);
      if (asset) uploads.set([asset.cloud, asset.resourceType, asset.version, asset.publicId].join('/'), asset);
    }
  }
  return uploads;
}

function providerOptions(asset: PostAsset) {
  const { CLOUDINARY_CLOUD_NAME: cloud_name, CLOUDINARY_KEY: api_key, CLOUDINARY_SECRET: api_secret } = process.env;
  if (!cloud_name || !api_key || !api_secret || cloud_name !== asset.cloud) throw new Error('Cloudinary configuration unavailable');
  return { cloud_name, api_key, api_secret, type: 'upload' as const, resource_type: asset.resourceType, timeout: 15000 };
}

// A public ID can be reused by a newer upload. Never delete its replacement.
export async function currentUpload(asset: PostAsset) {
  const options = providerOptions(asset);
  try {
    const record = await cloudinary.api.resource(asset.publicId, options);
    if (!record?.public_id || !record.version) throw new Error('Incomplete asset metadata');
    return record.public_id === asset.publicId && record.resource_type === asset.resourceType
      && record.type === 'upload' && record.version === asset.version;
  } catch (error) {
    if ((error as { http_code?: number })?.http_code === 404) return false;
    throw error;
  }
}

export async function destroyUpload(asset: PostAsset) {
  const result = await cloudinary.uploader.destroy(asset.publicId, { ...providerOptions(asset), invalidate: true });
  if (!['ok', 'not found'].includes(result?.result)) throw new Error('Cloudinary did not confirm deletion');
}

import { Types } from 'mongoose';
import { v2 as cloudinary } from 'cloudinary';
import User from '../../auth/model/User';
import { PortfolioAsset } from '../../scout/models/Portfolio';
import { PortfolioStorageService } from './PortfolioStorage.service';

// Only these controlled messages can reach the admin. Provider errors may contain signed request details.
export class UploadCleanupError extends Error {}

async function cloudinaryRequest<T>(operation: string, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const status = (error as { http_code?: unknown } | null)?.http_code;
    const detail = typeof status === 'number' ? ' (HTTP ' + status + ')' : '';
    throw new UploadCleanupError('Cloudinary ' + operation + ' failed' + detail);
  }
}

export async function removeAthleteUploads(userId: Types.ObjectId, athleteId: Types.ObjectId, key?: string) {
  const storage = new PortfolioStorageService();
  for (const file of await PortfolioAsset.find({ athleteId }).lean()) {
    if (!file.objectKey.startsWith('scout-portfolios/' + athleteId + '/')) throw new UploadCleanupError('Unexpected portfolio owner');
    await cloudinaryRequest('portfolio deletion', () => storage.remove(file.objectKey, file.contentType));
  }

  // Never derive a deletion target from an editable profile or post URL.
  if (!key) return;
  if (!/^[a-z0-9_-]+$/i.test(key) || !key.endsWith('-' + String(userId).slice(-6)) ||
      await User.exists({ accessKey: key, _id: { $ne: userId } })) throw new UploadCleanupError('Ambiguous upload owner');
  const { CLOUDINARY_CLOUD_NAME: cloud_name, CLOUDINARY_KEY: api_key, CLOUDINARY_SECRET: api_secret } = process.env;
  if (!cloud_name || !api_key || !api_secret) throw new UploadCleanupError('Cloudinary configuration is incomplete');
  const prefix = 'users/' + key + '/uploads/';
  for (const resource_type of ['image', 'video', 'raw'] as const) {
    const options = { cloud_name, api_key, api_secret, resource_type, type: 'upload' as const };
    for (;;) {
      const { resources } = await cloudinaryRequest(resource_type + ' listing', () =>
        cloudinary.api.resources({ ...options, prefix, max_results: 100 }));
      if (!resources.length) break;
      const ids = resources.map((item: { public_id: string }) => item.public_id);
      if (!ids.every((id: string) => id.startsWith(prefix))) throw new UploadCleanupError('Unexpected asset key');
      const result = await cloudinaryRequest(resource_type + ' deletion', () =>
        cloudinary.api.delete_resources(ids, { ...options, invalidate: true }));
      if (!ids.every((id: string) => ['deleted', 'not_found'].includes(result.deleted?.[id]))) throw new UploadCleanupError('Cloudinary did not confirm asset deletion');
    }
  }
}

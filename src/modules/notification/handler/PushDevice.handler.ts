import { Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import Notification from '../model/Notification';
import { PUSH_RECEIPT_TTL_SECONDS, PushDeliveryReceipt } from '../model/PushDeliveryReceipt';
import { PushDeviceService } from '../services/PushDevice.service';
import { eligiblePlayerProfile, pushConfig, webPushService } from '../services/WebPush.service';
import { Types } from 'mongoose';
import { ensurePushIndexes } from '../services/pushIndexes';
import logger from '../../../utils/logger';

const devices = new PushDeviceService();

function guarded(fn: (req: AuthenticatedRequest, res: Response) => Promise<unknown>) {
  return asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    try { return await fn(req, res); }
    catch (error) {
      if (error instanceof ErrorUtil) throw error;
      // Database or provider failures may carry subscription data.
      logger.warn('[WebPush] Device operation failed.');
      throw new ErrorUtil('Push notifications are temporarily unavailable.', 503);
    }
  });
}

function actor(req: AuthenticatedRequest) {
  const id = req.user?._id?.toString();
  if (req.imposter || !req.headers.authorization?.startsWith('Bearer ') || !id || !Types.ObjectId.isValid(id)) {
    throw new ErrorUtil('Sign in to manage your own devices.', 403);
  }
  return id;
}

async function eligible(req: AuthenticatedRequest) {
  const id = actor(req);
  const profileId = await eligiblePlayerProfile(id);
  if (!profileId) throw new ErrorUtil('Push is currently available for player accounts.', 403);
  return { userId: id, profileId };
}

export class PushDeviceHandler {
  opened = guarded(async (req: AuthenticatedRequest, res: Response) => {
    const userId = actor(req);
    const id = String(req.params.id);
    const profileId = req.user.profileRefs?.athlete;
    if (!Types.ObjectId.isValid(id)) throw new ErrorUtil('Invalid delivery receipt.', 400);

    const receipt = profileId && await PushDeliveryReceipt.findOne({
      _id: id, 'bell.userId': userId, 'bell.profileId': profileId,
      createdAt: { $gt: new Date(Date.now() - PUSH_RECEIPT_TTL_SECONDS * 1000) },
    }).select('+bell').lean();
    if (receipt && receipt.bell) {
      await Notification.updateOne({
        _id: receipt.bell.notificationId, userTo: userId, opened: false, reminderOnly: { $ne: true },
      }, { $set: { opened: true } });
    }
    // Identical response for replays, expired receipts and other owners.
    return res.status(204).end();
  });

  announcement = guarded(async (req: AuthenticatedRequest, res: Response) => {
    const userId = actor(req);
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw new ErrorUtil('Announcement unavailable.', 404);
    const bell = await Notification.findOne({ _id: id, userTo: userId, notificationType: 'system.alert' })
      .select('description message').lean();
    const payload = bell ? { title: bell.description, message: bell.message } : await webPushService.readAnnouncement(userId, id);
    return res.set('Cache-Control', 'private, no-store').json({ success: true, payload });
  });
  config = guarded(async (req: AuthenticatedRequest, res: Response) => {
    const config = pushConfig();
    const profileId = config ? await eligiblePlayerProfile(actor(req)) : null;
    const enabled = Boolean(config && profileId);
    if (enabled) await ensurePushIndexes();
    return res.json({ success: true, payload: { enabled, publicKey: enabled ? config!.publicKey : null, profileId } });
  });
  list = guarded(async (req: AuthenticatedRequest, res: Response) => {
    return res.json({ success: true, payload: await devices.list(actor(req)) });
  });
  save = guarded(async (req: AuthenticatedRequest, res: Response) => {
    if (!pushConfig()) throw new ErrorUtil('Push notifications are not available yet.', 503);
    const { userId, profileId } = await eligible(req);
    return res.json({ success: true, payload: await devices.save(userId, profileId, req.body) });
  });
  remove = guarded(async (req: AuthenticatedRequest, res: Response) => {
    await devices.remove(actor(req), String(req.params.id));
    return res.json({ success: true });
  });
  removeEndpoint = guarded(async (req: AuthenticatedRequest, res: Response) => {
    await devices.removeEndpoint(actor(req), req.body?.endpoint);
    return res.json({ success: true });
  });
  test = guarded(async (req: AuthenticatedRequest, res: Response) => {
    const { userId, profileId } = await eligible(req);
    return res.json({ success: true, payload: await webPushService.test(userId, profileId, req.body?.deviceId) });
  });
}

import webpush from 'web-push';
import { Types } from 'mongoose';
import { createHash, createECDH } from 'crypto';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import User from '../../auth/model/User';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { PushDevice, PushDeviceRecord } from '../model/PushDevice';
import { PushDeliveryReceipt } from '../model/PushDeliveryReceipt';
import { isAllowedPushEndpoint, MAX_PUSH_DEVICES } from '../utils/pushSubscription';
import logger from '../../../utils/logger';
import { ensurePushIndexes } from './pushIndexes';

type Device = PushDeviceRecord & { _id: Types.ObjectId };
type PushKind = 'message' | 'scout_review' | 'scout_report' | 'account';
type Payload = { title: string; body: string; path: string; tag: string };
const copy: Record<PushKind, string> = {
  message: 'You have a new message. Sign in to read it.',
  scout_review: 'New scouting feedback is available. Sign in to review it.',
  scout_report: 'A scouting report is ready. Sign in to view it.',
  account: 'An account update is available. Sign in to review it.',
};

export function pushConfig() {
  const publicKey = process.env.WEB_PUSH_PUBLIC_KEY;
  const privateKey = process.env.WEB_PUSH_PRIVATE_KEY;
  const subject = process.env.WEB_PUSH_SUBJECT;
  if (process.env.WEB_PUSH_ENABLED !== 'true' || !publicKey || !privateKey || !subject) return null;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (ecdh.getPublicKey().toString('base64url') !== publicKey) return null;
    const url = new URL(subject);
    if (!['mailto:', 'https:'].includes(url.protocol)) return null;
    return { publicKey, privateKey, subject };
  } catch { return null; }
}

export async function eligiblePlayerProfile(userId: string, expectedProfileId?: string): Promise<string | null> {
  if (!Types.ObjectId.isValid(userId)) return null;
  const user = await User.findOne({ _id: userId, isActive: { $ne: false }, pendingRemoval: { $ne: true } }).select('profileRefs').lean();
  const athleteId = user?.profileRefs?.athlete;
  if (!athleteId || !Types.ObjectId.isValid(athleteId) || (expectedProfileId && String(athleteId) !== expectedProfileId)) return null;
  return await AthleteModel.exists({ _id: athleteId, userId, isActive: { $ne: false }, isTestAccount: { $ne: true } }) ? String(athleteId) : null;
}

export class WebPushService {
  private async send(device: Device, payload: Payload): Promise<boolean> {
    const config = pushConfig();
    if (!config || !isAllowedPushEndpoint(device.endpoint)) return false;
    if (device.expirationTime !== null && device.expirationTime <= Date.now()) {
      await PushDevice.deleteOne({ _id: device._id, endpointHash: device.endpointHash });
      return false;
    }
    // A remote device removal may have happened after the fanout query.
    if (!await PushDevice.exists({ _id: device._id, userId: device.userId, portal: device.portal, profileId: device.profileId, endpointHash: device.endpointHash })) return false;
    try {
      await webpush.sendNotification({ endpoint: device.endpoint, keys: device.keys }, JSON.stringify(payload), {
        vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        TTL: 3600, urgency: 'normal', timeout: 10_000,
      });
      return true;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await PushDevice.deleteOne({ _id: device._id, endpointHash: device.endpointHash });
      } else {
        // A response/error may include the private endpoint; never log it.
        logger.warn({ status: status ?? 'unknown' }, '[WebPush] Provider did not accept notification.');
      }
      return false;
    }
  }

  async notifyPlayer(userId: string, kind: PushKind, eventId: string, expectedProfileId?: string) {
    if (!pushConfig() || !eventId || (kind !== 'account' && !expectedProfileId)) return;
    try {
      const profileId = await eligiblePlayerProfile(userId, expectedProfileId);
      if (!profileId) return;
      await ensurePushIndexes();
      const devices = await PushDevice.find({ userId, portal: 'athlete', profileId }).select('+endpoint +keys').sort({ lastSeenAt: -1 }).limit(MAX_PUSH_DEVICES).lean();
      const tag = createHash('sha256').update(kind + ':' + eventId).digest('hex');
      // Atomic receipt per event/device avoids duplicates from repeated event bus delivery.
      // No automatic replay after ambiguous provider acceptance.
      const outcomes = await Promise.allSettled(devices.map(async device => {
        try {
          await PushDeliveryReceipt.create({ key: device._id.toString() + ':' + tag });
        } catch (error) {
          if ((error as { code?: number }).code === 11000) return;
          throw error;
        }
        await this.send(device, { title: 'Free Agent Portal', body: copy[kind], path: kind === 'message' ? '/messages' : kind === 'scout_review' || kind === 'scout_report' ? '/scouting' : '/notifications', tag });
      }));
      if (outcomes.some(result => result.status === 'rejected')) logger.warn('[WebPush] A device delivery failed.');
    } catch {
      logger.warn('[WebPush] Notification delivery unavailable; existing channels are unaffected.');
    }
  }

  async test(userId: string, profileId: string, deviceId: unknown) {
    if (!pushConfig()) throw new ErrorUtil('Push notifications are not available yet.', 503);
    await ensurePushIndexes();
    if (typeof deviceId !== 'string' || !Types.ObjectId.isValid(deviceId)) throw new ErrorUtil('Select a valid device.', 400);
    const owned = await PushDevice.exists({ _id: deviceId, userId, portal: 'athlete', profileId });
    if (!owned) throw new ErrorUtil('Device not found.', 404);
    const now = new Date();
    const device = await PushDevice.findOneAndUpdate({
      _id: deviceId, userId, portal: 'athlete', profileId,
      $or: [{ lastTestAt: { $exists: false } }, { lastTestAt: { $lte: new Date(now.getTime() - 60_000) } }],
    }, { $set: { lastTestAt: now } }, { new: true }).select('+endpoint +keys').lean();
    if (!device) throw new ErrorUtil('Wait a minute before sending another test.', 429);
    if (!await this.send(device, {
      title: 'Free Agent Portal', body: 'Test notification. You are set up on this device.',
      path: '/', tag: 'fap-push-test',
    })) throw new ErrorUtil('The push service did not accept the test. Check your device settings.', 502);
    return { accepted: true };
  }
}

export const webPushService = new WebPushService();

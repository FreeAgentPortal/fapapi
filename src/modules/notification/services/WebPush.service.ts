import webpush from 'web-push';
import { Types } from 'mongoose';
import { createHash, createECDH } from 'crypto';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { ResumeProfile } from '../../profiles/resume/models/ResumeProfile';
import User from '../../auth/model/User';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import { PushDevice, PushDeviceRecord } from '../model/PushDevice';
import { PUSH_RECEIPT_TTL_SECONDS, PushDeliveryReceipt } from '../model/PushDeliveryReceipt';
import { isAllowedPushEndpoint, MAX_PUSH_DEVICES } from '../utils/pushSubscription';
import logger from '../../../utils/logger';
import { playerNotificationPath } from '../utils/playerNotificationPath';
import { ensurePushIndexes } from './pushIndexes';
import { allowsNotification, type PlayerEvent } from './NotificationPreferences.service';

type Device = PushDeviceRecord & { _id: Types.ObjectId };
type PushKind = PlayerEvent | 'account';
type PlayerPush = {
  userId: string;
  kind: PushKind;
  eventId: string;
  bellId?: Promise<string | undefined>;
  expectedProfileId?: string;
  entityId?: string;
  conversationId?: string;
  announcement?: { title: string; message: string };
};
type Payload = { title: string; body: string; path: string; tag: string; receiptId?: string };
type Template = { scope: 'account' | 'athlete' | 'resume'; body: string };

// Compile-time coverage for every preference event. Only generic, server-owned
// copy goes to the lock screen. Bell text can contain private information.
const templates: Record<PushKind, Template> = {
  message: { scope: 'athlete', body: 'You have a new message. Sign in to read it.' },
  scout_review: { scope: 'athlete', body: 'New scouting feedback is available. Sign in to review it.' },
  scout_report: { scope: 'athlete', body: 'A scouting report is ready. Sign in to view it.' },
  account: { scope: 'account', body: 'An account update is available. Sign in to review it.' },
  'post.comment': { scope: 'athlete', body: 'Someone commented on your post.' },
  'post.reaction': { scope: 'athlete', body: 'Someone reacted to your post.' },
  support: { scope: 'account', body: 'You have a new support reply.' },
  'profile.view.recorded': { scope: 'athlete', body: 'Someone viewed your profile.' },
  'athlete.view.recorded': { scope: 'athlete', body: 'Someone viewed your profile.' },
  'athlete.contact.viewed': { scope: 'athlete', body: 'A team viewed your contact information.' },
  'agent.representation.invited': { scope: 'athlete', body: 'You have a new representation invitation.' },
  'agent.athlete-profile.updated': { scope: 'athlete', body: 'Your agent updated your profile.' },
  'agent.athlete-resume.updated': { scope: 'resume', body: 'Your agent updated your resume.' },
  'profile.completion': { scope: 'athlete', body: 'Finish setting up your athlete profile.' },
  'athlete.profilePopulated': { scope: 'athlete', body: 'Your profile import is ready to review.' },
  'athlete.espnImportFailed': { scope: 'athlete', body: 'Your profile import needs attention.' },
  'system.alert': { scope: 'athlete', body: 'Free Agent Portal has a new announcement.' },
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

  async notifyPlayer({ userId, kind, eventId, bellId, expectedProfileId, entityId, conversationId, announcement }: PlayerPush) {
    const template = templates[kind];
    if (!template || !eventId || (template.scope === 'athlete' && !expectedProfileId) || !pushConfig()) return;
    try {
      if (!await allowsNotification(userId, kind, 'device')) return;
      const profileId = await eligiblePlayerProfile(userId, expectedProfileId);
      if (!profileId) return;
      if (template.scope === 'resume' && (!entityId || !await ResumeProfile.exists({
        _id: entityId, 'owner.kind': 'AthleteProfile', 'owner.ref': profileId,
      }))) return;
      const path = playerNotificationPath(kind, { entityId, conversationId, eventId: eventId === entityId ? undefined : eventId });
      await ensurePushIndexes();
      const devices = await PushDevice.find({ userId, portal: 'athlete', profileId }).select('+endpoint +keys').sort({ lastSeenAt: -1 }).limit(MAX_PUSH_DEVICES).lean();
      if (!devices.length) return;
      const notificationId = await bellId;
      const bell = notificationId ? { userId, profileId, notificationId } : undefined;
      const tag = createHash('sha256').update(kind + ':' + eventId).digest('hex');
      // Atomic receipt per event/device avoids duplicates from repeated event bus delivery.
      // No automatic replay after ambiguous provider acceptance.
      const outcomes = await Promise.allSettled(devices.map(async device => {
        let destination = path;
        let receiptId: string | undefined;
        try {
          const copy = kind === 'system.alert' && announcement ? { ...announcement, userId, profileId } : undefined;
          const receipt = await PushDeliveryReceipt.create({ key: device._id.toString() + ':' + tag, bell, announcement: copy });
          if (bell) receiptId = String(receipt._id);
          if (copy) destination = playerNotificationPath(kind, { announcementId: receipt._id });
        } catch (error) {
          if ((error as { code?: number }).code === 11000) return;
          throw error;
        }
        await this.send(device, { title: 'Free Agent Portal', body: template.body, path: destination, tag, receiptId });
      }));
      if (outcomes.some(result => result.status === 'rejected')) logger.warn('[WebPush] A device delivery failed.');
    } catch {
      logger.warn('[WebPush] Notification delivery unavailable; existing channels are unaffected.');
    }
  }

  async readAnnouncement(userId: string, id: string) {
    const profileId = await eligiblePlayerProfile(userId);
    const receipt = profileId && Types.ObjectId.isValid(id) && await PushDeliveryReceipt.findOne({
      _id: id, 'announcement.userId': userId, 'announcement.profileId': profileId,
      createdAt: { $gt: new Date(Date.now() - PUSH_RECEIPT_TTL_SECONDS * 1000) },
    }).select('+announcement').lean();
    if (!receipt || !receipt.announcement) throw new ErrorUtil('Announcement unavailable.', 404);
    const { title, message } = receipt.announcement;
    return { title, message };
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

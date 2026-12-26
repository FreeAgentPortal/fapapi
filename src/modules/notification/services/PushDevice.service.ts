import { Types } from 'mongoose';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { PushDevice, PushDeviceRecord } from '../model/PushDevice';
import { endpointHash, MAX_PUSH_DEVICES, parsePushRegistration } from '../utils/pushSubscription';
import { ensurePushIndexes } from './pushIndexes';

type DeviceView = Pick<PushDeviceRecord, 'installationId' | 'profileId' | 'deviceName' | 'lastSeenAt' | 'createdAt'> & { _id: Types.ObjectId };
function view(record: DeviceView) {
  return { id: record._id.toString(), installationId: record.installationId, profileId: record.profileId.toString(),
    deviceName: record.deviceName, lastSeenAt: record.lastSeenAt, createdAt: record.createdAt };
}

export class PushDeviceService {
  async list(userId: string) {
    const records = await PushDevice.find({ userId, portal: 'athlete' }).sort({ lastSeenAt: -1 }).lean();
    return records.map(view);
  }

  async save(userId: string, profileId: string, body: unknown) {
    const registration = parsePushRegistration(body);
    await ensurePushIndexes();
    for (let attempt = 0; attempt < 4; attempt++) {
      const owned = await PushDevice.find({ userId }).select('installationId portal slot').lean();
      const device = owned.find(item => item.portal === 'athlete' && item.installationId === registration.installationId);
      const used = new Set(owned.map(item => item.slot));
      const slot = device?.slot ?? Array.from({ length: MAX_PUSH_DEVICES }, (_, index) => index).find(index => !used.has(index));
      if (slot === undefined) throw new ErrorUtil('Too many devices. Remove an unused device first.', 409);

      try {
        const stored = await PushDevice.findOneAndUpdate(
          { userId, portal: 'athlete', installationId: registration.installationId },
          { $set: { ...registration, profileId, lastSeenAt: new Date() }, $setOnInsert: { userId, portal: 'athlete', slot } },
          { upsert: true, new: true, runValidators: true },
        ).lean();
        if (!stored) throw new ErrorUtil('Could not save this device.', 500);
        return view(stored);
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw new ErrorUtil('Could not save this device.', 500);
        // A slot may have been claimed by a simultaneous registration. The
        // unique endpoint and installation constraints still prevent takeover.
        if (await PushDevice.exists({ endpointHash: registration.endpointHash, $or: [
          { userId: { $ne: userId } }, { portal: { $ne: 'athlete' } }, { installationId: { $ne: registration.installationId } },
        ] })) throw new ErrorUtil('This browser subscription is already registered. Reset this device and try again.', 409);
      }
    }
    throw new ErrorUtil('Device registration is busy. Please try again.', 409);
  }

  async remove(userId: string, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new ErrorUtil('Invalid device.', 400);
    await PushDevice.deleteOne({ _id: id, userId, portal: 'athlete' });
  }

  async removeEndpoint(userId: string, endpoint: unknown) {
    if (typeof endpoint !== 'string' || endpoint.length > 2048) throw new ErrorUtil('Invalid device.', 400);
    await PushDevice.deleteOne({ userId, portal: 'athlete', endpointHash: endpointHash(endpoint) });
  }
}

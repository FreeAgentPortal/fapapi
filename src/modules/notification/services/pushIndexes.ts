import { PushDevice } from '../model/PushDevice';
import { PushDeliveryReceipt } from '../model/PushDeliveryReceipt';

let ready: Promise<unknown> | undefined;

// Explicitly prepare only the two new collections. Do not rely on autoIndex
// in production or modify any existing collection's indexes.
export async function ensurePushIndexes() {
  if (!ready) {
    ready = Promise.all([PushDevice.createIndexes(), PushDeliveryReceipt.createIndexes()])
      .catch(error => { ready = undefined; throw error; });
  }
  await ready;
}

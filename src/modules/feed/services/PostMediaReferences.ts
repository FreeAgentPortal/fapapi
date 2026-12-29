import mongoose from 'mongoose';
import { PostMediaCleanup } from '../model/PostMediaCleanup.model';

// A reference may be a public ID, a transformed URL, HTML, or a URL encoded
// inside a proxy URL. Compare the stable folder and filename, not the CDN URL.
function normalize(text: string) {
  for (let i = 0; i < 3; i++) {
    const decoded = text.replace(/(?:%[a-f\d]{2})+/gi, part => {
      try { return decodeURIComponent(part); } catch { return part; }
    }).replace(/\\\/|\\u002f|&#(?:47|x2f);/gi, '/');
    if (decoded === text) break;
    text = decoded;
  }
  return text;
}

// One bounded-memory pass per batch. Schema-only checks would miss legacy
// documents, nested mixed fields, archived content and message bodies.
export async function withMediaReferences(publicIds: string[], work: (isUsed: (id: string) => Promise<boolean>) => Promise<void>) {
  const db = mongoose.connection.db!;
  const queue = PostMediaCleanup.collection.name;
  const remaining = new Set(publicIds);
  function inspect(text: string) {
    if (!text.includes('users') && !text.includes('%') && !text.includes('\\u')) return;
    const normalized = normalize(text);
    for (const id of remaining) {
      if (text.includes(id) || normalized.includes(id)) remaining.delete(id);
    }
  }

  // Cover records written while the scan is in progress, including inserts
  // into an already-scanned collection. A failed scan/watch must fail closed.
  const writes = db.watch([
    { $match: { 'ns.coll': { $ne: queue }, operationType: { $in: ['insert', 'update', 'replace', 'rename'] } } },
  ], { maxAwaitTimeMS: 20 });
  let failed = false;
  async function catchUp() {
    if (failed) throw new Error('Reference check interrupted');
    failed = true;
    const deadline = Date.now() + 30_000;
    for (;;) {
      const event = await writes.tryNext();
      if (writes.closed || Date.now() > deadline) throw new Error('Reference check interrupted');
      if (!event) {
        failed = false;
        return;
      }
      if (event.operationType === 'rename') throw new Error('Collections changed during cleanup');
      inspect(JSON.stringify(event));
    }
  }

  try {
    await catchUp();
    const collections = await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
    for (const { name } of collections) {
      if (!remaining.size) break;
      if (name === queue || name.startsWith('system.')) continue;
      const cursor = db.collection(name).find({}, {
        raw: true, batchSize: 128, readPreference: 'primary',
        projection: { password: 0, resetPasswordToken: 0, emailVerificationToken: 0 },
      });
      for await (const bson of cursor) {
        if (!Buffer.isBuffer(bson)) throw new Error('Unexpected media reference data');
        inspect(bson.toString('utf8'));
        if (!remaining.size) break;
      }
    }
    await work(async id => {
      if (remaining.has(id)) await catchUp();
      return !remaining.has(id);
    });
  } finally {
    await writes.close();
  }
}

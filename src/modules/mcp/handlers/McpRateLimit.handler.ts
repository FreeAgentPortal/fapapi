import { Schema } from 'mongoose';
import { model, options } from '../model/mcpModel';
import { digest } from '../util/mcpCredentials';
import { McpError } from '../util/McpError';
const windowSchema = new Schema({ _id: String, count: Number, expires: Date }, options('fap_mcp_limits'));
windowSchema.index({ expires: 1 }, { expireAfterSeconds: 0 });
const Window = model('FapMcpWindow', windowSchema);
export class McpRateLimitHandler {
  async consume(bucket: string, identity: string, limit: number) {
    const now = Date.now();
    const key = [bucket, digest(identity), Math.floor(now / 60000)].join(':');
    const row = await Window.findOneAndUpdate(
      { _id: key },
      { $inc: { count: 1 }, $setOnInsert: { expires: new Date(now + 120000) } },
      { upsert: true, new: true }
    );
    if (row.count > limit) throw new McpError('rate_limited', 'Too many requests. Retry in a minute.', 429);
  }
}

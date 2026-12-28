import mongoose, { ClientSession } from 'mongoose';
import { McpError } from './McpError';

export async function transaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  if (mongoose.connection.readyState !== 1) throw new McpError('unavailable', 'Storage unavailable.', 503);
  return mongoose.connection.transaction(work, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
}

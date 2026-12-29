import { request } from 'node:https';
import sharp from 'sharp';
import { previewUrl, resolvePreviewAddress } from '../../feed/util/previewHttp';
import { McpError } from './McpError';
import { photoLimit } from './postMedia';

const invalid = () => new McpError('validation', 'Provide a readable JPG or PNG photo up to 10 MiB. Use a fresh direct HTTPS download link or attach the file.');

// Revalidate and pin every hop. Never send a portal cookie, OAuth token or referrer to the photo host.
async function download(url: URL, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  if (url.protocol !== 'https:' || redirects > 3) throw invalid();
  const address = await resolvePreviewAddress(url, signal);
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = request(url, {
      agent: false,
      signal,
      lookup: (_host, options, callback) => callback(null, options.all ? [address] : address.address, address.family),
      headers: { Accept: 'image/jpeg, image/png, application/octet-stream', 'Accept-Encoding': 'identity' },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
  try {
    const { statusCode, headers } = response;
    if ([301, 302, 303, 307, 308].includes(statusCode ?? 0) && headers.location)
      return download(previewUrl(headers.location, url.href), signal, redirects + 1);
    if (statusCode !== 200 || Number(headers['content-length']) > photoLimit ||
        (headers['content-encoding'] && headers['content-encoding'] !== 'identity')) throw invalid();
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      size += chunk.length;
      if (size > photoLimit) throw invalid();
      chunks.push(chunk);
    }
    if (!response.complete) throw invalid();
    return Buffer.concat(chunks);
  } finally {
    response.destroy();
  }
}

/** Check the actual bytes, cap decoded pixels and strip metadata before uploading. */
export async function postPhoto(source: { url: string } | { base64: string }) {
  try {
    const bytes = 'url' in source
      ? await download(previewUrl(source.url), AbortSignal.timeout(10000))
      : Buffer.from(source.base64, 'base64');
    if (!bytes.length || bytes.length > photoLimit || ('base64' in source && bytes.toString('base64') !== source.base64))
      throw invalid();
    if (bytes.readUInt16BE() !== 0xffd8 && bytes.readUInt32BE() !== 0x89504e47) throw invalid();
    const image = sharp(bytes, { limitInputPixels: 40000000, failOn: 'warning' });
    const { format, pages } = await image.metadata();
    if ((format !== 'jpeg' && format !== 'png') || (pages && pages > 1)) throw invalid();
    const { data, info } = await image.rotate().toBuffer({ resolveWithObject: true });
    if (data.length > photoLimit) throw invalid();
    return { data, format, width: info.width, height: info.height };
  } catch {
    // Download errors can include private, time-limited file URLs.
    throw invalid();
  }
}

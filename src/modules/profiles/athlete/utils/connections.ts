import { ErrorUtil } from '../../../../middleware/ErrorUtil';

const socialHosts = {
  instagram: ['instagram.com'],
  x: ['x.com', 'twitter.com'],
  tiktok: ['tiktok.com'],
  facebook: ['facebook.com', 'm.facebook.com'],
  linkedin: ['linkedin.com'],
  youtube: ['youtube.com', 'm.youtube.com'],
};

export type AthleteConnections = Partial<Record<'whatsapp' | keyof typeof socialHosts, string>>;

export function normalizeConnections(value: unknown): AthleteConnections {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ErrorUtil('Expected athlete connections.', 422);
  }
  const connections: AthleteConnections = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== 'string' || raw.length > 500) throw new ErrorUtil('Invalid contact value.', 422);
    const text = raw.trim();
    if (!text) continue;
    if (key === 'whatsapp') {
      const number = text.replace(/[\s().-]/g, '');
      if (!/^\+[1-9]\d{6,14}$/.test(number)) throw new ErrorUtil('Include the country code in your WhatsApp number.', 422);
      connections.whatsapp = number;
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(socialHosts, key)) throw new ErrorUtil('Unsupported social network.', 422);
    const network = key as keyof typeof socialHosts;
    const link = URL.canParse(text) ? new URL(text) : null;
    if (!link || link.protocol !== 'https:' || link.username || link.password || link.port ||
        !socialHosts[network].includes(link.hostname.replace(/^www\./, '')) || link.pathname === '/') {
      throw new ErrorUtil('Enter a secure profile URL for ' + network + '.', 422);
    }
    connections[network] = link.href;
  }
  return connections;
}

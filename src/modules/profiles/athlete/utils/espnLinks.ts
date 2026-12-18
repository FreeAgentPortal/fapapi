import type { IAthlete } from '../models/AthleteModel';

const labels = {
  profile: 'ESPN Profile',
  stats: 'ESPN Career Stats',
  gamelog: 'ESPN Game Log',
};

type Section = keyof typeof labels;
type Link = NonNullable<IAthlete['links']>[number];

// Player Card and Overview share a URL. Slugs, query strings and fragments
// can differ even when two links lead to the same player's page.
function destination(href: string, espnId: string) {
  if (!URL.canParse(href)) return;
  const url = new URL(href);
  if (url.origin !== 'https://www.espn.com' && url.origin !== 'https://espn.com') return;
  if (url.username || url.password) return;
  const match = url.pathname.match(/^\/(nfl|college-football)\/player\/(?:(stats|gamelog)\/)?_\/id\/(\d+)(?:\/[^/]*)?\/?$/);
  if (!match || match[3] !== espnId) return;
  const section = (match[2] || 'profile') as Section;
  return { section, key: `${match[1]}/${section}` };
}

export function getEspnLinks(espnId: string, incoming: Link[] = [], existing: (Link | string)[] = []): Link[] {
  const saved = new Set(existing.map((link) => destination(typeof link === 'string' ? link : link?.href, espnId)?.key));
  const selected = new Map<Section, Link>();
  for (const link of incoming) {
    const page = destination(link?.href, espnId);
    if (!page || saved.has(page.key) || selected.has(page.section)) continue;
    const text = labels[page.section];
    selected.set(page.section, { text, shortText: text, href: link.href, rel: link.rel, isExternal: true });
  }
  return (Object.keys(labels) as Section[]).flatMap((section) => selected.get(section) ?? []);
}

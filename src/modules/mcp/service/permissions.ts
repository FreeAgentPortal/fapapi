import { z } from 'zod';
import { Modes } from '../types/McpTypes';
import { McpError } from '../util/McpError';

export const id = z.string().regex(/^[a-f0-9]{24}$/);
export const registry: Record<string, [string, string?, boolean?]> = {
  'athlete.profile.read': ['View my profile'],
  'athlete.profile.update': ['Edit my profile', '', true],
  'athlete.resume.read': ['View my résumé'],
  'athlete.resume.update': ['Create and edit my résumé', '', true],
  'athlete.teams': ['Find teams'],
  'athlete.quota': ['View outreach allowance'],
  'athlete.interest': ['Express interest', '', true],
  'athlete.inbox': ['Read conversations'],
  'athlete.reply': ['Reply to conversations', '', true],
  'athlete.publish': ['Publish my posts', '', true],
  'admin.tickets': ['Monitor tickets', 'support.read'],
  'admin.conversation': ['Read ticket messages', 'support.read'],
  'admin.requester': ['View requester details', 'support.read'],
  'admin.revenue': ['View subscription reports', 'finances.subscriptions'],
  'admin.subscription': ['View individual subscriptions', 'finances.subscriptions'],
  'admin.teams': ['Audit teams', 'teams.read'],
  'admin.athletes': ['Audit athletes', 'athletes.read'],
  'admin.professionals': ['Audit professionals', 'users.read'],
  'admin.teamEdit': ['Complete team profiles', 'teams.update', true],
  'admin.athleteEdit': ['Complete athlete profiles', 'athletes.update', true],
  'admin.publish': ['Publish as FreeAgentPortal', 'content.publish', true],
  'admin.activity': ['View my agent history'],
  'admin.adminHistory': ['Review admin agent activity'],
  'admin.profileHistory': ['Review profile agent activity'],
  'scout.research': ['Research athlete portfolios (queue requires report creation access)', 'scout.reports.view'],
  'scout.draft': ['Draft scout reports', 'scout.reports.create', true],
  'scout.submit': ['Submit scout reports', 'scout.reports.update', true],
};
export const athleteKeys = Object.keys(registry).filter((k) => k.startsWith('athlete.'));
export const adminKeys = Object.keys(registry).filter((k) => !athleteKeys.includes(k));
// These actions may be blocked, but no grant can make them automatic.
export const alwaysAsk = new Set([
  'athlete.publish',
  'admin.publish',
  'athlete.interest',
  'athlete.reply',
  'scout.submit',
]);
export const askOnReplacement = new Set(['admin.teamEdit', 'admin.athleteEdit']);

// "review" is the original stored value for "Ask me first". Normalize existing grants on every read.
export function permittedModes(input: Modes, allowed: string[]): Modes {
  const modes: Modes = {};
  for (const [key, mode] of Object.entries(input)) {
    if (!allowed.includes(key) || !Object.prototype.hasOwnProperty.call(registry, key)) continue;
    if (mode === 'allow') modes[key] = alwaysAsk.has(key) ? 'ask' : 'allow';
    else if ((mode === 'ask' || mode === 'review') && registry[key][2]) modes[key] = 'ask';
  }
  return modes;
}
export function requireAccess(ok: unknown, reason = 'Access denied.'): asserts ok {
  if (!ok) throw new McpError('forbidden', reason, 403);
}
export const ownerAccess = (user: string) =>
  !!process.env.FAP_MCP_OWNERS?.split(',')
    .map((x) => x.trim())
    .includes(user);

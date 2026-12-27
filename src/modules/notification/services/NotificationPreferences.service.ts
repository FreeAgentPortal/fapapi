import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { NotificationPreferences } from '../model/NotificationPreferences';

const contactLabels = {
  messages: 'New conversations and unread reminders',
  views: 'Profile view milestones',
  profile: 'Profile completion and imports',
} as const;

export type ContactTopic = keyof typeof contactLabels;
export type ContactChannel = 'email' | 'sms';

function supportsContact(id: string): id is ContactTopic {
  return Object.prototype.hasOwnProperty.call(contactLabels, id);
}

type Channel = 'bell' | 'device';
type Topic = {
  id: string;
  category: string;
  label: string;
  events: readonly string[];
};

const topics = [
  { id: 'messages', category: 'Conversations', label: 'Messages and unread reminders',
    events: ['message'] },
  { id: 'support', category: 'Conversations', label: 'Support ticket replies',
    events: ['support'] },
  { id: 'comments', category: 'Your posts', label: 'Comments',
    events: ['post.comment'] },
  { id: 'reactions', category: 'Your posts', label: 'Reactions',
    events: ['post.reaction'] },
  { id: 'scouting', category: 'Your career', label: 'Scouting feedback and reports',
    events: ['scout_review', 'scout_report'] },
  { id: 'views', category: 'Your career', label: 'Profile and contact views',
    events: ['athlete.view.recorded', 'profile.view.recorded', 'athlete.contact.viewed'] },
  { id: 'representation', category: 'Your career', label: 'Agent invitations and edits',
    events: ['agent.representation.invited', 'agent.athlete-profile.updated', 'agent.athlete-resume.updated'] },
  { id: 'profile', category: 'Your career', label: 'Profile reminders and imports',
    events: ['profile.completion', 'athlete.profilePopulated', 'athlete.espnImportFailed'] },
  { id: 'announcements', category: 'Portal', label: 'Announcements',
    events: ['system.alert'] },
] as const satisfies readonly Topic[];

export type PlayerEvent = typeof topics[number]['events'][number];
const byEvent = new Map<string, Topic>();
for (const topic of topics) {
  for (const event of topic.events) byEvent.set(event, topic);
}

const required = new Set(['payment', 'billing', 'account', 'user.passwordUpdated']);

// All supported topic channels default on. Explicit opt-outs override this
// default independently of account consent and device registration.
function selection(topicId: string, channel: Channel | ContactChannel, choices?: Map<string, boolean>) {
  return choices?.get(topicId + '_' + channel) ?? true;
}

export async function contactPreferences(userId: string, topic: ContactTopic) {
  const saved = await NotificationPreferences.findById(userId);
  return {
    email: selection(topic, 'email', saved?.choices),
    sms: selection(topic, 'sms', saved?.choices),
  };
}

function preferences(choices?: Map<string, boolean>) {
  return topics.map(topic => ({
    id: topic.id, category: topic.category, label: topic.label,
    ...(supportsContact(topic.id) && {
      contactLabel: contactLabels[topic.id],
      email: selection(topic.id, 'email', choices),
      sms: selection(topic.id, 'sms', choices),
    }),
    bell: selection(topic.id, 'bell', choices), device: selection(topic.id, 'device', choices),
  }));
}

export async function allowsNotification(userId: string, event: string, channel: Channel) {
  if (required.has(event)) return true;
  const topic = byEvent.get(event);
  // Preserve unrelated portals' bell events. Never opt a new event into device push.
  if (!topic) return channel === 'bell';
  const saved = await NotificationPreferences.findById(userId);
  return selection(topic.id, channel, saved?.choices);
}

export async function getPreferences(userId: string) {
  const saved = await NotificationPreferences.findById(userId);
  return preferences(saved?.choices);
}

export async function updatePreferences(userId: string, changes: unknown) {
  if (!Array.isArray(changes) || !changes.length || changes.length > topics.length * 2 + Object.keys(contactLabels).length * 2) {
    throw new ErrorUtil('Select notification preferences to update.', 400);
  }
  const fields: Record<string, boolean> = {};
  for (const change of changes) {
    const topic = topics.find(item => item.id === change?.topic);
    const channel = change?.channel;
    const contact = topic && supportsContact(topic.id) && (channel === 'email' || channel === 'sms');
    if (!topic || (!contact && channel !== 'bell' && channel !== 'device') ||
        typeof change.enabled !== 'boolean') {
      throw new ErrorUtil('Invalid notification preference.', 400);
    }
    const key = 'choices.' + topic.id + '_' + channel;
    if (key in fields) throw new ErrorUtil('Duplicate notification preference.', 400);
    fields[key] = change.enabled;
  }
  const saved = await NotificationPreferences.findOneAndUpdate(
    { _id: userId }, { $set: fields }, { new: true, upsert: true, runValidators: true }
  );
  return preferences(saved.choices);
}

import { ErrorUtil } from '../../../middleware/ErrorUtil';

// The editor escapes text and emits a small set of tags. xss-clean escapes
// the opening "<" of those tags in transit. Only recognize editor tokens,
// never decode escaped text into markup. Clients still sanitize on display.
const editorTag = /(?:<|&lt;)(\/?(?:p|strong|em|u|s|code|h2|h3|ul|ol|li|blockquote)|br|\/a|a(?: href="(?:https?:\/\/|mailto:)[^"<>\s]+")?)>/gi;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

export type MessageBody = { content: string; richContent?: string };

export function messageBody(value: unknown, format?: unknown, limit?: number): MessageBody {
  if (typeof value !== 'string') throw new ErrorUtil('Enter a message.', 400);
  const source = value.trim();
  let content = source;
  let richContent: string | undefined;
  if (format === 'html') {
    if (source.length > 65536) throw new ErrorUtil('Message formatting is too large.', 400);
    richContent = source.replace(editorTag, '<$1>');
    const text = richContent.replace(editorTag, (_, tag: string) =>
      ['br', '/p', '/h2', '/h3'].includes(tag) ? '\n' : ''
    );
    if (/[<>]/.test(text)) throw new ErrorUtil('Unsupported message formatting.', 400);
    content = text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => entities[name]).trim();
  } else if (format !== undefined && format !== 'text') {
    throw new ErrorUtil('Unsupported message format.', 400);
  }
  if (!content.replace(/[\s\u200b-\u200d\ufeff]/g, '')) throw new ErrorUtil('Enter a message.', 400);
  if (limit && content.length > limit) throw new ErrorUtil(`Messages cannot exceed ${limit} characters.`, 400);
  return richContent ? { content, richContent } : { content };
}

import type { EspnProfileImport } from '../../../profiles/athlete/handlers/ProfileActionsHandler';
import { escapeHtml } from './athleteInterestEmail';

export const athleteProfileUrl = 'https://athlete.thefreeagentportal.com/account_details/profile';

type Detail = { label: string; value: string; href?: string };

export function importedDetails({ fields, links }: EspnProfileImport): Detail[] {
  const rows: Detail[] = [];
  const add = (key: string, label: string, unit = '') => {
    const value = fields[key];
    if (value != null && value !== '') rows.push({ label, value: String(value) + unit });
  };
  add('fullName', 'Name');
  add('college', 'College');
  if (fields.birthdate instanceof Date) {
    rows.push({ label: 'Birthdate', value: fields.birthdate.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' }) });
  }
  add('measurements.height', 'Height', ' in');
  add('measurements.weight', 'Weight', ' lb');
  add('birthPlace.city', 'Birth city');
  add('birthPlace.state', 'Birth state');
  add('birthPlace.country', 'Birth country');
  if (Array.isArray(fields.positions)) {
    for (const position of fields.positions) {
      const value = position.abbreviation ? `${position.name} (${position.abbreviation})` : position.name;
      rows.push({ label: 'Position', value });
    }
  }
  add('draft.year', 'Draft year');
  add('draft.round', 'Draft round');
  add('draft.pick', 'Draft pick');
  add('experienceYears', 'Years of experience');
  if (typeof fields.profileImageUrl === 'string') {
    rows.push({ label: 'Profile photo', value: 'View photo', href: fields.profileImageUrl });
  }
  for (const link of links) rows.push({ label: link.text, value: 'View on ESPN', href: link.href });
  return rows;
}

export function buildEspnImportEmail(rows: Detail[]) {
  const subject = 'We added details from ESPN to your athlete profile';
  const intro = 'We added the following information from your public ESPN profile. We kept your existing information and links.';
  const review = 'Please review these details and correct anything that looks out of date.';
  const details = rows.map(({ label, value, href }) => {
    const content = href && /^https:\/\//i.test(href)
      ? `<a style="color:#1756a2" href="${escapeHtml(href)}">${escapeHtml(value)}</a>`
      : escapeHtml(href || value);
    return `<tr><th scope="row" align="left" style="padding:10px 12px;border-bottom:1px solid #e5e7eb">${escapeHtml(label)}</th>
      <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb">${content}</td></tr>`;
  }).join('');
  return {
    subject,
    text: [intro, rows.map(row => `${row.label} — ${row.href || row.value}`).join('\n'), review, athleteProfileUrl].join('\n\n'),
    html: `<!doctype html><html lang="en"><body style="margin:0;background:#f4f6f8;color:#17202a;font:16px/1.5 Arial,sans-serif">
      <div style="max-width:580px;margin:24px auto;background:white">
        <div style="background:#111827;color:white;padding:18px 24px;font-weight:bold">Free Agent Portal</div>
        <div style="padding:24px">
          <h1 style="font-size:24px;margin:0">Your athlete profile was updated</h1>
          <p>${intro}</p>
          <table style="width:100%;border-collapse:collapse;background:#f8fafc">${details}</table>
          <p>${review}</p>
          <a href="${athleteProfileUrl}" style="display:inline-block;padding:12px 20px;background:#1756a2;color:white;border-radius:6px;text-decoration:none;font-weight:bold">Review my profile</a>
        </div>
      </div></body></html>`,
  };
}

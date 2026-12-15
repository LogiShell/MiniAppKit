// The words of an email: plain, calm, text and html. Pure, tested in test/mail.test.mjs.
import { validZone, has, cleanValue } from './schema.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const WORDS = {
  ru: {
    create: (t) => `Новая запись: ${t}`, cancel: (t) => `Отменено: ${t}`,
    guestCreate: (t) => `Готово: ${t}`, guestCancel: (t) => `Отменено: ${t}`,
    ownerIntro: { create: 'Пришла новая запись.', cancel: 'Запись отменена.' },
    guestIntro: { create: 'Спасибо, всё записано.', cancel: 'Ваша запись отменена.' },
    sent: 'Что прислали (как есть, текст писал не LogiShell):',
    yes: 'да', no: 'нет', open: 'Открыть', foot: 'Письмо отправлено через LogiShell. Отвечать на него не нужно.',
  },
  en: {
    create: (t) => `New entry: ${t}`, cancel: (t) => `Cancelled: ${t}`,
    guestCreate: (t) => `Confirmed: ${t}`, guestCancel: (t) => `Cancelled: ${t}`,
    ownerIntro: { create: 'A new entry came in.', cancel: 'An entry was cancelled.' },
    guestIntro: { create: 'Thank you, it is all set.', cancel: 'Your entry is cancelled.' },
    sent: 'What was sent (as is, not written by LogiShell):',
    yes: 'yes', no: 'no', open: 'Open', foot: 'Sent through LogiShell. No need to reply.',
  },
};

/** The name of a field in a language: its label, or the field name made readable. */
export function label(col, f, L) {
  const l = has(col.labels, f) ? col.labels[f] : {};
  if (l[L]) return l[L];
  const plain = f.replace(/_/g, ' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** A value as a person reads it: a time in their zone, yes or no, text as is. */
export function showValue(v, spec, lang, tz) {
  const W = WORDS[lang];
  if (spec.type === 'datetime') {
    const zone = validZone(tz) ? tz : 'UTC';
    const d = new Date(v);
    const day = new Intl.DateTimeFormat(lang === 'ru' ? 'ru' : 'en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
    return `${day}, ${time} (${zone.replace(/_/g, ' ')})`;
  }
  if (spec.type === 'bool') return v ? W.yes : W.no;
  if (spec.type === 'json') return JSON.stringify(v).slice(0, 300);
  return String(v);
}

// Only these types reach a guest: the guest typed the address and could type anything into a text field, so free
// text never goes out to that address. The owner sees text values, each one quoted and marked as sent by someone.
const SAFE_FOR_GUEST = ['datetime', 'number', 'bool'];
const QUOTED = ['text', 'long', 'email', 'json'];

/**
 * One email for one notify rule. Subjects and sentences are the kit's own; user text only as quoted values.
 * who: 'owner' (always Russian, in the owner's zone) or 'guest' (in the language and zone the app passed).
 */
export function compose({ appName, col, data, event, who, lang, tz, ownerTz, link }) {
  const L = who === 'owner' ? 'ru' : lang === 'ru' ? 'ru' : 'en';
  const W = WORDS[L];
  const zone = who === 'owner' ? ownerTz : tz;
  const subject = who === 'owner' ? W[event](`${appName}, ${col.title}`) : event === 'create' ? W.guestCreate(appName) : W.guestCancel(appName);
  const quote = (v) => (L === 'ru' ? `«${v}»` : `"${v}"`);
  const rows = Object.entries(col.fields)
    .filter(([f, spec]) => data[f] !== undefined && data[f] !== '' && (who === 'owner' || SAFE_FOR_GUEST.includes(spec.type)))
    .map(([f, spec]) => [label(col, f, L), QUOTED.includes(spec.type) ? quote(showValue(data[f], spec, L, zone)) : showValue(data[f], spec, L, zone)]);
  const intro = (who === 'owner' ? W.ownerIntro : W.guestIntro)[event];
  const lines = who === 'owner' && rows.length ? [W.sent, ''] : [];
  const text = [intro, '', ...lines, ...rows.map(([k, v]) => `${k}: ${v}`), '', ...(link ? [`${W.open}: ${link}`, ''] : []), W.foot].join('\n');
  return { subject: subject.slice(0, 160), text, html: page(intro, who === 'owner' && rows.length ? W.sent : '', rows, link ? [W.open, link] : null, W.foot) };
}

/**
 * A notify email rebuilt when it is sent, from the app's current schema only. Labels, field names and types come
 * from there; a value is shown only when the current schema has its field and the value passes that field's type
 * again. So an instance made with an old or foreign schema cannot put its own words into an email.
 * p: { collection, event, who, data, lang, tz, ownerTz, link }. null: nothing to send.
 */
export function composeFromPayload(p, current, appName) {
  if (!p || !current || !current.collections || !has(current.collections, p.collection)) return null;
  const col = current.collections[p.collection];
  if (col.single || !['create', 'cancel'].includes(p.event) || !['owner', 'guest'].includes(p.who)) return null;
  const data = {};
  for (const [f, spec] of Object.entries(col.fields)) {
    if (!p.data || !has(p.data, f)) continue;
    const r = cleanValue(p.data[f], spec, f);
    if (!r.error && r.value !== undefined) data[f] = r.value;
  }
  return compose({ appName, col, data, event: p.event, who: p.who, lang: p.lang, tz: p.tz, ownerTz: p.ownerTz, link: p.link });
}

/** The confirmation of the owner's address: the only email an unconfirmed address ever gets. */
export function composeConfirm({ appName, link }) {
  const intro = `Подтвердите этот адрес для писем о новых записях в «${appName}».`;
  const after = 'Если вы ничего не настраивали, просто удалите письмо: больше писем не будет.';
  const text = [intro, '', `Подтвердить: ${link}`, '', after, '', WORDS.ru.foot].join('\n');
  return { subject: `Подтвердите адрес для «${appName}»`, text, html: page(intro, '', [], ['Подтвердить', link], `${after} ${WORDS.ru.foot}`) };
}

function page(intro, sent, rows, action, foot) {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1d1d1b">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e4e4e0;border-radius:12px;padding:24px">
<p style="margin:0 0 16px">${esc(intro)}</p>
${sent ? `<p style="margin:0 0 8px;color:#6b6b66;font-size:13px">${esc(sent)}</p>` : ''}
${rows.length ? `<table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#6b6b66;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;white-space:pre-wrap">${esc(v)}</td></tr>`).join('')}</table>` : ''}
${action ? `<p style="margin:20px 0 0"><a href="${esc(action[1])}" style="color:#1d1d1b">${esc(action[0])}</a></p>` : ''}
<p style="margin:20px 0 0;color:#8b8b86;font-size:13px">${esc(foot)}</p>
</div></body></html>`;
}

/** Seconds to wait before try number n (n = 2 is the first retry). Gives up after MAX_TRIES. */
export const MAX_TRIES = 5;
export const backoff = (n) => [0, 0, 60, 600, 3600, 6 * 3600][Math.min(n, 5)];

// The words of an email: plain, calm, text and html. Pure, tested in test/mail.test.mjs.
import { validZone } from './schema.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const WORDS = {
  ru: {
    create: (t) => `Новая запись: ${t}`, cancel: (t) => `Отменено: ${t}`,
    guestCreate: (t) => `Готово: ${t}`, guestCancel: (t) => `Отменено: ${t}`,
    ownerIntro: { create: 'Пришла новая запись.', cancel: 'Запись отменена.' },
    guestIntro: { create: 'Спасибо, всё записано. Вот что вы отправили:', cancel: 'Ваша запись отменена.' },
    yes: 'да', no: 'нет', open: 'Открыть', foot: 'Письмо отправлено через LogiShell. Отвечать на него не нужно.',
  },
  en: {
    create: (t) => `New entry: ${t}`, cancel: (t) => `Cancelled: ${t}`,
    guestCreate: (t) => `Confirmed: ${t}`, guestCancel: (t) => `Cancelled: ${t}`,
    ownerIntro: { create: 'A new entry came in.', cancel: 'An entry was cancelled.' },
    guestIntro: { create: 'Thank you, it is all set. Here is what you sent:', cancel: 'Your entry is cancelled.' },
    yes: 'yes', no: 'no', open: 'Open', foot: 'Sent through LogiShell. No need to reply.',
  },
};

/** The name of a field in a language: its label, or the field name made readable. */
export function label(col, f, L) {
  const l = col.labels[f] || {};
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

/**
 * One email for one notify rule.
 * who: 'owner' (always Russian, in the owner's zone) or 'guest' (in the language and zone the app passed).
 */
export function compose({ appName, col, data, event, who, rule, lang, tz, ownerTz, link }) {
  const L = who === 'owner' ? 'ru' : lang === 'ru' ? 'ru' : 'en';
  const W = WORDS[L];
  const zone = who === 'owner' ? ownerTz : tz;
  const title = who === 'owner' ? `${appName}, ${col.title}` : appName;
  const subject = (rule.subject && (rule.subject[L] || rule.subject.ru || rule.subject.en))
    || (who === 'owner' ? W[event](title) : event === 'create' ? W.guestCreate(appName) : W.guestCancel(appName));
  const rows = Object.entries(col.fields)
    .filter(([f]) => data[f] !== undefined && data[f] !== '')
    .map(([f, spec]) => [label(col, f, L), showValue(data[f], spec, L, zone)]);
  const intro = (who === 'owner' ? W.ownerIntro : W.guestIntro)[event];

  const text = [intro, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', ...(link ? [`${W.open}: ${link}`, ''] : []), W.foot].join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1d1d1b">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e4e4e0;border-radius:12px;padding:24px">
<p style="margin:0 0 16px">${esc(intro)}</p>
<table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#6b6b66;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;white-space:pre-wrap">${esc(v)}</td></tr>`).join('')}</table>
${link ? `<p style="margin:20px 0 0"><a href="${esc(link)}" style="color:#1d1d1b">${esc(W.open)}</a></p>` : ''}
<p style="margin:20px 0 0;color:#8b8b86;font-size:13px">${esc(W.foot)}</p>
</div></body></html>`;
  return { subject: subject.slice(0, 160), text, html };
}

/** Seconds to wait before try number n (n = 2 is the first retry). Gives up after MAX_TRIES. */
export const MAX_TRIES = 5;
export const backoff = (n) => [0, 0, 60, 600, 3600, 6 * 3600][Math.min(n, 5)];

// kit.lsh.dev: one shared backend for LogiShell mini apps. The routes are listed in README.md.
import { validateSchema, cleanRecord, cleanSingle, publicView, recipients, isEmail, validZone, line, lang as langOf, STATUSES, has, stepOf, onGrid, ipKey, normalizeAddress, breaker, confirmBlocked, CONFIRM_SENTENCES } from './schema.js';
import { composeFromPayload, composeConfirm, backoff, MAX_TRIES } from './mail.js';
import { app as appOf, ORG, BRANCH } from './apps.js';

const FROM = { email: 'kit@lsh.dev', name: 'LogiShell' };
const ORIGIN = 'https://kit.lsh.dev';
const MAIL_PER_DAY = 50;          // emails per instance per day, owner and guests together
const CONFIRM_PER_DAY = 3;        // confirmation emails per instance per day
const PUBLIC_PER_HOUR = 60;       // public records per instance per hour, cancelled ones included
const LIST_TOP = 2000;            // rows an owner list returns at most
const ROWS_TOP = 10000;           // rows per instance, every collection and status together
const BYTES_TOP = 5 * 1024 * 1024; // bytes of record data per instance
const INSTANCES_PER_DAY = 20;     // instances one address may make in a day
const IDLE_DAYS = 90;             // an instance nobody used for this long is removed
const CANCELLED_DAYS = 1;         // a cancelled record is removed after a day
const INSTANCES_ALL_PER_DAY = 500; // new instances a day, all addresses together
const GUEST_PER_ADDRESS = 3;      // guest emails a day to one address, all instances together
const CONFIRM_PER_ADDRESS = 1;    // confirmation emails a day to one address, all instances together

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-cancel-token',
  'access-control-max-age': '86400',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);
const INSTANCE = /^[a-km-np-z2-9]{10}$/;
const RECORD = /^[a-km-np-z2-9]{12}$/;
const APP = /^[a-z][a-z0-9-]{0,31}$/;
const NAME = /^[a-z][a-z0-9_]{0,31}$/;

function randomId(len) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => alphabet[b % alphabet.length]).join('');
}
const randomHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}
const addrHash = (email) => sha256('to:' + normalizeAddress(email));

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const LIMIT = 64 * 1024;
/** The JSON body, read no further than LIMIT bytes: { value } or { error }. */
async function body(req) {
  if (Number(req.headers.get('content-length') || 0) > LIMIT) return { error: 'Слишком большой запрос.' };
  if (!req.body) return { error: 'Пустой запрос.' };
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) { reader.cancel().catch(() => {}); return { error: 'Слишком большой запрос.' }; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  try { return { value: JSON.parse(new TextDecoder().decode(all)) }; } catch { return { error: 'Не получилось прочитать запрос.' }; }
}

async function limited(binding, key) {
  if (!binding) return false;
  try { return !(await binding.limit({ key })).success; } catch { return false; }
}

/** The service block of an allowlisted app, read from its logishell.json on GitHub. */
/** Where a file of an app's repository is read from: GitHub main, or a local folder server while testing. */
const repoFile = (env, a, path) => env.PAGES_FROM ? `${env.PAGES_FROM}/${a.repo}/${path}` : `https://raw.githubusercontent.com/${ORG}/${a.repo}/${BRANCH}/${path}`;

async function appSchema(env, appId) {
  const a = appOf(appId);
  if (!a) return { error: 'Это приложение не подключено к kit. Пришлите schema в запросе.' };
  let r;
  try { r = await fetch(repoFile(env, a, 'logishell.json'), { cf: { cacheTtl: 60, cacheEverything: true } }); } catch { r = null; }
  if (!r || !r.ok) return { error: 'Не получилось прочитать logishell.json приложения.' };
  let manifest;
  try { manifest = await r.json(); } catch { return { error: 'logishell.json приложения не читается.' }; }
  return validateSchema(manifest && manifest.service);
}

const rowRecord = (r, withPrivate) => ({
  id: r.id,
  data: JSON.parse(r.data),
  status: r.status,
  created: r.created,
  ...(r.updated ? { updated: r.updated } : {}),
  ...(withPrivate ? { cancelledBy: r.cancelled_by || undefined, tz: r.tz || undefined, lang: r.lang || undefined } : {}),
});

// ---------------------------------------------------------------- email

async function deliver(env, row, mail) {
  if (!env.EMAIL) throw Object.assign(new Error('send_email binding is missing'), { code: 'E_NO_BINDING' });
  // Local only (.dev.vars): the local binding always succeeds, this shows the retry path instead.
  if (env.MAIL_OFF === '1') throw Object.assign(new Error('sending is off in this local run'), { code: 'E_LOCAL_OFF' });
  return env.EMAIL.send({ to: row.to_addr, from: FROM, subject: mail.subject, text: mail.text, html: mail.html });
}

/** One try of one outbox row: 'sent', 'retry', 'gave_up' or 'done' (nothing to do). */
async function attempt(env, id) {
  const row = await env.DB.prepare('SELECT * FROM outbox WHERE id = ?').bind(id).first();
  if (!row || row.status !== 'pending') return 'done';
  const tries = row.tries + 1;
  const now = new Date().toISOString();
  const giveUp = async (error) => {
    await env.DB.prepare("UPDATE outbox SET status = 'gave_up', tries = ?, last_error = ?, updated = ? WHERE id = ?").bind(tries, error, now, id).run();
    return 'gave_up';
  };
  try {
    let mail;
    if (row.who === 'confirm') {
      mail = { subject: row.subject, text: row.text, html: row.html }; // the kit's own words and a link, nothing else
    } else {
      // Built now, from the app's current schema: never from what the instance stored.
      const inst = await env.DB.prepare('SELECT app, disabled FROM instances WHERE id = ?').bind(row.instance).first();
      const a = inst && !inst.disabled ? appOf(inst.app) : null;
      if (!a || !row.payload) return giveUp('the app is not served by the kit');
      const current = await appSchema(env, inst.app);
      if (current.error) throw Object.assign(new Error(current.error), { code: 'E_APP_SCHEMA' });
      mail = composeFromPayload(JSON.parse(row.payload), current.schema, a.name);
      if (!mail) return giveUp('nothing to send under the current schema');
    }
    await deliver(env, row, mail);
    await env.DB.prepare("UPDATE outbox SET status = 'sent', tries = ?, last_error = NULL, updated = ? WHERE id = ?").bind(tries, now, id).run();
    return 'sent';
  } catch (e) {
    const error = String((e && (e.code ? `${e.code}: ${e.message}` : e.message)) || e).slice(0, 300);
    const status = tries >= MAX_TRIES ? 'gave_up' : 'pending';
    await env.DB.prepare('UPDATE outbox SET status = ?, tries = ?, last_error = ?, updated = ? WHERE id = ?').bind(status, tries, error, now, id).run();
    console.log(JSON.stringify({ mail: 'failed', id, tries, error }));
    return status === 'gave_up' ? 'gave_up' : 'retry';
  }
}

/** First try right after the request; a failure goes to the queue once, and the queue does the rest. */
async function sendNow(env, ids) {
  for (const id of ids) {
    try {
      const r = await attempt(env, id);
      if (r === 'retry' && env.MAIL_QUEUE) await env.MAIL_QUEUE.send({ id }, { delaySeconds: backoff(2) });
    } catch (e) {
      console.log(JSON.stringify({ mail: 'error', id, error: String(e && e.message) }));
    }
  }
}

/** One outbox row. Over the kit wide cap of its kind it is kept as 'skipped' with the reason and never sent;
 *  then null comes back instead of the id. */
async function queueMail(env, inst, record, who, to, mail, payload) {
  const id = randomId(12);
  const now = new Date().toISOString();
  const since = new Date(Date.now() - 864e5).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE who = ? AND created > ? AND status != 'skipped'").bind(who, since).first();
  const reason = breaker(who, n);
  await env.DB.prepare('INSERT INTO outbox (id, instance, record, who, to_addr, to_hash, subject, text, html, payload, status, tries, last_error, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
    .bind(id, inst.id, record, who, to, await addrHash(to), mail ? mail.subject : '', mail ? mail.text : '', mail ? mail.html : '', payload ? JSON.stringify(payload) : null, reason ? 'skipped' : 'pending', reason || null, now, now).run();
  if (reason) console.log(JSON.stringify({ mail: 'skipped', id, who, reason }));
  return reason ? null : id;
}

/** Emails to one address today, across every instance, of one kind. */
async function sentToday(env, to, who) {
  const since = new Date(Date.now() - 864e5).toISOString();
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM outbox WHERE to_hash = ? AND who = ? AND created > ?').bind(await addrHash(to), who, since).first();
  return n;
}

/** Outbox rows for the notify rules of one event. Returns their ids. The rules come from the app's current schema.
 *  Owner mail only to a confirmed address. Guest mail only for allowlisted apps, never for a record the owner made,
 *  at most one per record and three a day per address. The words are made when the mail is sent (attempt). */
async function notify(env, inst, collection, event, record, byOwner) {
  const a = appOf(inst.app);
  if (!a || inst.disabled) return [];
  const current = await appSchema(env, inst.app);
  if (current.error || !has(current.schema.collections, collection)) return [];
  const list = recipients(current.schema, collection, event, record.data, inst.owner_verified ? inst.owner_email : null);
  if (!list.length) return [];
  const since = new Date(Date.now() - 864e5).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE instance = ? AND created > ? AND who != 'confirm'").bind(inst.id, since).first();
  let room = Math.max(0, MAIL_PER_DAY - n);
  const ids = [];
  let guestDone = byOwner || !!(await env.DB.prepare("SELECT 1 FROM outbox WHERE record = ? AND who = 'guest' LIMIT 1").bind(record.id).first());
  for (const { to, who } of list) {
    if (room <= 0) break;
    if (who === 'guest') {
      if (guestDone) continue;
      guestDone = true;
      if (await sentToday(env, to, 'guest') >= GUEST_PER_ADDRESS) continue;
    }
    const payload = { collection, event, who, data: record.data, lang: record.lang, tz: record.tz, ownerTz: inst.tz, link: who === 'owner' ? a.shell : `${ORIGIN}/a/${inst.app}/${inst.id}/` };
    const queued = await queueMail(env, inst, record.id, who, to, null, payload);
    if (queued) ids.push(queued);
    room--;
  }
  return ids;
}

/** Sends the one confirmation of a new owner address: { ids } or { capped: true } (then nothing changes). */
async function askToConfirm(env, inst, email, origin) {
  const a = appOf(inst.app);
  if (!a) return { capped: CONFIRM_SENTENCES.sent };
  const since = new Date(Date.now() - 864e5).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox WHERE instance = ? AND who = 'confirm' AND created > ?").bind(inst.id, since).first();
  const { k } = await env.DB.prepare("SELECT COUNT(*) AS k FROM outbox WHERE who = 'confirm' AND created > ? AND status != 'skipped'").bind(since).first();
  const blocked = confirmBlocked({ perInstance: n, perInstanceTop: CONFIRM_PER_DAY, perAddress: await sentToday(env, email, 'confirm'), perAddressTop: CONFIRM_PER_ADDRESS, kitWide: k });
  if (blocked) return { capped: blocked };
  // The address and its token are saved only once the email is really queued, so the shell never promises a
  // confirmation that the kit wide breaker held back.
  const token = randomHex(16);
  const mail = composeConfirm({ appName: a.name, link: `${origin}/v/${inst.id}/${token}` });
  const queued = await queueMail(env, inst, null, 'confirm', email, mail, null);
  if (!queued) return { capped: CONFIRM_SENTENCES.kit };
  await env.DB.prepare('UPDATE instances SET owner_email = ?, owner_verified = 0, verify_hash = ? WHERE id = ?').bind(email, await sha256(token), inst.id).run();
  return { ids: [queued] };
}

async function mailState(env, inst) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { results } = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM outbox WHERE instance = ? AND created > ? GROUP BY status').bind(inst.id, since).all();
  const count = Object.fromEntries(results.map((r) => [r.status, r.n]));
  const last = await env.DB.prepare('SELECT status FROM outbox WHERE instance = ? ORDER BY created DESC LIMIT 1').bind(inst.id).first();
  const sending = !last ? 'idle' : last.status === 'sent' ? 'ok' : 'waiting';
  const state = !inst.owner_email ? 'off' : sending === 'waiting' ? 'waiting' : !inst.owner_verified ? 'unconfirmed' : sending;
  // confirmSent false: an address saved before confirmation existed; it has to be saved again to get the email.
  return { state, verified: !!inst.owner_verified, confirmSent: !!inst.owner_verified || !!inst.verify_hash, pending: count.pending || 0, sent: count.sent || 0, failed: count.gave_up || 0 };
}

// ---------------------------------------------------------------- confirming the owner address

const confirmPage = (title, body, form) => new Response(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><link rel="stylesheet" href="https://shell.lsh.dev/kit/kit.css"><style>body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}main{max-width:480px;padding:24px}</style></head><body><main class="surface"><p class="eyebrow">LogiShell</p><h1>${title}</h1><p>${body}</p>${form || ''}</main></body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });

/** GET shows a button (so a mail scanner that opens links confirms nothing), POST confirms. */
async function confirmOwner(req, env, id, token) {
  if (!INSTANCE.test(id) || !/^[0-9a-f]{32}$/.test(token)) return confirmPage('Ссылка не подходит', 'Проверьте ссылку из письма.');
  const inst = await env.DB.prepare('SELECT id, owner_email, owner_verified, verify_hash FROM instances WHERE id = ?').bind(id).first();
  const ok = inst && inst.verify_hash && same(await sha256(token), inst.verify_hash);
  if (!ok) return confirmPage(inst && inst.owner_verified ? 'Уже подтверждено' : 'Ссылка устарела', inst && inst.owner_verified ? 'Письма о новых записях приходят на этот адрес.' : 'Укажите email ещё раз, придёт новое письмо.');
  if (req.method === 'POST') {
    await env.DB.prepare('UPDATE instances SET owner_verified = 1, verify_hash = NULL WHERE id = ?').bind(id).run();
    return confirmPage('Готово', 'Письма о новых записях будут приходить на этот адрес.');
  }
  return confirmPage('Подтвердить адрес', 'Нажмите кнопку, и сюда начнут приходить письма о новых записях.', '<form method="post"><button class="primary" type="submit">Подтвердить</button></form>');
}

// ---------------------------------------------------------------- cleaning up, once a day

/** Every instance gets its app's current schema; an instance of an app the kit no longer serves is disabled
 *  (it accepts no writes and sends nothing). Data is never deleted here. Returns what it changed. */
async function resyncInstances(env) {
  const { results } = await env.DB.prepare('SELECT id, app, schema, disabled FROM instances').all();
  const current = new Map();
  const out = { checked: results.length, rewritten: 0, disabled: 0 };
  for (const inst of results) {
    if (!appOf(inst.app)) {
      if (!inst.disabled) { await env.DB.prepare('UPDATE instances SET disabled = 1 WHERE id = ?').bind(inst.id).run(); out.disabled++; }
      continue;
    }
    if (!current.has(inst.app)) current.set(inst.app, await appSchema(env, inst.app));
    const s = current.get(inst.app);
    if (s.error) continue; // try again tomorrow; mail is built from the current schema anyway
    const text = JSON.stringify(s.schema);
    if (text !== inst.schema) { await env.DB.prepare('UPDATE instances SET schema = ? WHERE id = ?').bind(text, inst.id).run(); out.rewritten++; }
  }
  return out;
}
const resync = async (env) => console.log(JSON.stringify({ resync: await resyncInstances(env) }));

async function cleanup(env) {
  const day = 864e5, now = Date.now();
  const idle = new Date(now - IDLE_DAYS * day).toISOString();
  const { results: gone } = await env.DB.prepare('SELECT id FROM instances WHERE active < ? LIMIT 500').bind(idle).all();
  for (const { id } of gone) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM outbox WHERE instance = ?').bind(id),
      env.DB.prepare('DELETE FROM records WHERE instance = ?').bind(id),
      env.DB.prepare('DELETE FROM instances WHERE id = ?').bind(id),
    ]);
  }
  await env.DB.prepare("DELETE FROM records WHERE status = 'cancelled' AND updated < ?").bind(new Date(now - CANCELLED_DAYS * day).toISOString()).run();
  await env.DB.prepare("DELETE FROM outbox WHERE status != 'pending' AND updated < ?").bind(new Date(now - 30 * day).toISOString()).run();
  await resync(env);
  // keepDays: a collection may ask for its old records to go.
  const { results: all } = await env.DB.prepare('SELECT id, schema FROM instances').all();
  for (const inst of all) {
    let schema;
    try { schema = JSON.parse(inst.schema); } catch { continue; }
    for (const [name, col] of Object.entries((schema && schema.collections) || {})) {
      if (col.single || !col.keepDays) continue;
      await env.DB.prepare("DELETE FROM records WHERE instance = ? AND collection = ? AND created < ?").bind(inst.id, name, new Date(now - col.keepDays * day).toISOString()).run();
    }
  }
  console.log(JSON.stringify({ cleanup: 'done', instancesRemoved: gone.length }));
}

// ---------------------------------------------------------------- hosted pages

const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon', woff2: 'font/woff2', webmanifest: 'application/manifest+json',
};
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

function notFoundPage() {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Не нашёл</title><p style="font:16px/1.5 system-ui;margin:40px">Такой страницы нет. Проверьте ссылку.</p>', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function page(req, env, url, appId, inst, rest) {
  const a = appOf(appId);
  if (!a || !INSTANCE.test(inst)) return notFoundPage();
  if (rest === undefined) return Response.redirect(`${url.origin}/a/${appId}/${inst}/${url.search}`, 301);
  const path = rest === '' ? 'index.html' : rest;
  const parts = path.split('/');
  if (parts.length > 5 || !parts.every((p) => SEGMENT.test(p) && p !== '..' && !p.includes('..'))) return notFoundPage();
  const ext = (path.match(/\.([a-z0-9]+)$/) || [])[1];
  const type = ext && TYPES[ext];
  if (!type) return notFoundPage();
  let r;
  try { r = await fetch(repoFile(env, a, `public/${path}`), { cf: { cacheTtl: 60, cacheEverything: true } }); } catch { r = null; }
  if (!r || !r.ok) return notFoundPage();
  return new Response(req.method === 'HEAD' ? null : r.body, {
    status: 200,
    headers: {
      'content-type': type,
      'cache-control': ext === 'html' ? 'public, max-age=30' : 'public, max-age=60',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    },
  });
}

// ---------------------------------------------------------------- API

/** A new instance of an allowlisted app. The schema is always the app's own, read from its repository: a schema
 *  sent by the caller is ignored, so nobody can make the kit mail text of their choosing. */
async function createInstance(req, env, ctx, ip, origin) {
  if (await limited(env.CREATE_LIMIT, ipKey(ip))) return fail(429, 'Слишком часто. Попробуйте через минуту.');
  const b = await body(req);
  if (b.error) return fail(400, b.error);
  const v = b.value || {};
  if (typeof v.app !== 'string' || !APP.test(v.app) || !appOf(v.app)) return fail(400, 'Такого приложения в kit нет.');
  const creator = await sha256('creator:' + ipKey(ip));
  const since = new Date(Date.now() - 864e5).toISOString();
  const { n, total } = await env.DB.prepare('SELECT SUM(creator = ?) AS n, COUNT(*) AS total FROM instances WHERE created > ?').bind(creator, since).first();
  if ((n || 0) >= INSTANCES_PER_DAY || (total || 0) >= INSTANCES_ALL_PER_DAY) return fail(429, 'На сегодня хватит новых ссылок. Попробуйте завтра.');
  const s = await appSchema(env, v.app);
  if (s.error) return fail(400, s.error);
  let ownerEmail = null;
  if (v.ownerEmail !== undefined && v.ownerEmail !== null && v.ownerEmail !== '') {
    ownerEmail = line(v.ownerEmail, 255);
    if (!isEmail(ownerEmail)) return fail(400, 'Проверьте email владельца.');
  }
  const tz = validZone(v.tz) ? v.tz : null;
  const id = randomId(10);
  const key = randomHex(24);
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO instances (id, app, key_hash, schema, owner_email, tz, created, active, creator, owner_verified) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 0)')
    .bind(id, v.app, await sha256(key), JSON.stringify(s.schema), tz, now, now, creator).run();
  if (ownerEmail) {
    const r = await askToConfirm(env, { id, app: v.app }, ownerEmail, origin);
    if (r.capped) return json({ id, key, link: `${origin}/a/${v.app}/${id}/`, emailError: r.capped }, 201);
    if (r.ids.length) ctx.waitUntil(sendNow(env, r.ids));
  }
  return json({ id, key, link: `${origin}/a/${v.app}/${id}/` }, 201);
}

async function instanceApi(req, env, ctx, ip, id, rest, origin) {
  if (!INSTANCE.test(id)) return fail(404, 'Такого нет.');
  const inst = await env.DB.prepare('SELECT * FROM instances WHERE id = ?').bind(id).first();
  if (!inst) return fail(404, 'Такого нет.');
  const key = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const owner = !!key && same(await sha256(key), inst.key_hash);
  if (key && !owner) return fail(401, 'Нет доступа.');
  const schema = JSON.parse(inst.schema);
  const m = req.method;
  // An instance of an app the kit no longer serves: readable by its owner, nothing else.
  if ((inst.disabled || !appOf(inst.app)) && !(owner && m === 'GET')) return fail(410, 'Это приложение больше не работает в kit.');
  // Owner writes are limited per instance; any use keeps the instance from expiring.
  if (owner && m !== 'GET' && await limited(env.OWNER_LIMIT, id)) return fail(429, 'Слишком часто. Попробуйте через минуту.');
  if ((owner || m !== 'GET') && (!inst.active || Date.now() - Date.parse(inst.active) > 864e5)) {
    ctx.waitUntil(env.DB.prepare('UPDATE instances SET active = ? WHERE id = ?').bind(new Date().toISOString(), id).run());
  }

  // the instance itself
  if (rest.length === 0) {
    if (!owner) return fail(401, 'Нет доступа.');
    if (m === 'GET') {
      return json({ id: inst.id, app: inst.app, schema, ownerEmail: inst.owner_email, tz: inst.tz, created: inst.created, link: appOf(inst.app) ? `${origin}/a/${inst.app}/${inst.id}/` : null, mail: await mailState(env, inst) });
    }
    if (m === 'PATCH') {
      const b = await body(req);
      if (b.error) return fail(400, b.error);
      const v = b.value || {};
      const sets = [], args = [];
      let confirm = null;
      if (v.ownerEmail !== undefined) {
        const e = v.ownerEmail ? line(v.ownerEmail, 255) : null;
        if (e && !isEmail(e)) return fail(400, 'Проверьте email владельца.');
        // A new address, or the same one not yet confirmed: one confirmation email, nothing else until then.
        if (!e) { sets.push('owner_email = NULL', 'owner_verified = 0', 'verify_hash = NULL'); }
        else if (e !== inst.owner_email || !inst.owner_verified) confirm = e;
      }
      if (v.tz !== undefined) {
        if (!validZone(v.tz)) return fail(400, 'Неизвестный часовой пояс.');
        sets.push('tz = ?'); args.push(v.tz);
      }
      if (v.schema !== undefined) {
        // Only ever the app's own schema, read again from its repository.
        const s = await appSchema(env, inst.app);
        if (s.error) return fail(400, s.error);
        sets.push('schema = ?'); args.push(JSON.stringify(s.schema));
      }
      if (sets.length) await env.DB.prepare(`UPDATE instances SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run();
      if (confirm) {
        const r = await askToConfirm(env, inst, confirm, origin);
        if (r.capped) return fail(429, r.capped, { capped: true });
        if (r.ids.length) ctx.waitUntil(sendNow(env, r.ids));
      }
      return json({ ok: true });
    }
    return fail(405, 'Так нельзя.');
  }

  if (rest[0] !== 'c' || rest.length < 2 || rest.length > 3) return fail(404, 'Не нашёл.');
  const name = rest[1];
  const col = NAME.test(name) && has(schema.collections, name) ? schema.collections[name] : null;
  if (!col) return fail(404, 'Такой коллекции нет.');

  // a single record
  if (col.single) {
    if (rest.length !== 2) return fail(404, 'Не нашёл.');
    const rid = `s_${id}_${name}`;
    if (m === 'GET') {
      if (!owner && !col.public.includes('read')) return fail(401, 'Нет доступа.');
      const row = await env.DB.prepare('SELECT data, updated, created FROM records WHERE id = ?').bind(rid).first();
      return json({ data: row ? JSON.parse(row.data) : null, updated: row ? row.updated || row.created : null });
    }
    if (m === 'PUT') {
      if (!owner) return fail(401, 'Нет доступа.');
      const b = await body(req);
      if (b.error) return fail(400, b.error);
      const s = cleanSingle(b.value && b.value.data);
      if (s.error) return fail(400, s.error);
      const now = new Date().toISOString();
      await env.DB.prepare("INSERT INTO records (id, instance, collection, data, status, created, updated) VALUES (?, ?, ?, ?, 'live', ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated")
        .bind(rid, id, name, JSON.stringify(s.data), now, now).run();
      return json({ ok: true, updated: now });
    }
    return fail(405, 'Так нельзя.');
  }

  // the list of a collection
  if (rest.length === 2) {
    if (m === 'GET') {
      if (owner) {
        const { results } = await env.DB.prepare('SELECT * FROM records WHERE instance = ? AND collection = ? ORDER BY created DESC LIMIT ?').bind(id, name, LIST_TOP).all();
        return json({ records: results.map((r) => rowRecord(r, true)) });
      }
      if (!col.public.includes('read')) return fail(401, 'Нет доступа.');
      const { results } = await env.DB.prepare("SELECT data FROM records WHERE instance = ? AND collection = ? AND status != 'cancelled' ORDER BY created DESC LIMIT ?").bind(id, name, col.max).all();
      return json({ records: results.map((r) => publicView(JSON.parse(r.data), col)) });
    }
    if (m === 'POST') {
      if (!owner && !col.public.includes('create')) return fail(401, 'Нет доступа.');
      if (!owner && await limited(env.WRITE_LIMIT, ipKey(ip))) return fail(429, 'Слишком часто. Попробуйте через минуту.');
      const b = await body(req);
      if (b.error) return fail(400, b.error);
      const v = b.value || {};
      const r = cleanRecord(v.data, col);
      if (r.error) return fail(400, r.error);
      let step = null;
      if (col.step !== null && col.step !== undefined) {
        let single = null;
        if (typeof col.step === 'string') {
          const row = await env.DB.prepare('SELECT data FROM records WHERE id = ?').bind(`s_${id}_${col.step.split('.')[0]}`).first();
          single = row ? JSON.parse(row.data) : null;
        }
        step = stepOf(col, single);
        if (step === undefined) return fail(409, 'Сейчас записаться нельзя: владелец ещё не всё настроил.');
      }
      const offGrid = onGrid(r.data, col, step);
      if (offGrid) return fail(400, offGrid, { offGrid: true });
      // Every row counts, cancelled ones too (they are removed a day after the cancel).
      const hourAgo = new Date(Date.now() - 3600e3).toISOString();
      const counts = await env.DB.prepare('SELECT SUM(collection = ?) AS here, SUM(collection = ? AND created > ? AND cancel_hash IS NOT NULL) AS hour, COUNT(*) AS rows, SUM(LENGTH(data)) AS bytes FROM records WHERE instance = ?').bind(name, name, hourAgo, id).first();
      if ((counts.here || 0) >= col.max || (counts.rows || 0) >= ROWS_TOP || (counts.bytes || 0) >= BYTES_TOP) return fail(429, 'Здесь больше нет места. Напишите владельцу.', { full: true });
      if (!owner && (counts.hour || 0) >= PUBLIC_PER_HOUR) return fail(429, 'Сейчас записаться нельзя. Попробуйте через час.');
      const cancel = owner ? null : randomHex(16);
      const record = {
        id: randomId(12), data: r.data, status: 'live', created: new Date().toISOString(),
        lang: langOf(v.lang), tz: validZone(v.tz) ? v.tz : null,
      };
      try {
        await env.DB.prepare("INSERT INTO records (id, instance, collection, data, ukey, status, created, cancel_hash, lang, tz) VALUES (?, ?, ?, ?, ?, 'live', ?, ?, ?, ?)")
          .bind(record.id, id, name, JSON.stringify(record.data), r.ukey, record.created, cancel ? await sha256(cancel) : null, record.lang, record.tz).run();
      } catch (e) {
        if (/UNIQUE constraint failed/i.test(String(e && e.message))) return fail(409, 'Это уже занято. Выберите другое.', { taken: true });
        throw e;
      }
      const ids = await notify(env, inst, name, 'create', record, owner);
      if (ids.length) ctx.waitUntil(sendNow(env, ids));
      return json({ record: { id: record.id, data: record.data, status: record.status, created: record.created }, ...(cancel ? { cancel } : {}) }, 201);
    }
    if (m === 'PUT') return fail(405, 'PUT только для одиночной записи.');
    return fail(405, 'Так нельзя.');
  }

  // one record
  const rid = rest[2];
  if (!RECORD.test(rid)) return fail(404, 'Такой записи нет.');
  const row = await env.DB.prepare('SELECT * FROM records WHERE id = ? AND instance = ? AND collection = ?').bind(rid, id, name).first();
  const token = req.headers.get('x-cancel-token') || '';
  const guest = !!row && !!token && !!row.cancel_hash && same(await sha256(token), row.cancel_hash);
  if (!owner && !guest) return fail(401, 'Нет доступа.');
  if (!row) return fail(404, 'Такой записи нет.');
  if (m === 'GET') return json({ record: rowRecord(row, owner) });

  let status;
  if (m === 'DELETE') {
    if (!owner && await limited(env.WRITE_LIMIT, ipKey(ip))) return fail(429, 'Слишком часто. Попробуйте через минуту.');
    if (!owner && row.status === 'done') return fail(409, 'Эту запись уже нельзя отменить.');
    status = 'cancelled';
  } else if (m === 'PATCH') {
    if (!owner) return fail(401, 'Нет доступа.');
    const b = await body(req);
    if (b.error) return fail(400, b.error);
    status = b.value && b.value.status;
    if (!STATUSES.includes(status)) return fail(400, `Статус: ${STATUSES.join(', ')}.`);
  } else return fail(405, 'Так нельзя.');

  if (row.status === status) return json({ ok: true, status });
  const now = new Date().toISOString();
  try {
    await env.DB.prepare('UPDATE records SET status = ?, updated = ?, cancelled_by = ? WHERE id = ?')
      .bind(status, now, status === 'cancelled' ? (owner ? 'owner' : 'guest') : null, rid).run();
  } catch (e) {
    if (/UNIQUE constraint failed/i.test(String(e && e.message))) return fail(409, 'Это уже занято другой записью.', { taken: true });
    throw e;
  }
  if (status === 'cancelled') {
    const ids = await notify(env, inst, name, 'cancel', { id: rid, data: JSON.parse(row.data), lang: row.lang, tz: row.tz }, owner);
    if (ids.length) ctx.waitUntil(sendNow(env, ids));
  }
  return json({ ok: true, status });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    const ip = req.headers.get('cf-connecting-ip') || 'local';
    try {
      if (path.startsWith('/api/')) {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
        if (path === '/api/instances' || path === '/api/instances/') {
          return req.method === 'POST' ? await createInstance(req, env, ctx, ip, url.origin) : fail(405, 'Так нельзя.');
        }
        const parts = path.split('/').filter(Boolean); // api, i, :id, ...
        if (parts[1] === 'i' && parts[2]) return await instanceApi(req, env, ctx, ip, parts[2], parts.slice(3), url.origin);
        return fail(404, 'Не нашёл.');
      }
      const a = path.match(/^\/a\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
      if (a && ['GET', 'HEAD'].includes(req.method)) return await page(req, env, url, a[1], a[2], a[3]);
      const v = path.match(/^\/v\/([^/]+)\/([^/]+)$/);
      if (v && ['GET', 'POST'].includes(req.method)) {
        if (req.method === 'POST' && await limited(env.WRITE_LIMIT, ipKey(ip))) return confirmPage('Слишком часто', 'Попробуйте через минуту.');
        return await confirmOwner(req, env, v[1], v[2]);
      }
      if (path === '/') return Response.redirect(`https://github.com/${ORG}/mini-app-kit#readme`, 302);
      return notFoundPage();
    } catch (e) {
      console.log(JSON.stringify({ error: String(e && e.stack || e) }));
      return path.startsWith('/api/') ? fail(500, 'Что-то пошло не так. Попробуйте ещё раз.') : notFoundPage();
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  },

  /** Email retries: one message per outbox row, backoff from mail.js, gives up after MAX_TRIES. */
  async queue(batch, env) {
    for (const msg of batch.messages) {
      const id = msg.body && msg.body.id;
      if (typeof id !== 'string') { msg.ack(); continue; }
      try {
        const r = await attempt(env, id);
        if (r === 'retry') {
          const row = await env.DB.prepare('SELECT tries FROM outbox WHERE id = ?').bind(id).first();
          msg.retry({ delaySeconds: backoff((row ? row.tries : 1) + 1) });
        } else msg.ack();
      } catch {
        msg.retry({ delaySeconds: 600 });
      }
    }
  },
};

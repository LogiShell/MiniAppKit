// The pure part of the kit: what a `service` block may say, and what a record must carry.
// No storage and no network here, so every rule is tested on plain values (test/schema.test.mjs).

export const TYPES = ['text', 'long', 'email', 'datetime', 'number', 'bool', 'json'];
export const CAP = { text: 200, long: 4000, email: 254, json: 32 * 1024, single: 32 * 1024, record: 16 * 1024 };
export const LIMITS = { collections: 10, fields: 30, unique: 3, notify: 10, maxDefault: 1000, maxTop: 5000, title: 80, label: 60, subject: 120, keepDaysTop: 3650 };
export const STATUSES = ['live', 'done', 'cancelled'];
const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const EMAIL = /^[^\s@?&#<>"',;:()[\]\\]+@[^\s@?&#<>"',;:()[\]\\/]+\.[^\s@?&#<>"',;:()[\]\\/]+$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** Own key only: a field or a collection called "constructor" must never find Object.prototype. */
export const has = (o, k) => !!o && Object.hasOwn(o, k);
const STEP_REF = /^([a-z][a-z0-9_]{0,31})((\.[A-Za-z][A-Za-z0-9_]{0,31}){1,4})$/;
const str = (v) => typeof v === 'string';

/** Text without control characters, trimmed, cut to max. Not a string: ''. */
export const clean = (v, max) => (str(v) ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '');
/** One line of text: also no line breaks. */
export const line = (v, max) => clean(str(v) ? v.replace(/[\r\n\t]+/g, ' ') : v, max);
export const isEmail = (v) => str(v) && v.length <= CAP.email && EMAIL.test(v);
export const validZone = (tz) => { if (!str(tz) || !tz || tz.length > 64) return false; try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
export const lang = (v) => (v === 'ru' ? 'ru' : 'en');

/** A field spec "text!" as { type, required }, or null. */
export function fieldSpec(v) {
  if (!str(v)) return null;
  const required = v.endsWith('!');
  const type = required ? v.slice(0, -1) : v;
  return TYPES.includes(type) ? { type, required } : null;
}

function only(obj, keys, where) {
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  return extra.length ? `${where}: лишнее поле «${extra[0]}».` : '';
}

function bilingual(v, where, max = LIMITS.subject) {
  if (v === undefined) return { value: undefined };
  if (!plain(v)) return { error: `${where}: нужен объект { "ru": "...", "en": "..." }.` };
  const out = {};
  for (const [k, t] of Object.entries(v)) {
    if (!['ru', 'en'].includes(k)) return { error: `${where}: язык «${k}» не поддерживается, только ru и en.` };
    if (!line(t, max)) return { error: `${where}: пустой текст.` };
    out[k] = line(t, max);
  }
  return { value: out };
}

/** A `service` block, checked and normalised: { schema } or { error } with one plain sentence. */
export function validateSchema(block) {
  if (!plain(block)) return { error: 'Нет блока service.' };
  const e0 = only(block, ['collections', 'notify'], 'service');
  if (e0) return { error: e0 };
  if (!plain(block.collections) || !Object.keys(block.collections).length) return { error: 'service: нужна хотя бы одна коллекция.' };
  const names = Object.keys(block.collections);
  if (names.length > LIMITS.collections) return { error: `service: не больше ${LIMITS.collections} коллекций.` };
  const collections = Object.create(null);
  for (const name of names) {
    const c = block.collections[name];
    const at = `коллекция «${name}»`;
    if (!NAME.test(name)) return { error: `${at}: имя из латинских букв, цифр и _, с буквы, до 32 знаков.` };
    if (!plain(c)) return { error: `${at}: нужен объект.` };
    if (c.title !== undefined && !line(c.title, LIMITS.title)) return { error: `${at}: пустой title.` };
    const title = line(c.title, LIMITS.title) || name;
    if (c.public !== undefined && (!Array.isArray(c.public) || c.public.some((p) => !['create', 'read'].includes(p)))) {
      return { error: `${at}: в public можно только "create" и "read".` };
    }
    const pub = [...new Set(c.public || [])];

    if (c.single !== undefined && c.single !== true) return { error: `${at}: single может быть только true.` };
    if (c.single) {
      const e = only(c, ['single', 'public', 'title'], at);
      if (e) return { error: e };
      if (pub.includes('create')) return { error: `${at}: одиночную запись пишет только владелец, create не подходит.` };
      collections[name] = { single: true, title, public: pub };
      continue;
    }

    const e = only(c, ['fields', 'labels', 'unique', 'public', 'publicFields', 'max', 'title', 'step', 'steps', 'keepDays'], at);
    if (e) return { error: e };
    if (!plain(c.fields) || !Object.keys(c.fields).length) return { error: `${at}: нужны поля (fields).` };
    const fieldNames = Object.keys(c.fields);
    if (fieldNames.length > LIMITS.fields) return { error: `${at}: не больше ${LIMITS.fields} полей.` };
    const fields = Object.create(null);
    for (const f of fieldNames) {
      if (!NAME.test(f)) return { error: `${at}: имя поля «${f}» из латинских букв, цифр и _, с буквы.` };
      const spec = fieldSpec(c.fields[f]);
      if (!spec) return { error: `${at}: у поля «${f}» неизвестный тип. Типы: ${TYPES.join(', ')}, со знаком ! для обязательных.` };
      fields[f] = spec;
    }
    const labels = Object.create(null);
    if (c.labels !== undefined) {
      if (!plain(c.labels)) return { error: `${at}: labels должен быть объектом.` };
      for (const [f, l] of Object.entries(c.labels)) {
        if (!has(fields, f)) return { error: `${at}: в labels поле «${f}», которого нет в fields.` };
        const pair = str(l) ? { value: { ru: line(l, LIMITS.label) } } : bilingual(l, `${at}, подпись поля «${f}»`, LIMITS.label);
        if (pair.error) return { error: pair.error };
        if (!pair.value.ru && !pair.value.en) return { error: `${at}: пустая подпись у поля «${f}».` };
        labels[f] = pair.value;
      }
    }
    const unique = c.unique === undefined ? [] : c.unique;
    if (!Array.isArray(unique) || unique.length > LIMITS.unique || new Set(unique).size !== unique.length) {
      return { error: `${at}: unique это список до ${LIMITS.unique} разных полей.` };
    }
    for (const f of unique) {
      if (!has(fields, f)) return { error: `${at}: в unique поле «${f}», которого нет в fields.` };
      if (['long', 'json'].includes(fields[f].type)) return { error: `${at}: поле «${f}» типа ${fields[f].type} не может быть в unique.` };
    }
    const publicFields = c.publicFields === undefined ? [] : c.publicFields;
    if (!Array.isArray(publicFields) || publicFields.some((f) => !str(f) || !has(fields, f))) return { error: `${at}: в publicFields только поля из fields.` };
    if (pub.includes('read') && !publicFields.length) return { error: `${at}: для public read перечисли publicFields.` };
    if (!pub.includes('read') && publicFields.length) return { error: `${at}: publicFields без "read" в public ничего не откроют.` };
    let max = LIMITS.maxDefault;
    if (c.max !== undefined) {
      if (!Number.isInteger(c.max) || c.max < 1 || c.max > LIMITS.maxTop) return { error: `${at}: max это целое от 1 до ${LIMITS.maxTop}.` };
      max = c.max;
    }
    let keepDays = null;
    if (c.keepDays !== undefined) {
      if (!Number.isInteger(c.keepDays) || c.keepDays < 1 || c.keepDays > LIMITS.keepDaysTop) return { error: `${at}: keepDays это целое от 1 до ${LIMITS.keepDaysTop}.` };
      keepDays = c.keepDays;
    }
    let steps = null;
    if (c.steps !== undefined) {
      if (!Array.isArray(c.steps) || !c.steps.length || c.steps.length > 20 || c.steps.some((x) => !Number.isInteger(x) || x < 1 || x > 1440)) return { error: `${at}: steps это список минут от 1 до 1440.` };
      if (typeof c.step !== 'string') return { error: `${at}: steps нужен только вместе с step из одиночной записи.` };
      steps = [...new Set(c.steps)];
    }
    collections[name] = { title, fields, labels, unique, public: pub, publicFields: [...new Set(publicFields)], max, keepDays, step: c.step, ...(steps ? { steps } : {}) };
  }

  // step: unique datetime fields must sit on a grid of this many minutes (counted from 1970 in UTC), so two
  // records can never be a few minutes apart. A number, or "<single collection>.<path>" read at create time.
  for (const [name, col] of Object.entries(collections)) {
    if (col.single) continue;
    const at = `коллекция «${name}»`;
    if (col.step === undefined) { col.step = null; continue; }
    if (!col.unique.some((f) => col.fields[f].type === 'datetime')) return { error: `${at}: step нужен только для unique поля типа datetime.` };
    if (Number.isInteger(col.step)) {
      if (col.step < 1 || col.step > 1440) return { error: `${at}: step это минуты от 1 до 1440.` };
      continue;
    }
    const m = str(col.step) && col.step.match(STEP_REF);
    if (!m || !has(collections, m[1]) || !collections[m[1]].single) return { error: `${at}: step это число минут или «одиночная_коллекция.путь.к.числу».` };
  }

  const notify = [];
  if (block.notify !== undefined) {
    if (!Array.isArray(block.notify) || block.notify.length > LIMITS.notify) return { error: `notify: список до ${LIMITS.notify} правил.` };
    for (const [i, rule] of block.notify.entries()) {
      const at = `notify, правило ${i + 1}`;
      if (!plain(rule)) return { error: `${at}: нужен объект.` };
      const e = only(rule, ['on', 'to'], at);
      if (e) return { error: e };
      const m = str(rule.on) && rule.on.match(/^([a-z][a-z0-9_]{0,31})\.(create|cancel)$/);
      if (!m || !has(collections, m[1]) || collections[m[1]].single) return { error: `${at}: on это «коллекция.create» или «коллекция.cancel» для коллекции с полями.` };
      const col = collections[m[1]];
      let to = rule.to;
      if (to !== 'owner') {
        const f = str(to) && to.startsWith('field:') ? to.slice(6) : '';
        if (!f || !has(col.fields, f) || col.fields[f].type !== 'email') return { error: `${at}: to это "owner" или "field:<поле типа email>".` };
        if (m[2] !== 'create') return { error: `${at}: письмо гостю (field:) только на create.` };
      }
      notify.push({ collection: m[1], event: m[2], to });
    }
  }
  if (notify.filter((r) => r.to !== 'owner').length > 1) return { error: 'notify: письмо гостю можно только одно.' };
  // Plain objects again, so the schema survives JSON as it is.
  return { schema: JSON.parse(JSON.stringify({ collections, notify })) };
}

/** One value of a field, cleaned: { value } or { error }. Empty (null, undefined, '') is { value: undefined }. */
export function cleanValue(v, spec, name) {
  if (v === null || v === undefined || v === '') return { value: undefined };
  switch (spec.type) {
    case 'text': { const t = line(v, CAP.text); return t ? { value: t } : str(v) ? { value: undefined } : { error: `Поле «${name}»: нужен текст.` }; }
    case 'long': { const t = clean(v, CAP.long); return t ? { value: t } : str(v) ? { value: undefined } : { error: `Поле «${name}»: нужен текст.` }; }
    case 'email': { const t = line(v, CAP.email + 1); return isEmail(t) ? { value: t } : { error: 'Проверьте email.' }; }
    case 'datetime': {
      if (!str(v) || !ISO.test(v.trim())) return { error: `Поле «${name}»: нужно время в формате ISO.` };
      const [y, mo, day] = v.trim().slice(0, 10).split('-').map(Number);
      if (mo < 1 || mo > 12 || day < 1 || day > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return { error: `Поле «${name}»: такого времени нет.` };
      const d = new Date(v.trim());
      if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2200) return { error: `Поле «${name}»: такого времени нет.` };
      // Whole minutes: 09:00:00.001 and 09:00 are the same time, so they clash on a unique field.
      return { value: new Date(Math.floor(d.getTime() / 60000) * 60000).toISOString() };
    }
    case 'number': { const n = typeof v === 'number' ? v : str(v) && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) ? { value: n } : { error: `Поле «${name}»: нужно число.` }; }
    case 'bool': return typeof v === 'boolean' ? { value: v } : { error: `Поле «${name}»: нужно да или нет.` };
    case 'json': {
      let size;
      try { size = new TextEncoder().encode(JSON.stringify(v)).byteLength; } catch { return { error: `Поле «${name}»: не получилось прочитать.` }; }
      return size <= CAP.json ? { value: v } : { error: `Поле «${name}»: слишком большое.` };
    }
  }
  return { error: `Поле «${name}»: неизвестный тип.` };
}

/** What someone sends for a record of a collection with fields, cleaned: { data, ukey } or { error }. */
export function cleanRecord(input, col) {
  if (!plain(input)) return { error: 'Пустой запрос.' };
  const data = {};
  for (const [name, spec] of Object.entries(col.fields)) {
    const label = (has(col.labels, name) && (col.labels[name].ru || col.labels[name].en)) || name;
    const r = cleanValue(has(input, name) ? input[name] : undefined, spec, label);
    if (r.error) return { error: r.error };
    if (r.value === undefined) {
      if (spec.required) return { error: requiredText(name, spec, label) };
      continue;
    }
    data[name] = r.value;
  }
  if (new TextEncoder().encode(JSON.stringify(data)).byteLength > CAP.record) return { error: 'Запись слишком большая.' };
  return { data, ukey: uniqueKey(data, col) };
}

function requiredText(name, spec, label) {
  if (spec.type === 'email') return 'Проверьте email.';
  if (name === 'name') return 'Напишите имя.';
  return `Заполните поле «${label}».`;
}

/** The value that must be unique among live records, or null when the collection has none or a value is missing. */
export function uniqueKey(data, col) {
  if (!col.unique.length) return null;
  const parts = col.unique.map((f) => data[f]);
  if (parts.some((p) => p === undefined)) return null;
  return JSON.stringify(parts);
}

/** An email address as one mailbox, for caps per recipient: lowercased, a +tag dropped for every domain, and for
 *  Gmail (gmail.com, googlemail.com) dots in the local part dropped and the domain made gmail.com. */
export function normalizeAddress(email) {
  const s = String(email || '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 1) return s;
  let local = s.slice(0, at).split('+')[0];
  let domain = s.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** The kit wide circuit breaker: a reason to hold an email, or ''. counts: emails of that kind in the last day. */
export const KIT_PER_DAY = { guest: 300, confirm: 100 };
export function breaker(who, count) {
  if (!Object.hasOwn(KIT_PER_DAY, who)) return '';
  return count >= KIT_PER_DAY[who] ? `kit wide cap: ${KIT_PER_DAY[who]} ${who} emails a day` : '';
}

/** Why a confirmation email cannot go out now, as the sentence the owner sees, or ''. Nothing is saved then. */
export const CONFIRM_SENTENCES = {
  sent: 'Письмо для подтверждения сегодня уже отправлено. Попробуйте завтра.',
  kit: 'Сегодня письма для подтверждения закончились. Попробуйте завтра.',
};
export function confirmBlocked({ perInstance, perInstanceTop, perAddress, perAddressTop, kitWide }) {
  if (perInstance >= perInstanceTop || perAddress >= perAddressTop) return CONFIRM_SENTENCES.sent;
  if (breaker('confirm', kitWide)) return CONFIRM_SENTENCES.kit;
  return '';
}

/** The key for per address limits: an IPv4 address as is, an IPv6 address by its /64 (one home or one server
 *  usually holds a whole /64, so counting single v6 addresses would not limit anything). */
export function ipKey(ip) {
  if (!ip || !ip.includes(':')) return ip || 'local';
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** The step of a collection in minutes: its number, or the number found in a single record (read by the caller
 *  and passed as `single`). null: no step. undefined: the step is declared but cannot be read yet. */
export function stepOf(col, single) {
  if (col.step === null || col.step === undefined) return null;
  if (Number.isInteger(col.step)) return col.step;
  let v = single;
  for (const k of col.step.split('.').slice(1)) v = v && typeof v === 'object' && has(v, k) ? v[k] : undefined;
  if (col.steps && !col.steps.includes(v)) return undefined;
  return Number.isInteger(v) && v >= 1 && v <= 1440 ? v : undefined;
}

/** Unique datetime fields on the grid of `step` minutes, or a sentence. */
export function onGrid(data, col, step) {
  if (!step) return '';
  for (const f of col.unique) {
    if (col.fields[f].type !== 'datetime' || data[f] === undefined) continue;
    if ((Date.parse(data[f]) / 60000) % step !== 0) return 'Это время нельзя выбрать. Выберите время из списка.';
  }
  return '';
}

/** A single record: any JSON object up to CAP.single. */
export function cleanSingle(input) {
  if (!plain(input)) return { error: 'Нужен объект.' };
  let text;
  try { text = JSON.stringify(input); } catch { return { error: 'Не получилось прочитать.' }; }
  if (new TextEncoder().encode(text).byteLength > CAP.single) return { error: 'Слишком большая запись.' };
  return { data: JSON.parse(text) };
}

/** What the public may see of a record: only publicFields. */
export function publicView(data, col) {
  const out = {};
  for (const f of col.publicFields) if (data[f] !== undefined) out[f] = data[f];
  return out;
}

/** Which notify rules fire for an event, with the address each one goes to. Owner without email: skipped. */
export function recipients(schema, collection, event, data, ownerEmail) {
  const out = [];
  for (const rule of schema.notify) {
    if (rule.collection !== collection || rule.event !== event) continue;
    const to = rule.to === 'owner' ? ownerEmail : data[rule.to.slice(6)];
    if (to && isEmail(to)) out.push({ rule, to, who: rule.to === 'owner' ? 'owner' : 'guest' });
  }
  return out;
}

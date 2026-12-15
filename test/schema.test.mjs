import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSchema, cleanRecord, cleanSingle, publicView, recipients, uniqueKey, fieldSpec, stepOf, onGrid, ipKey, normalizeAddress, breaker, KIT_PER_DAY, confirmBlocked, CONFIRM_SENTENCES } from '../src/schema.js';

const SLOTS = {
  collections: {
    bookings: {
      title: 'Брони',
      fields: { start: 'datetime!', name: 'text!', email: 'email!', company: 'text', note: 'long' },
      labels: { start: 'Когда', name: { ru: 'Имя', en: 'Name' } },
      unique: ['start'],
      public: ['create', 'read'],
      publicFields: ['start'],
    },
    config: { single: true, public: ['read'] },
  },
  notify: [
    { on: 'bookings.create', to: 'owner' },
    { on: 'bookings.create', to: 'field:email' },
    { on: 'bookings.cancel', to: 'owner' },
  ],
};
const ok = () => validateSchema(SLOTS).schema;

test('a valid block comes back normalised', () => {
  const s = ok();
  assert.deepEqual(s.collections.bookings.fields.start, { type: 'datetime', required: true });
  assert.deepEqual(s.collections.bookings.fields.company, { type: 'text', required: false });
  assert.equal(s.collections.bookings.max, 1000);
  assert.deepEqual(s.collections.config, { single: true, title: 'config', public: ['read'] });
  assert.deepEqual(s.collections.bookings.labels, { start: { ru: 'Когда' }, name: { ru: 'Имя', en: 'Name' } });
  assert.equal(s.notify.length, 3);
  assert.deepEqual(s.notify[1], { collection: 'bookings', event: 'create', to: 'field:email' });
});

test('field specs: known types only, ! for required', () => {
  assert.deepEqual(fieldSpec('json'), { type: 'json', required: false });
  assert.equal(fieldSpec('string'), null);
  assert.equal(fieldSpec('text!!'), null);
  assert.equal(fieldSpec(5), null);
});

test('bad blocks give one plain sentence each', () => {
  const bad = (block, re) => { const r = validateSchema(block); assert.ok(r.error, JSON.stringify(block)); assert.match(r.error, re); };
  bad(null, /service/);
  bad({ collections: {} }, /хотя бы одна/);
  bad({ collections: { a: { fields: { x: 'text' } } }, extra: 1 }, /лишнее поле «extra»/);
  bad({ collections: { Bad: { fields: { x: 'text' } } } }, /латинских/);
  bad({ collections: { a: { fields: { x: 'string' } } } }, /неизвестный тип/);
  bad({ collections: { a: { fields: { 'x-y': 'text' } } } }, /имя поля/);
  bad({ collections: { a: { fields: {} } } }, /нужны поля/);
  bad({ collections: { a: { fields: { x: 'text' }, unique: ['y'] } } }, /unique поле «y»/);
  bad({ collections: { a: { fields: { x: 'long' }, unique: ['x'] } } }, /не может быть в unique/);
  bad({ collections: { a: { fields: { x: 'text' }, public: ['delete'] } } }, /только "create" и "read"/);
  bad({ collections: { a: { fields: { x: 'text' }, public: ['read'] } } }, /перечисли publicFields/);
  bad({ collections: { a: { fields: { x: 'text' }, publicFields: ['x'] } } }, /ничего не откроют/);
  bad({ collections: { a: { fields: { x: 'text' }, max: 0 } } }, /max/);
  bad({ collections: { a: { fields: { x: 'text' }, labels: { y: 'Y' } } } }, /labels поле «y»/);
  bad({ collections: { a: { single: true, fields: { x: 'text' } } } }, /лишнее поле «fields»/);
  bad({ collections: { a: { single: true, public: ['create'] } } }, /только владелец/);
  bad({ collections: { a: { fields: { x: 'text' } } }, notify: [{ on: 'b.create', to: 'owner' }] }, /notify, правило 1/);
  bad({ collections: { a: { fields: { x: 'text' } } }, notify: [{ on: 'a.update', to: 'owner' }] }, /notify/);
  bad({ collections: { a: { fields: { x: 'text' } } }, notify: [{ on: 'a.create', to: 'field:x' }] }, /типа email/);
  bad({ collections: { a: { fields: { x: 'text' } } }, notify: [{ on: 'a.create', to: 'owner', subject: { ru: 'Привет' } }] }, /лишнее поле «subject»/);
  bad({ collections: { a: { fields: { e: 'email' } } }, notify: [{ on: 'a.cancel', to: 'field:e' }] }, /только на create/);
  bad({ collections: { a: { fields: { e: 'email', f: 'email' } } }, notify: [{ on: 'a.create', to: 'field:e' }, { on: 'a.create', to: 'field:f' }] }, /только одно/);
  bad({ collections: { a: { fields: { x: 'text' }, unique: ['constructor'] } } }, /unique поле «constructor»/);
  bad({ collections: { a: { fields: { x: 'text' }, labels: { toString: 'X' } } } }, /labels поле «toString»/);
  bad({ collections: { a: { fields: { x: 'text' }, publicFields: ['hasOwnProperty'], public: ['read'] } } }, /publicFields/);
  bad({ collections: { a: { fields: { e: 'email' } } }, notify: [{ on: 'constructor.create', to: 'owner' }] }, /notify/);
  bad({ collections: { a: { fields: { t: 'datetime' }, unique: ['t'], step: 0 } } }, /step/);
  bad({ collections: { a: { fields: { t: 'datetime' }, step: 15 } } }, /unique поля типа datetime/);
  bad({ collections: { a: { fields: { t: 'datetime' }, unique: ['t'], step: 'nope.x' } } }, /одиночная/);
  bad({ collections: { a: { fields: { x: 'text' }, keepDays: 0 } } }, /keepDays/);
  const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`c${i}`, { single: true }]));
  bad({ collections: many }, /не больше 10/);
  const wide = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f${i}`, 'text']));
  bad({ collections: { a: { fields: wide } } }, /не больше 30/);
});

test('a record: unknown fields dropped, required ones present, types checked', () => {
  const col = ok().collections.bookings;
  const r = cleanRecord({ start: '2026-12-15T10:00:00+01:00', name: '  Анна ', email: 'anna@example.com', note: 'a\nb', evil: '<script>' }, col);
  assert.deepEqual(r.data, { start: '2026-12-15T09:00:00.000Z', name: 'Анна', email: 'anna@example.com', note: 'a\nb' });
  assert.equal(r.ukey, '["2026-12-15T09:00:00.000Z"]');
  assert.match(cleanRecord({ start: '2026-12-15T09:00:00Z', email: 'a@b.co' }, col).error, /имя/);
  assert.match(cleanRecord({ start: '2026-12-15T09:00:00Z', name: 'A', email: 'nope' }, col).error, /email/);
  assert.match(cleanRecord({ start: '2026-12-15T09:00:00Z', name: 'A' }, col).error, /email/);
  assert.match(cleanRecord({ start: 'tomorrow', name: 'A', email: 'a@b.co' }, col).error, /ISO/);
  assert.match(cleanRecord({ start: '2026-02-31T09:00:00Z', name: 'A', email: 'a@b.co' }, col).error, /Когда/);
  assert.match(cleanRecord({ name: 'A', email: 'a@b.co' }, col).error, /Когда/);
  assert.equal(cleanRecord('x', col).error, 'Пустой запрос.');
});

test('the same instant in two spellings is one unique key', () => {
  const col = ok().collections.bookings;
  const a = cleanRecord({ start: '2026-12-15T09:00Z', name: 'A', email: 'a@b.co' }, col);
  const b = cleanRecord({ start: '2026-12-15T10:00:00.000+01:00', name: 'B', email: 'b@b.co' }, col);
  assert.equal(a.ukey, b.ukey);
});

test('caps: text 200, long 4000, numbers, bools, json', () => {
  const col = validateSchema({ collections: { a: { fields: { t: 'text', l: 'long', n: 'number', b: 'bool', j: 'json' } } } }).schema.collections.a;
  const r = cleanRecord({ t: 'x'.repeat(500), l: 'y'.repeat(9000), n: '42', b: false, j: { a: [1, 2] } }, col);
  assert.equal(r.data.t.length, 200);
  assert.equal(r.data.l.length, 4000);
  assert.equal(r.data.n, 42);
  assert.equal(r.data.b, false);
  assert.deepEqual(r.data.j, { a: [1, 2] });
  assert.equal(r.ukey, null);
  assert.match(cleanRecord({ n: 'abc' }, col).error, /число/);
  assert.match(cleanRecord({ b: 'yes' }, col).error, /да или нет/);
  assert.match(cleanRecord({ j: 'z'.repeat(40000) }, col).error, /большое/);
  assert.match(cleanRecord({ t: 5 }, col).error, /текст/);
});

test('single records: an object up to 32 KB', () => {
  assert.deepEqual(cleanSingle({ a: 1 }).data, { a: 1 });
  assert.ok(cleanSingle([1]).error);
  assert.ok(cleanSingle({ a: 'x'.repeat(40000) }).error);
});

test('the public sees only publicFields', () => {
  const col = ok().collections.bookings;
  assert.deepEqual(publicView({ start: 's', name: 'Анна', email: 'a@b.co' }, col), { start: 's' });
});

test('notify: owner without email is skipped, the guest gets the field address', () => {
  const s = ok();
  const data = { start: 's', name: 'Анна', email: 'anna@example.com' };
  assert.deepEqual(recipients(s, 'bookings', 'create', data, null).map((x) => [x.who, x.to]), [['guest', 'anna@example.com']]);
  assert.deepEqual(recipients(s, 'bookings', 'create', data, 'o@x.co').map((x) => x.who), ['owner', 'guest']);
  assert.deepEqual(recipients(s, 'bookings', 'cancel', data, 'o@x.co').map((x) => x.who), ['owner']);
  assert.deepEqual(recipients(s, 'config', 'create', data, 'o@x.co'), []);
});

test('uniqueKey needs every unique field', () => {
  const col = validateSchema({ collections: { a: { fields: { d: 'text', t: 'text' }, unique: ['d', 't'] } } }).schema.collections.a;
  assert.equal(uniqueKey({ d: '1', t: '2' }, col), '["1","2"]');
  assert.equal(uniqueKey({ d: '1' }, col), null);
});

test('datetimes are whole minutes, so 09:00:00.001 clashes with 09:00', () => {
  const col = ok().collections.bookings;
  const a = cleanRecord({ start: '2026-12-15T09:00:00.001Z', name: 'A', email: 'a@b.co' }, col);
  const b = cleanRecord({ start: '2026-12-15T09:00:59Z', name: 'B', email: 'b@b.co' }, col);
  assert.equal(a.data.start, '2026-12-15T09:00:00.000Z');
  assert.equal(a.ukey, b.ukey);
});

test('step: a number or a path into a single record; off the grid is refused', () => {
  const s = validateSchema({ collections: { b: { fields: { t: 'datetime!' }, unique: ['t'], step: 'config.settings.duration' }, config: { single: true } } }).schema;
  const col = s.collections.b;
  assert.equal(stepOf(col, { settings: { duration: 30 } }), 30);
  assert.equal(stepOf(col, null), undefined);
  assert.equal(stepOf(col, { settings: { duration: '30' } }), undefined);
  assert.equal(stepOf(col, { settings: { constructor: 1 } }), undefined);
  assert.equal(onGrid({ t: '2026-12-15T09:30:00.000Z' }, col, 30), '');
  assert.match(onGrid({ t: '2026-12-15T09:15:00.000Z' }, col, 30), /нельзя/);
  const fixed = validateSchema({ collections: { b: { fields: { t: 'datetime!' }, unique: ['t'], step: 15, keepDays: 90 } } }).schema.collections.b;
  assert.equal(stepOf(fixed, null), 15);
  assert.equal(fixed.keepDays, 90);
  assert.equal(stepOf(validateSchema({ collections: { b: { fields: { t: 'datetime!' }, unique: ['t'] } } }).schema.collections.b, null), null);
});

test('a field called constructor is a field like any other', () => {
  const col = validateSchema({ collections: { constructor: { fields: { constructor: 'text', x: 'text' }, unique: ['constructor'] } } }).schema.collections.constructor;
  assert.deepEqual(cleanRecord({ x: 'a' }, col).data, { x: 'a' });
  assert.deepEqual(cleanRecord({ constructor: 'b' }, col).data, { constructor: 'b' });
});

test('per address keys: IPv4 as is, IPv6 by its /64', () => {
  assert.equal(ipKey('203.0.113.7'), '203.0.113.7');
  assert.equal(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(ipKey('2001:0db8:0001:0002::1'), '2001:db8:1:2::/64');
  assert.equal(ipKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(ipKey('::1'), '0:0:0:0::/64');
  assert.equal(ipKey(''), 'local');
});

test('steps: the value read from the single record must be one of the allowed lengths', () => {
  const col = validateSchema({ collections: { b: { fields: { t: 'datetime!' }, unique: ['t'], step: 'config.settings.duration', steps: [15, 30, 45, 60] }, config: { single: true } } }).schema.collections.b;
  assert.equal(stepOf(col, { settings: { duration: 45 } }), 45);
  assert.equal(stepOf(col, { settings: { duration: 1 } }), undefined);
  assert.equal(stepOf(col, { settings: { duration: 20 } }), undefined);
  assert.match(validateSchema({ collections: { b: { fields: { t: 'datetime!' }, unique: ['t'], step: 15, steps: [15] } } }).error, /steps/);
});

test('one mailbox, one cap: plus tags and Gmail dots do not make new addresses', () => {
  assert.equal(normalizeAddress(' Anna+promo@Example.COM '), 'anna@example.com');
  assert.equal(normalizeAddress('a.n.n.a+x@gmail.com'), 'anna@gmail.com');
  assert.equal(normalizeAddress('A.nna@googlemail.com'), 'anna@gmail.com');
  assert.equal(normalizeAddress('a.nna@example.com'), 'a.nna@example.com'); // dots matter outside Gmail
  assert.equal(normalizeAddress('first.last+1+2@sub.gmail.com'), 'first.last@sub.gmail.com');
});

test('kit wide breaker: 300 guest and 100 confirmation emails a day', () => {
  assert.equal(breaker('guest', 299), '');
  assert.match(breaker('guest', 300), /300 guest/);
  assert.equal(breaker('confirm', 99), '');
  assert.match(breaker('confirm', 100), /100 confirm/);
  assert.equal(breaker('owner', 10000), '');
  assert.deepEqual(KIT_PER_DAY, { guest: 300, confirm: 100 });
});

test('a confirmation held back says why, and the kit wide breaker has its own sentence', () => {
  const base = { perInstance: 0, perInstanceTop: 3, perAddress: 0, perAddressTop: 1, kitWide: 0 };
  assert.equal(confirmBlocked(base), '');
  assert.equal(confirmBlocked({ ...base, perAddress: 1 }), CONFIRM_SENTENCES.sent);
  assert.equal(confirmBlocked({ ...base, perInstance: 3 }), CONFIRM_SENTENCES.sent);
  assert.equal(confirmBlocked({ ...base, kitWide: 100 }), 'Сегодня письма для подтверждения закончились. Попробуйте завтра.');
  assert.equal(confirmBlocked({ ...base, kitWide: 99 }), '');
});

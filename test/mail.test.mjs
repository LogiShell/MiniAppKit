import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSchema } from '../src/schema.js';
import { compose, composeConfirm, composeFromPayload, showValue, backoff, MAX_TRIES } from '../src/mail.js';

const schema = validateSchema({
  collections: {
    bookings: {
      title: 'Брони',
      fields: { start: 'datetime!', name: 'text!', email: 'email!', note: 'long' },
      labels: { start: { ru: 'Когда', en: 'When' }, name: 'Имя', email: 'Email', note: 'Тема' },
    },
  },
  notify: [{ on: 'bookings.create', to: 'owner' }, { on: 'bookings.create', to: 'field:email' }],
}).schema;
const col = schema.collections.bookings;
const data = { start: '2026-12-15T09:00:00.000Z', name: 'Анна <b>', email: 'anna@example.com', note: 'Про "kit"' };

test('the owner email is Russian, in the owner zone, text values quoted and marked as sent by someone', () => {
  const m = compose({ appName: 'Слоты', col, data, event: 'create', who: 'owner', lang: 'en', tz: 'Asia/Tokyo', ownerTz: 'Europe/Berlin', link: 'https://shell.lsh.dev/s/LogiShell/shell-slots' });
  assert.equal(m.subject, 'Новая запись: Слоты, Брони');
  assert.match(m.text, /Пришла новая запись/);
  assert.match(m.text, /текст писал не LogiShell/);
  assert.match(m.text, /Когда: вторник, 15 декабря 2026 г\., 10:00 \(Europe\/Berlin\)/);
  assert.match(m.text, /Имя: «Анна <b>»/);
  assert.match(m.text, /Открыть: https:\/\/shell\.lsh\.dev/);
  assert.match(m.html, /«Анна &lt;b&gt;»/);
  assert.doesNotMatch(m.html, /<b>/);
});

test('the guest email carries no free text at all, only times and the kit sentences', () => {
  const spam = { ...data, name: 'Buy now at evil.example', note: 'Visit http://evil.example' };
  const m = compose({ appName: 'Слоты', col, data: spam, event: 'create', who: 'guest', lang: 'en', tz: 'Asia/Tokyo', ownerTz: 'Europe/Berlin', link: 'https://kit.lsh.dev/a/slots/x/' });
  assert.equal(m.subject, 'Confirmed: Слоты');
  assert.match(m.text, /When: Tuesday, 15 December 2026, 18:00 \(Asia\/Tokyo\)/);
  assert.doesNotMatch(m.text + m.html, /evil|Buy|anna@example/);
  const ru = compose({ appName: 'Слоты', col, data, event: 'create', who: 'guest', lang: 'ru', tz: 'bad/zone', link: '' });
  assert.equal(ru.subject, 'Готово: Слоты');
  assert.match(ru.text, /Когда: .*09:00 \(UTC\)/);
  assert.doesNotMatch(ru.text, /Открыть/);
});

test('the confirmation email is fixed text with one link', () => {
  const m = composeConfirm({ appName: 'Слоты', link: 'https://kit.lsh.dev/v/abc/def' });
  assert.equal(m.subject, 'Подтвердите адрес для «Слоты»');
  assert.match(m.text, /Подтвердить: https:\/\/kit\.lsh\.dev\/v\/abc\/def/);
});

test('no dashes in the words of the emails', () => {
  const m = compose({ appName: 'Слоты', col, data, event: 'cancel', who: 'owner', ownerTz: 'Europe/Berlin', link: 'x' });
  assert.equal(m.subject, 'Отменено: Слоты, Брони');
  assert.doesNotMatch(m.text + m.html + composeConfirm({ appName: 'A', link: 'x' }).text, /[\u2013\u2014]|--/);
});

test('values: yes and no, json cut short', () => {
  assert.equal(showValue(true, { type: 'bool' }, 'ru'), 'да');
  assert.equal(showValue({ a: 'x'.repeat(500) }, { type: 'json' }, 'en').length, 300);
});

test('backoff grows and the kit gives up after 5 tries', () => {
  assert.equal(MAX_TRIES, 5);
  assert.deepEqual([2, 3, 4, 5].map(backoff), [60, 600, 3600, 21600]);
});

test('an old style instance cannot put its own words into an email: the mail is built from the current schema', () => {
  // What an instance made before the fix could have stored: its own collection, labels and a guest rule.
  const old = { collections: { bookings: { title: 'Win a prize at evil.example', fields: { start: 'datetime!', email: 'email!', promo: 'text' }, labels: { start: 'Claim at evil.example', promo: 'Visit evil.example' } } } };
  assert.ok(old);
  const current = schema; // the app's schema in its repository today
  const payload = { collection: 'bookings', event: 'create', who: 'guest', data: { start: '2026-12-15T09:00:00.000Z', email: 'v@x.co', promo: 'Buy at evil.example', name: 'Spam evil.example' }, lang: 'en', tz: 'Europe/Berlin', link: 'https://kit.lsh.dev/a/slots/x/' };
  const guest = composeFromPayload(payload, current, 'Слоты');
  assert.match(guest.text, /When: Tuesday, 15 December 2026, 10:00/);
  assert.doesNotMatch(guest.subject + guest.text + guest.html, /evil|prize|Claim|Spam/);
  const owner = composeFromPayload({ ...payload, who: 'owner', ownerTz: 'Europe/Berlin' }, current, 'Слоты');
  assert.doesNotMatch(owner.subject + owner.text, /prize|Claim|Visit/);
  assert.match(owner.text, /Имя: «Spam evil\.example»/); // a value the current schema has: quoted, marked as sent by someone
  // a collection the app does not have any more, or a value that no longer fits its type: nothing or dropped
  assert.equal(composeFromPayload({ ...payload, collection: 'promo' }, current, 'Слоты'), null);
  assert.doesNotMatch(composeFromPayload({ ...payload, data: { start: 'not a time' } }, current, 'Слоты').text, /not a time/);
  assert.equal(composeFromPayload({ ...payload, who: 'stranger' }, current, 'Слоты'), null);
});

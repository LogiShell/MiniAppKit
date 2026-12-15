import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSchema } from '../src/schema.js';
import { compose, showValue, backoff, MAX_TRIES } from '../src/mail.js';

const schema = validateSchema({
  collections: {
    bookings: {
      title: 'Брони',
      fields: { start: 'datetime!', name: 'text!', email: 'email!', note: 'long' },
      labels: { start: { ru: 'Когда', en: 'When' }, name: 'Имя', email: 'Email', note: 'Тема' },
    },
  },
  notify: [{ on: 'bookings.create', to: 'owner' }, { on: 'bookings.create', to: 'field:email', subject: { ru: 'Встреча назначена', en: 'Your meeting is booked' } }],
}).schema;
const col = schema.collections.bookings;
const data = { start: '2026-12-15T09:00:00.000Z', name: 'Анна <b>', email: 'anna@example.com', note: 'Про "kit"' };

test('the owner email is Russian, in the owner zone, with labels and the shell link', () => {
  const m = compose({ appName: 'Слоты', col, data, event: 'create', who: 'owner', rule: schema.notify[0], lang: 'en', tz: 'Asia/Tokyo', ownerTz: 'Europe/Berlin', link: 'https://shell.lsh.dev/s/LogiShell/shell-slots' });
  assert.equal(m.subject, 'Новая запись: Слоты, Брони');
  assert.match(m.text, /Пришла новая запись/);
  assert.match(m.text, /Когда: вторник, 15 декабря 2026 г\., 10:00 \(Europe\/Berlin\)/);
  assert.match(m.text, /Открыть: https:\/\/shell\.lsh\.dev/);
  assert.match(m.html, /Анна &lt;b&gt;/);
  assert.doesNotMatch(m.html, /<b>/);
  assert.match(m.html, /Про &quot;kit&quot;/);
});

test('the guest email is in the language and zone the app passed', () => {
  const m = compose({ appName: 'Слоты', col, data, event: 'create', who: 'guest', rule: schema.notify[1], lang: 'en', tz: 'Asia/Tokyo', ownerTz: 'Europe/Berlin', link: 'https://kit.lsh.dev/a/slots/x/' });
  assert.equal(m.subject, 'Your meeting is booked');
  assert.match(m.text, /Thank you/);
  assert.match(m.text, /When: Tuesday, 15 December 2026, 18:00 \(Asia\/Tokyo\)/);
  assert.match(m.text, /Name: Анна/);
  const ru = compose({ appName: 'Слоты', col, data, event: 'create', who: 'guest', rule: schema.notify[1], lang: 'ru', tz: 'bad/zone', link: '' });
  assert.equal(ru.subject, 'Встреча назначена');
  assert.match(ru.text, /Когда: .*09:00 \(UTC\)/);
  assert.doesNotMatch(ru.text, /Открыть/);
});

test('no dashes in the words of the emails', () => {
  const m = compose({ appName: 'Слоты', col, data, event: 'cancel', who: 'owner', rule: {}, ownerTz: 'Europe/Berlin', link: 'x' });
  assert.equal(m.subject, 'Отменено: Слоты, Брони');
  assert.doesNotMatch(m.text + m.html, /[–—]|--/);
});

test('values: yes and no, json cut short', () => {
  assert.equal(showValue(true, { type: 'bool' }, 'ru'), 'да');
  assert.equal(showValue({ a: 'x'.repeat(500) }, { type: 'json' }, 'en').length, 300);
});

test('backoff grows and the kit gives up after 5 tries', () => {
  assert.equal(MAX_TRIES, 5);
  assert.deepEqual([2, 3, 4, 5].map(backoff), [60, 600, 3600, 21600]);
});

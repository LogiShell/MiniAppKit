import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSchema } from '../src/schema.js';
import { compose, composeConfirm, showValue, backoff, MAX_TRIES } from '../src/mail.js';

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

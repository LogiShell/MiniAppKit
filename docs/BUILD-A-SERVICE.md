# Build a service in under an hour

A recipe for an agent: a Calendly like mini app (bookings, sign ups, a waiting list, an RSVP) made as content. No
server of its own. The kit at kit.lsh.dev keeps the records, sends the emails and serves the public page.

## What you make

One public repository in the LogiShell GitHub org, for example `LogiShell/shell-rsvp`:

```
logishell.json      the shell, its tools, and the service block
manage.html         a shell tool for the owner (kit CSS, see the logishell-shell skill)
public/index.html   the page a guest opens: https://kit.lsh.dev/a/<app>/<instance>/
public/page.js      its script (relative paths only, everything lives in public/)
```

Rules of the shell pages are in the `logishell-shell` skill: `lsh://kit/kit.css`, colours only from its variables,
no build step, no CDN. The public page links `https://shell.lsh.dev/kit/kit.css` instead.

## Steps

1. Write the `service` block (format in the kit's README). Check it before you push:
   `node -e "import('<kit>/src/schema.js').then(m => console.log(m.validateSchema(require('./logishell.json').service)))"`
2. Add one line to `src/apps.js` of the kit (`rsvp: { repo: 'shell-rsvp', name: 'Встреча', shell: 'https://shell.lsh.dev/s/LogiShell/shell-rsvp' }`),
   push and deploy the kit. Without this line the kit does not serve your pages and does not read your schema.
3. Owner tool: make the instance once, keep `{ id, key }` in `localStorage`, put the config, list records.
4. Public page: read the instance id from the path, read public data, create a record, keep the cancel token.
5. Run the kit locally (README, "Work on it") with `PAGES_FROM`, walk it headless, then push `main`.

## One complete example: an RSVP

`logishell.json`:

```json
{
  "id": "rsvp",
  "name": "Встреча",
  "version": "0.1.0",
  "tools": [{ "id": "manage", "title": "Гости", "icon": "✓", "description": "Ссылка на запись и список гостей.", "page": "manage.html" }],
  "shells": [{ "id": "main", "title": "Встреча", "description": "Кто придёт.", "tools": ["manage"], "home": "manage" }],
  "service": {
    "collections": {
      "guests": {
        "title": "Гости",
        "fields": { "name": "text!", "email": "email!", "plus_one": "bool" },
        "labels": { "name": { "ru": "Имя", "en": "Name" }, "plus_one": { "ru": "Плюс один", "en": "Plus one" } },
        "unique": ["email"],
        "public": ["create"],
        "max": 200
      },
      "event": { "single": true, "public": ["read"] }
    },
    "notify": [
      { "on": "guests.create", "to": "owner" },
      { "on": "guests.create", "to": "field:email" }
    ]
  }
}
```

The owner tool (`manage.html`, script part):

```js
const KIT = 'https://kit.lsh.dev';
const me = () => JSON.parse(localStorage.getItem('rsvp.instance') || 'null');
async function kit(path, opts = {}) {
  const i = me();
  const r = await fetch(KIT + path, { ...opts, headers: { 'content-type': 'application/json', ...(i ? { authorization: 'Bearer ' + i.key } : {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || 'Сервер не ответил. Попробуй ещё раз.');
  return body;
}
async function start(ownerEmail, event) {
  const made = await kit('/api/instances', { method: 'POST', body: JSON.stringify({ app: 'rsvp', ownerEmail, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
  localStorage.setItem('rsvp.instance', JSON.stringify(made));          // { id, key, link }
  await kit(`/api/i/${made.id}/c/event`, { method: 'PUT', body: JSON.stringify({ data: event }) });
  return made.link;                                                     // https://kit.lsh.dev/a/rsvp/<id>/
}
const guests = async () => (await kit(`/api/i/${me().id}/c/guests`)).records;   // { id, data, status, created }
const cancel = (rid) => kit(`/api/i/${me().id}/c/guests/${rid}`, { method: 'DELETE' });
const mail = async () => (await kit(`/api/i/${me().id}`)).mail.state;          // ok, idle, waiting, off
```

When `mail()` is `waiting`, say "письма пока не отправляются" in the tool, never an error.

The public page (`public/page.js`):

```js
const id = (location.pathname.match(/\/a\/[a-z0-9-]+\/([a-km-np-z2-9]{10})/) || [])[1];
const api = async (path, opts = {}) => {
  const r = await fetch(`/api/i/${id}${path}`, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const event = (await api('/c/event')).body.data;                     // null until the owner put it
async function join(name, email, plusOne) {
  const lang = /^ru/i.test(navigator.language) ? 'ru' : 'en';
  const r = await api('/c/guests', { method: 'POST', body: JSON.stringify({ data: { name, email, plus_one: plusOne }, lang, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
  if (r.status === 409) return 'already';                             // unique email: already on the list
  if (r.status !== 201) return r.body.error;                          // a short Russian sentence
  localStorage.setItem(`rsvp.${id}`, JSON.stringify({ rid: r.body.record.id, cancel: r.body.cancel }));
  return 'ok';
}
async function leave() {
  const mine = JSON.parse(localStorage.getItem(`rsvp.${id}`));
  await api(`/c/guests/${mine.rid}`, { method: 'DELETE', headers: { 'x-cancel-token': mine.cancel } });
}
```

`public/index.html` loads it as a module with a relative path (`<script type="module" src="page.js">`), because
the page lives at `/a/rsvp/<id>/` and the script uses `await` at the top.

## What the kit does not do

* It checks types, sizes and uniqueness, not meaning: opening hours, prices, "only Fridays" live in your pages.
  Say so in your app's README. Choose `unique` so that the clash that matters is a clash of one value (Slots
  steps starts by the meeting length, so a unique `start` is enough).
* Public read shows only `publicFields` of live records. Never list a private field there.
* Emails are the kit's own words. The owner gets mail only after confirming the address (one email with a link);
  the guest gets one email per record with times only, never the text they typed. Show `mail.state` calmly:
  `unconfirmed` means "подтверди адрес по ссылке из письма", `waiting` means "письма пока не отправляются".
* For time slots, give the collection a `step` (for example `"config.settings.duration"`) and offer only starts
  that are whole multiples of it since 1970 in UTC; the kit refuses others.
* No accounts for guests: the cancel token is the guest's proof. Keep it in the guest's `localStorage`.

# Mini app kit

One shared backend for LogiShell mini apps, at **kit.lsh.dev**. A mini app (a shell made as content: a repository
with `logishell.json`, tool pages and a `public/` folder) declares a `service` block and gets, without a server of
its own:

* records in collections (bookings, sign ups, answers), with uniqueness, so two guests never take the same slot;
* single records (the owner's config, readable by the public page);
* emails to the owner and to a guest, kept in an outbox and retried;
* its public pages served at `https://kit.lsh.dev/a/<app>/<instance>/`.

It is content, not the LogiShell platform: this repository only, one Worker (`service-kit`), one D1 database, one
queue used only for email retries. Slots (LogiShell/shell-slots) is the first app on it.

How to build a new app on it: [docs/BUILD-A-SERVICE.md](docs/BUILD-A-SERVICE.md).

## Acceptance criteria

Written before the code; each line is checked by a test, a curl or a headless walk.

1. A `service` block is validated strictly by a pure module (`src/schema.js`): unknown keys, bad names, unknown
   types, too many collections or fields, `unique` on a field that does not exist, a notify rule that points
   nowhere, all give a short Russian sentence. A valid block comes back normalised.
2. A record is cleaned by the same module: unknown fields dropped, required ones present, every type checked and
   capped (text 200, long 4000, email 254, json 32 KB), datetimes kept as one canonical UTC string.
3. `POST /api/instances { app, schema?, ownerEmail?, tz? }` returns `{ id, key }`. Without `schema` the kit reads
   the `service` block of the app's `logishell.json` from GitHub (allowlisted apps only). The server keeps only
   the sha256 of the key. Owner calls carry `Authorization: Bearer <key>`; a wrong key gets 401.
4. Public create works only in collections that allow it and returns the record and a cancel token. The guest
   reads and cancels their own record with `x-cancel-token`. Public read returns only `publicFields` of live
   records, or a single record marked public.
5. Uniqueness lives in D1 (a partial unique index that ignores cancelled records): 8 parallel creates of one slot
   give exactly one record and seven 409; 8 of different slots give 8. A cancelled slot can be taken again.
6. The owner lists records, cancels or reopens one, and puts single records.
7. CORS `*` on the API. Bodies are cut at 64 KB while reading. Rate limits per address for instance creation and
   public writes. Errors are short plain Russian sentences.
8. A notify rule writes the email to the outbox and tries to send it at once. A failure puts one message on the
   queue `service-kit-email`, which retries with backoff and gives up after 5 tries; the outbox row keeps the
   status. The owner sees `mail.state` (`ok`, `waiting`, `off`) and the shell can say "письма пока не
   отправляются" instead of an error. Nothing breaks while sending is off.
9. `GET /a/<app>/<instance>/...` serves the app's `public/` folder from GitHub (main), only for apps in
   `src/apps.js`, with correct content types, short caching, no path tricks (`..`, odd characters, unknown types
   give 404).
10. Slots runs on the kit: its link tool makes an instance, keeps the config as a single record; its booking page
    is served by the kit, reads config and taken starts, counts free slots in the browser and books through the
    kit; a taken slot gives 409 as before.

## API

All under `https://kit.lsh.dev`. JSON in, JSON out. `<i>` is an instance id, `<c>` a collection, `<r>` a record id.

| Call | Who | What |
| :- | :- | :- |
| `POST /api/instances` | anyone (rate limited) | `{ app, schema?, ownerEmail?, tz? }` gives `{ id, key, link }` |
| `GET /api/i/<i>` | owner | app, schema, owner email, `mail: { state, pending, sent, failed }` |
| `PATCH /api/i/<i>` | owner | `{ ownerEmail?, tz?, schema? }`; `schema: "app"` reads it again from the app's repo |
| `GET /api/i/<i>/c/<c>` | owner: everything; public: `publicFields` of live records, or a public single record | list or single record |
| `POST /api/i/<i>/c/<c>` | owner, or public when `create` is allowed | `{ data, lang?, tz? }` gives `{ record, cancel }` (201), 409 `{ taken: true }` on a unique clash |
| `PUT /api/i/<i>/c/<c>` | owner | single record: `{ data }` |
| `GET /api/i/<i>/c/<c>/<r>` | owner, or the guest with `x-cancel-token` | one record |
| `DELETE /api/i/<i>/c/<c>/<r>` | owner, or the guest with `x-cancel-token` | cancel |
| `PATCH /api/i/<i>/c/<c>/<r>` | owner | `{ status: "live" \| "done" \| "cancelled" }` |
| `GET /a/<app>/<i>/<path>` | anyone | the app's public page (`index.html` when no path) |

## The `service` block

```json
"service": {
  "collections": {
    "bookings": {
      "title": "Брони",
      "fields": { "start": "datetime!", "name": "text!", "email": "email!", "company": "text", "note": "long" },
      "labels": { "start": { "ru": "Когда", "en": "When" }, "name": { "ru": "Имя", "en": "Name" }, "note": "Тема" },
      "unique": ["start"],
      "public": ["create", "read"],
      "publicFields": ["start"]
    },
    "config": { "single": true, "public": ["read"] }
  },
  "notify": [
    { "on": "bookings.create", "to": "owner" },
    { "on": "bookings.create", "to": "field:email" },
    { "on": "bookings.cancel", "to": "owner" }
  ]
}
```

* Collection names and field names: `a..z`, digits and `_`, starting with a letter, up to 32 characters. Up to 10
  collections, 30 fields each.
* Field types: `text` (200), `long` (4000), `email`, `datetime` (any ISO time, kept as UTC), `number`, `bool`,
  `json` (32 KB). `!` means required. Fields that are not declared are dropped.
* `single: true` makes a collection hold one JSON object (32 KB), put by the owner. It has no `fields`.
* `public`: `create` lets anyone add a record; `read` shows `publicFields` of live records (for a single
  collection: the whole record). Nothing else is ever public.
* `unique`: up to 3 fields; among records that are not cancelled, their values together appear once.
* `max`: live records per collection, 1 to 5000, default 1000. `title` and `labels` only make emails readable;
  a label is a Russian string or `{ "ru": "...", "en": "..." }`, a field without one shows its own name.
* `notify`: `on` is `<collection>.create` or `<collection>.cancel`; `to` is `owner` or `field:<an email field>`.
  An optional `subject` (`{ "ru": "...", "en": "..." }`) replaces the default subject. Up to 10 rules.

## Known trade offs

* The kit checks types and uniqueness, not meaning. For Slots it does not know working hours, so a guest could
  book a time outside them by calling the API by hand. The app shows only free times; the owner can cancel.
* Owner email is not confirmed. Someone could make an instance with another person's address; caps per instance
  (50 emails a day) and rate limits keep that small.
* All hosted pages share the origin kit.lsh.dev, so their `localStorage` is shared. Only LogiShell repos in the
  allowlist are served, so that is accepted.
* Emails that gave up (5 tries over about seven hours) are not sent later by themselves.

## Work on it

* Tests: `npm test` (node, no dependencies).
* Locally: `npm run db:local` once, then `npm run dev` (wrangler on port 8790, local D1). Two switches in
  `.dev.vars`, never set in production: `MAIL_OFF=1` makes every send fail, to see the retry path;
  `PAGES_FROM=http://localhost:8791` reads app files from a local folder server (`python3 -m http.server 8791` in
  the folder that holds the app repositories) instead of GitHub.
* Deploy: `npm run deploy` (Cloudflare token from Doppler, project logishell). Migrations: `npm run db:remote`.

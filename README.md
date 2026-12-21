# Mini app kit

One shared backend for LogiShell mini apps, at **kit.lsh.dev**. A mini app (a shell made as content: a repository
with `logishell.json`, tool pages and a `public/` folder) declares a `service` block and gets, without a server of
its own:

* records in collections (bookings, sign ups, answers), with uniqueness, so two guests never take the same slot;
* single records (the owner's config, readable by the public page);
* emails to the owner and to a guest, kept in an outbox and retried;
* its public pages served at `https://kit.lsh.dev/a/<app>/<instance>/`.

It is content, not the LogiShell platform: this repository only, one Worker (`service-kit`), one D1 database, one
queue used only for email retries. Slots ([SlotsShell](https://github.com/LogiShell/SlotsShell)) is the first app on it.

Core (CoreMonorepo, GitHub LogiShell/Monorepo until the rename) does not pin or bind it: there is no entry in
`components.lock.json` or `services/registry.json`. Apps reach it over HTTPS at kit.lsh.dev, and only apps listed in
`src/apps.js` are served. A change reaches users by `npm run deploy` from `main`; there are no release tags.

How to build a new app on it: [docs/BUILD-A-SERVICE.md](docs/BUILD-A-SERVICE.md).

## Acceptance criteria

Written before the code; each line is checked by a test, a curl or a headless walk.

1. A `service` block is validated strictly by a pure module (`src/schema.js`): unknown keys, bad names, unknown
   types, too many collections or fields, `unique` on a field that does not exist, a notify rule that points
   nowhere, all give a short Russian sentence. A valid block comes back normalised.
2. A record is cleaned by the same module: unknown fields dropped, required ones present, every type checked and
   capped (text 200, long 4000, email 254, json 32 KB), datetimes kept as one canonical UTC string in whole minutes.
3. `POST /api/instances { app, ownerEmail?, tz? }` returns `{ id, key }` for allowlisted apps only. The schema is
   always the `service` block of the app's own `logishell.json` on GitHub; a schema in the request is ignored.
   The server keeps only the sha256 of the key. Owner calls carry `Authorization: Bearer <key>`; a wrong key gets
   401.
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
   status. The owner sees `mail.state` (`ok`, `idle`, `unconfirmed`, `waiting`, `off`) and the shell can say
   "письма пока не отправляются" instead of an error. Nothing breaks while sending is off.
11. The kit is no mail relay. Subjects and sentences are the kit's own. An owner address gets one confirmation
    email (a link to a page with a button) and nothing else until it is confirmed. A guest email goes out at most
    once per record, only for allowlisted apps, and carries no free text (only times, numbers, yes or no). The
    owner email shows text values in quotes, marked as sent by someone.
12. Limits on storage: every row counts toward `max` (cancelled ones too, removed a day after the cancel), at
    most 10000 rows and 5 MB per instance, 20 instances per address a day, owner writes 60 a minute per instance.
    A daily job removes instances unused for 90 days and records older than `keepDays`.
13. A collection with `step` accepts unique datetimes only on its grid, so records a few minutes apart never
    both pass. With `steps` the value read from the single record must be one of the listed lengths.
14. Every notify email is built when it is sent, from the app's current schema in its repository: never from
    the schema an instance stored. A daily job rewrites each stored schema to the app's current one; an instance
    of an app no longer in `src/apps.js` is disabled (410 on every call but the owner's reads, no mail).
15. Caps per recipient address across all instances (sha256 of the address, normalised: lowercase, `+tag`
    dropped, Gmail dots dropped and googlemail.com read as gmail.com): one confirmation email and three guest
    emails a day. A kit wide breaker holds mail over 300 guest and 100 confirmation emails a day: it stays in the
    outbox as `skipped` with the reason, and bookings go on. A record the owner makes mails no guest. Per address limits count an IPv6 address by its
    /64. At most 500 new instances a day in total.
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
| `POST /api/instances` | anyone (rate limited) | `{ app, ownerEmail?, tz? }` gives `{ id, key, link }`; `ownerEmail` gets a confirmation email |
| `GET /api/i/<i>` | owner | app, schema, owner email, `mail: { state, verified, confirmSent, pending, sent, failed }`; `confirmSent: false` means the address was saved before confirmation existed and must be saved again |
| `PATCH /api/i/<i>` | owner | `{ ownerEmail?, tz?, schema? }`; a new or unconfirmed address gets a confirmation email; over the cap (3 a day per instance, 1 a day per address) it answers 429 `{ capped: true }` and keeps the old address; `schema` (any value) reads the app's schema again |
| `GET /api/i/<i>/c/<c>` | owner: everything; public: `publicFields` of live records, or a public single record | list or single record |
| `POST /api/i/<i>/c/<c>` | owner, or public when `create` is allowed | `{ data, lang?, tz? }` gives `{ record, cancel }` (201), 409 `{ taken: true }` on a unique clash |
| `PUT /api/i/<i>/c/<c>` | owner | single record: `{ data }` |
| `GET /api/i/<i>/c/<c>/<r>` | owner, or the guest with `x-cancel-token` | one record |
| `DELETE /api/i/<i>/c/<c>/<r>` | owner, or the guest with `x-cancel-token` | cancel |
| `PATCH /api/i/<i>/c/<c>/<r>` | owner | `{ status: "live" \| "done" \| "cancelled" }` |
| `DELETE /api/i/<i>/c/<c>/<r>` by a guest on a `done` record | | 409, it cannot be cancelled any more |
| `GET /a/<app>/<i>/<path>` | anyone | the app's public page (`index.html` when no path) |
| `GET`, `POST /v/<i>/<token>` | the owner, from the email | GET shows a button, POST confirms the owner address |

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
      "publicFields": ["start"],
      "step": "config.settings.duration",
      "keepDays": 120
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
* `max`: records per collection (every status), 1 to 5000, default 1000. `title` and `labels` only make emails readable;
  a label is a Russian string or `{ "ru": "...", "en": "..." }`, a field without one shows its own name.
* `notify`: `on` is `<collection>.create` or `<collection>.cancel`; `to` is `owner` or `field:<an email field>`.
  A `field:` rule only on `create`, and only one per block. Up to 10 rules. Subjects and words are fixed by the kit.
* `step`: minutes (1 to 1440), or `"<single collection>.<path>"` to a whole number in that record (read when a
  record is made; none there yet means 409). Unique datetime fields must then be whole multiples of it, counted
  in minutes from 1970 in UTC.
* `steps`: with a `step` read from a single record, the lengths that value may have (Slots: 15, 30, 45, 60).
* `keepDays`: records older than this (by creation) are removed by the daily job.

## Known trade offs

* The kit checks types and uniqueness, not meaning. For Slots it does not know working hours, so a guest could
  book a time outside them by calling the API by hand. The app shows only free times; the owner can cancel.
* An instance can ask for a confirmation email to any address: 3 a day per instance and 20 instances a day per
  address keep that small, and the email is fixed text with one link.
* A guest email goes to the address the guest typed, so someone can make the kit send "your booking is
  confirmed" with a time to a stranger. It is one email per record, rate limited, with no text of the sender.
* `step` on a value the owner changes (Slots: the meeting length) only governs new records; old ones stay where
  they are.
* All hosted pages share the origin kit.lsh.dev, so their `localStorage` is shared. Only LogiShell repos in the
  allowlist are served, so that is accepted.
* Emails that gave up (5 tries over about seven hours) are not sent later by themselves.

* The daily cleanup runs one DELETE per instance per collection with `keepDays`. Past roughly 1000 instances it
  would hit the D1 limit of queries per invocation and stop partway. To fix later with one set based DELETE.
* Cancelled rows count toward `max` and live up to about two days before the cleanup removes them. Book and
  cancel loops at the public rate (60 an hour) can fill a Slots instance (max 2000) and close its page to real
  guests for a while.
* Public page views do not count as use. A link that is only viewed, while the owner never opens the shell, is
  deleted after 90 days without warning.
* A new link made with an owner email that is already over its daily confirmation cap stores no email; the
  answer carries `emailError` with the cap sentence and the shell shows it. The owner saves the email again the
  next day.

## Work on it

* Tests: `npm test` (node, no dependencies).
* Locally: `npm run db:local` once, then `npm run dev` (wrangler on port 8790, local D1). Two switches in
  `.dev.vars`, never set in production: `MAIL_OFF=1` makes every send fail, to see the retry path;
  `PAGES_FROM=http://localhost:8791` reads app files from a local folder server (`python3 -m http.server 8791` in
  the folder that holds the app repositories) instead of GitHub.
* Clean clone: no install step, the scripts fetch Wrangler 4 through `pnpm dlx`. Doppler (project logishell, config dev)
  is needed only for `db:remote` and `deploy`.
* Deploy: `npm run deploy` (Cloudflare token from Doppler, project logishell). Migrations: `npm run db:remote`, before the
  deploy that needs them.
* Roll back: `doppler run --project logishell --config dev -- pnpm dlx wrangler@4 rollback` returns the previous Worker
  version, or deploy an earlier commit. D1 migrations do not roll back, so keep each one compatible with the code before it.

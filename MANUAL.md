# EnterpriseBot — Usage Manual

Everything needed to install, configure, run, operate and verify the service.

- [1. What the service does](#1-what-the-service-does)
- [2. Development requirements](#2-development-requirements)
- [3. Getting a MongoDB that supports change streams](#3-getting-a-mongodb-that-supports-change-streams)
- [4. Installation](#4-installation)
- [5. Configuration reference](#5-configuration-reference)
- [6. Seeding](#6-seeding)
- [7. Running](#7-running)
- [8. Using the console](#8-using-the-console)
- [9. Driving it from a script](#9-driving-it-from-a-script)
- [10. HTTP API reference](#10-http-api-reference)
- [11. WebSocket protocol](#11-websocket-protocol)
- [12. Data model](#12-data-model)
- [13. Tests](#13-tests)
- [14. Production build and deployment](#14-production-build-and-deployment)
- [15. Running several instances](#15-running-several-instances)
- [16. Operations and observability](#16-operations-and-observability)
- [17. Troubleshooting](#17-troubleshooting)
- [18. Security notes](#18-security-notes)
- [19. Project layout](#19-project-layout)

---

## 1. What the service does

A user registers, subscribes to an IPL team, and receives changes to that team's document in real time. A
subscription can cover the whole document or any set of individual field paths, including nested paths and array
elements.

| Requirement from the brief | Where it is implemented |
|---|---|
| Register as a user | `POST /api/auth/register`, bcrypt + JWT |
| Subscribe to a favourite team | `POST /api/subscriptions` with `paths: ["*"]` |
| Notified of changes in real time | `teams` change stream fanned out over Socket.IO |
| Administrator changes data by API or script | `PATCH /api/admin/teams/:code`, or any direct write to MongoDB |
| Data persists while logged out | one row per subscriber in `notifications`, written before any push |
| Shown on next sign-in | client replays from its hybrid-clock cursor on connect |
| **Bonus:** field-level subscriptions | path trie in `src/core/field-path-trie.ts` |

---

## 2. Development requirements

| Requirement | Version | Check | Notes |
|---|---|---|---|
| Node.js | 20 or newer | `node -v` | Developed and tested on 24.13. Uses ES modules and `node:` imports. |
| npm | 9 or newer | `npm -v` | Ships with Node. |
| MongoDB | 6.0 or newer, **as a replica set** | see §3 | Change streams read the oplog; a standalone `mongod` has none. |
| A browser | any current one | — | The console uses ES modules, `color-mix()` and `WebSocket`. |

There is **no build step for the front end**, no bundler, and no CSS framework. There is nothing else to install —
no Redis, no message broker, no container runtime.

Everything the service needs is in `package.json`:

| Runtime dependency | Why |
|---|---|
| `mongodb` | Driver and change streams |
| `express` | HTTP routing |
| `socket.io` | WebSocket transport with acknowledgements and reconnection |
| `jsonwebtoken` | Session tokens |
| `bcryptjs` | Password hashing (pure JS, no native toolchain needed) |
| `zod` | Request and environment validation |
| `dotenv` | Loads `.env` |

| Dev dependency | Why |
|---|---|
| `typescript` | Type checking and the production build |
| `tsx` | Runs TypeScript directly in development |
| `vitest` | Test runner |
| `socket.io-client` | Used by the integration tests |
| `@types/*` | Type definitions |

---

## 3. Getting a MongoDB that supports change streams

The service verifies the topology on connect and **refuses to start against a standalone server**, with this message:

```
Connected deployment is a standalone server.
Change streams require a replica set or a sharded cluster.
```

Pick whichever of the following is easiest for you.

### Option A — MongoDB Atlas (recommended, free)

1. Create an account at <https://www.mongodb.com/cloud/atlas> and create a free **M0** cluster.
2. **Database Access** → add a database user with a password, and the *Read and write to any database* role.
3. **Network Access** → add your IP address, or `0.0.0.0/0` while developing.
4. **Connect** → *Drivers* → copy the connection string. It looks like:
   `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/`
5. Put it in `.env` as `MONGODB_URI`.

An Atlas cluster is a replica set, so change streams work with no further setup. M0 also supports document
pre-images, which the seed script enables automatically.

### Option B — Local single-node replica set with Docker

```bash
docker run -d --name eb-mongo -p 27017:27017 mongo:7 --replSet rs0
sleep 5
docker exec eb-mongo mongosh --quiet --eval 'rs.initiate()'
```

Then set:

```
MONGODB_URI=mongodb://localhost:27017/?replicaSet=rs0&directConnection=true
```

### Option C — Local `mongod` without Docker

```bash
mongod --replSet rs0 --dbpath /your/data/path --bind_ip localhost
# in a second shell, once:
mongosh --eval 'rs.initiate()'
```

### Verifying

```bash
mongosh "$MONGODB_URI" --quiet --eval 'db.adminCommand({hello:1}).setName'
```

Anything other than `null` means you have a replica set.

---

## 4. Installation

```bash
git clone https://github.com/code-devX/enterprisebot.git
cd enterprisebot
npm install
cp .env.example .env
```

Open `.env` and set at least `MONGODB_URI` and `JWT_SECRET`. A usable secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The service validates the whole configuration at startup and names anything missing or malformed, rather than
failing later with an obscure error.

---

## 5. Configuration reference

All values live in `.env`. `.env.example` is the template; `.env` itself is git-ignored.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `MONGODB_URI` | **yes** | — | Replica set or Atlas connection string |
| `MONGODB_DB` | no | `enterprisebot` | Database name |
| `PORT` | no | `4000` | HTTP and WebSocket port |
| `NODE_ENV` | no | `development` | `production` switches logs to JSON lines |
| `JWT_SECRET` | **yes** | — | Token signing key, minimum 16 characters |
| `JWT_TTL` | no | `12h` | Token lifetime, any `ms`-style duration |
| `ADMIN_EMAIL` | no | `admin@enterprisebot.dev` | Administrator created by `npm run seed` |
| `ADMIN_PASSWORD` | no | `Admin@12345` | Password for that account |
| `SHARD_COUNT` | no | `1` | Number of instances sharing the workload |
| `SHARD_INDEX` | no | `0` | This instance's slice, `0` to `SHARD_COUNT - 1` |
| `SOCKET_BUFFER_CAPACITY` | no | `256` | Queued events per connection before it is told to resync |
| `SOCKET_RATE_BURST` | no | `60` | Delivery burst allowance per connection |
| `SOCKET_RATE_REFILL` | no | `20` | Tokens restored per second per connection |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn` or `error` |

Validation rules enforced at startup: `JWT_SECRET` must be at least 16 characters, `SHARD_INDEX` must be less than
`SHARD_COUNT`, and all numeric values must be positive integers.

---

## 6. Seeding

```bash
npm run seed
```

This is idempotent — run it as often as you like. It:

1. creates the five collections if they are missing;
2. creates every index the service relies on (see §12);
3. tries to enable `changeStreamPreAndPostImages` on `teams`, logging a warning and falling back to an in-memory
   snapshot cache if the deployment refuses;
4. upserts the ten IPL teams with zeroed statistics;
5. creates three accounts, skipping any that already exist.

| Account | Password | Role |
|---|---|---|
| `rohan@enterprisebot.dev` | `Rohan@12345` | subscriber |
| `priya@enterprisebot.dev` | `Priya@12345` | subscriber |
| `admin@enterprisebot.dev` | `Admin@12345` | administrator |

Expected output ends with:

```
INFO  [seed] seed complete {"administrator":"admin@enterprisebot.dev / Admin@12345", ...}
```

---

## 7. Running

### Development

```bash
npm run dev
```

Restarts on file changes. Open <http://localhost:4000>.

A healthy startup logs four lines:

```
INFO  [mongo] connected {"database":"enterprisebot","topology":"atlas-xxxxx-shard-0"}
INFO  [indexes] schema ready {"preImages":true}
INFO  [registry-sync] routing table hydrated {"subscriptions":0,"teams":0,"pathEntries":0}
INFO  [watcher] watching collection {"collection":"teams","resumed":true,"shard":"1/1"}
INFO  [server] listening {"url":"http://localhost:4000", ...}
```

### Production

```bash
npm run build
npm start
```

### Other scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server with reload |
| `npm run build` | Compiles `src/` to `dist/` |
| `npm start` | Runs the compiled server |
| `npm run seed` | Creates schema, indexes, teams and accounts |
| `npm run simulate` | Writes a scripted sequence of changes straight to MongoDB |
| `npm test` | Unit tests, no network needed |
| `npm run test:integration` | End-to-end tests against the real cluster |
| `npm run test:all` | Both |
| `npm run typecheck` | Type checks source, scripts and tests |

### Health check

```bash
curl -s localhost:4000/health
# {"status":"ok","watcher":"running","onlineUsers":0,"uptimeSeconds":12}
```

---

## 8. Using the console

### Signing in

The sign-in screen lists the seeded accounts; clicking one fills the form. Use **Create account** to register a new
subscriber. New accounts are always subscribers — administrators are created only by the seed script, by design.

### The three columns

| Column | Contents |
|---|---|
| **Subscriptions** | Every team, with a Follow toggle and, once followed, a field tree |
| **Event stream** | Changes delivered to you, newest first, with before and after values |
| **Pipeline / Control** | Live telemetry; administrators also get the write panel here |

### Following a team

Press **Follow**. You are now subscribed to every field (`*`) and the team moves to the top of the list.

### Choosing fields — the part worth seeing

Press **Choose fields** under a followed team. The team document is rendered as a tree, with a checkbox on every
node. This is the same structure the server's matcher walks.

- Ticking `stats.points` subscribes you to that path only.
- Ticking `stats` covers everything beneath it — the checkbox on `points` then shows as covered rather than
  individually selected.
- A parent whose children are partly selected shows a dash, not a tick.
- `squad` expands to array indices, so `squad.2.role` is a legitimate subscription.
- Unticking everything falls back to the whole document.

The badge next to **Choose fields** always shows the current scope. Each change is saved immediately.

### Reading an event

```
● 14:11:34.646  CSK  Chennai Super Kings  [update]          68 ms end to end
  stats.points                     10 ⟶ 12
  matched stats.points of 1 changed path            01a28d76acb60000
```

| Element | Meaning |
|---|---|
| Blue dot | Unread |
| Timestamp | When the row was written, to the millisecond |
| `update` | Change stream operation type |
| `68 ms end to end` | Detection of the change to arrival in this browser. Shown only for events received live; replayed events show their age instead. |
| `10 ⟶ 12` | Previous value and new value |
| `matched … of N changed paths` | Which of *your* paths matched, out of everything that changed |
| `01a28d76acb60000` | Hybrid logical clock stamp — the replay cursor |

**All / Unread** filters the list. **Mark all read** clears the badge.

### Pipeline panel

Refreshes every two seconds from `GET /api/metrics`.

| Group | Fields |
|---|---|
| Throughput | Events in, delivered, and per-second rates over the last 10 seconds |
| Pipeline latency | p50, p95, p99 and max, from a constant-memory streaming estimator |
| Fan-out | Subscribers matched, rows persisted, duplicates suppressed, events dropped to lagging clients |
| Routing table | Teams indexed, subscribers, path entries, updates applied from the subscriptions stream |
| Change stream | State, events processed, events skipped by shard, logical clock, shard identity, live sockets |

### Control panel (administrators)

- **Write a field** — pick a team, type a dotted path such as `stats.points`, give a value. Numbers, `true`/`false`
  and JSON are parsed; anything else is treated as text. The write is applied with `$set` on that exact path, so
  only that field counts as changed.
- **Record a win / Record a loss** — advances played, won or lost, points and net run rate in one update, which is
  the easiest way to see payload projection: four fields change, but a subscriber watching only `stats.points`
  receives only `stats.points`.

### Command palette

`⌘K` (or `Ctrl+K`) opens a palette for jumping to a team or running a command. Matching is subsequence-based, so
`stpt` finds `stats.points`. Arrow keys or `Ctrl+N`/`Ctrl+P` move, `Enter` runs, `Escape` closes.

### Seeing it work with two users

A browser holds one token per origin, so open the two sessions on **different origins**:

- `http://localhost:4000` — sign in as Rohan
- `http://127.0.0.1:4000` — sign in as admin

Both talk to the same server and the same database.

### Demonstrating offline persistence

1. As Rohan, follow a team and narrow it to `stats.points`.
2. Sign out.
3. As the administrator, change `stats.points` on that team twice.
4. Sign back in as Rohan.

Both changes appear, unread and in order, with a toast confirming how many were replayed. The client sent the clock
stamp of the last event it had seen and the server replayed everything newer from the durable log.

---

## 9. Driving it from a script

### The bundled simulation

```bash
npm run simulate
SIMULATE_DELAY_MS=800 npm run simulate   # faster
```

`scripts/simulate.ts` connects to MongoDB **directly** and applies six field-level updates with `$set`. It never
calls the HTTP API. This is the clearest demonstration that the notification pipeline follows the database rather
than the application's write path — exactly what the brief means by "via API or scripts".

### Your own writes

Anything that writes to the `teams` collection works, including `mongosh`:

```javascript
use enterprisebot
db.teams.updateOne({ code: 'CSK' }, { $set: { 'stats.points': 14 } })
db.teams.updateOne({ code: 'MI' }, { $set: { captain: 'Rohit Sharma' } })
db.teams.updateOne({ code: 'RCB' }, { $set: { 'squad.0.role': 'Captain' } })
```

Use `$set` on dotted paths. A whole-document `replaceOne` marks every field as changed and therefore wakes every
subscriber of that team.

### A full shell walkthrough

```bash
BASE=http://localhost:4000

TOKEN=$(curl -s -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"rohan@enterprisebot.dev","password":"Rohan@12345"}' | jq -r .token)

ADMIN=$(curl -s -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@enterprisebot.dev","password":"Admin@12345"}' | jq -r .token)

# Subscribe to two exact fields
curl -s -X POST $BASE/api/subscriptions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"team":"CSK","paths":["stats.points","captain"]}' | jq

# A field nobody subscribed to — expect no notification
curl -s -X PATCH $BASE/api/admin/teams/CSK \
  -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"coach":"Eric Simons"}' > /dev/null
sleep 2
curl -s "$BASE/api/notifications?limit=5" -H "Authorization: Bearer $TOKEN" | jq '.items | length'

# A subscribed field — expect one notification carrying before and after
curl -s -X PATCH $BASE/api/admin/teams/CSK \
  -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"stats":{"points":6}}' > /dev/null
sleep 2
curl -s "$BASE/api/notifications?limit=1" -H "Authorization: Bearer $TOKEN" \
  | jq '.items[0] | {teamCode, matchedPaths, changes}'

# A subscriber may not write
curl -s -o /dev/null -w '%{http_code}\n' -X PATCH $BASE/api/admin/teams/CSK \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"coach":"x"}'
# 403
```

---

## 10. HTTP API reference

Base path `/api`. Every route except `/health`, `/api/auth/register` and `/api/auth/login` requires
`Authorization: Bearer <token>`.

Errors are uniform:

```json
{ "error": { "code": "BAD_REQUEST", "message": "…", "details": { } } }
```

| Code | Status | Raised when |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Body failed schema validation; `details` lists each field |
| `BAD_REQUEST` | 400 | Valid shape, unacceptable content — e.g. an unwritable field |
| `UNAUTHORIZED` | 401 | Missing, malformed or expired token |
| `FORBIDDEN` | 403 | Authenticated but not an administrator |
| `NOT_FOUND` | 404 | No such team, subscription or route |
| `CONFLICT` | 409 | Email already registered |
| `INTERNAL_ERROR` | 500 | Unexpected failure; details stay in the server log |

### Authentication

#### `POST /api/auth/register`

```json
{ "email": "you@company.com", "password": "atleast8chars", "displayName": "Your Name" }
```

→ `201` `{ "user": { "id", "email", "displayName", "role" }, "token": "eyJ…" }`

#### `POST /api/auth/login`

```json
{ "email": "rohan@enterprisebot.dev", "password": "Rohan@12345" }
```

→ `200` `{ "user", "token" }`

#### `GET /api/auth/me`

→ `{ "user", "subscriptions": [...], "unreadCount": 3 }`

### Teams

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/teams` | `{ teams: [...] }`, each with a `subscribers` count |
| `GET` | `/api/teams/fields` | `{ paths: [...] }` — every subscribable path |
| `GET` | `/api/teams/:idOrCode` | `{ team }` — accepts `CSK` or an ObjectId |

### Subscriptions

#### `GET /api/subscriptions`

```json
{ "subscriptions": [
  { "id": "…", "teamId": "…", "teamCode": "CSK", "teamName": "Chennai Super Kings",
    "paths": ["captain", "stats.points"], "createdAt": "…", "updatedAt": "…" }
] }
```

#### `POST /api/subscriptions`

Creates or **replaces** the subscription for that team.

```json
{ "team": "CSK", "paths": ["stats.points", "captain"] }
```

| Rule | Behaviour |
|---|---|
| `paths` omitted or empty | Treated as `["*"]`, the whole document |
| `["*"]` present with others | Collapses to `["*"]` |
| Duplicates | Removed; result is sorted |
| Unknown root field | `400 BAD_REQUEST`, with the acceptable list in `details` |
| Maximum paths | 64 |

#### `DELETE /api/subscriptions/:team`

→ `204`

### Notifications

#### `GET /api/notifications`

| Query | Type | Meaning |
|---|---|---|
| `since` | 16 hex chars | Strictly newer than this clock stamp |
| `before` | 16 hex chars | Strictly older — the keyset paging cursor |
| `limit` | 1–200 | Default 50 |
| `unreadOnly` | `true`/`false` | Unread only |
| `teamCode` | e.g. `CSK` | One team |

```json
{
  "items": [{
    "id": "…", "hlc": "01a28d76acb60000", "eventId": "8265…",
    "teamId": "…", "teamCode": "CSK", "teamName": "Chennai Super Kings",
    "operation": "update",
    "changedPaths": ["stats.points"],
    "matchedPaths": ["stats.points"],
    "changes": [{ "path": "stats.points", "before": 10, "after": 12 }],
    "detectedAt": "2026-12-19T08:41:34.578Z",
    "readAt": null,
    "createdAt": "2026-12-19T08:41:34.646Z"
  }],
  "unreadCount": 1,
  "cursor": "01a28d76acb60000",
  "hasMore": false
}
```

Paging is keyset based on `hlc`, not `skip`, so page 50 costs the same as page 1 and no row is duplicated or missed
when new events arrive mid-scroll. To page backwards, pass the returned `cursor` as `before`.

| Method | Path | Body | Returns |
|---|---|---|---|
| `POST` | `/api/notifications/read` | `{ "ids": ["…"] }` | `{ updated, unreadCount }` |
| `POST` | `/api/notifications/read-all` | — | `{ updated }` |
| `DELETE` | `/api/notifications` | — | `{ deleted }` |

### Metrics

#### `GET /api/metrics`

Aggregate pipeline telemetry — no document contents, nothing scoped to another user — so any signed-in client may
read it. See §16 for the field meanings.

### Administration

Role `admin` only.

| Method | Path | Body |
|---|---|---|
| `POST` | `/api/admin/teams` | A full team document |
| `PATCH` | `/api/admin/teams/:idOrCode` | A partial document |
| `POST` | `/api/admin/teams/:idOrCode/match-result` | `{ "outcome": "win" \| "loss", "netRunRateDelta": 0.184 }` |
| `DELETE` | `/api/admin/teams/:idOrCode` | — |
| `GET` | `/api/admin/stats` | Watcher, delivery, routing and connection internals |

`PATCH` accepts either nested or dotted form — both become `$set` on flattened dotted paths:

```json
{ "stats": { "points": 6 } }
```

Writable roots: `name`, `shortName`, `city`, `homeGround`, `captain`, `coach`, `titles`, `accentColor`, `squad`,
`stats`. Anything else is rejected with `400` before it reaches MongoDB.

---

## 11. WebSocket protocol

Socket.IO on the same origin and port as the HTTP API.

```javascript
const socket = io('http://localhost:4000', { auth: { token } });
```

The handshake carries the same JWT the REST API uses, so a socket can never outlive or outrank its session. A
missing or invalid token fails the connection with `Authentication token required` or `Authentication token invalid`.

### Server → client

| Event | Payload | When |
|---|---|---|
| `ready` | `{ user, subscriptions, unreadCount, serverTime }` | Immediately after authentication |
| `notification` | One notification, same shape as the REST item | A matching change was delivered |
| `resync` | `{ reason, dropped, message }` | The live feed fell behind; reload history |

`resync` reasons: `buffer_overflow` (the connection's queue overflowed) and `replay_truncated` (more than 100 missed
events — fetch the rest from the REST endpoint).

### Client → server

| Event | Payload | Acknowledgement |
|---|---|---|
| `sync` | `{ since }` — a clock stamp, or omitted for unread only | `{ replayed, cursor, truncated }` |
| `notification:read` | `{ ids: [...] }` | `{ updated, unreadCount }` |

### Minimal client

```javascript
const socket = io('http://localhost:4000', { auth: { token } });
let cursor = localStorage.getItem('cursor');

socket.on('connect', () => {
  socket.emit('sync', { since: cursor ?? undefined }, (result) => {
    console.log(`replayed ${result.replayed}`);
  });
});

socket.on('notification', (event) => {
  cursor = event.hlc;
  localStorage.setItem('cursor', cursor);
  for (const change of event.changes) {
    console.log(`${event.teamCode} ${change.path}: ${change.before} → ${change.after}`);
  }
});

socket.on('resync', ({ message }) => console.warn(message));
```

---

## 12. Data model

Database `enterprisebot`, five collections.

### `users`

```javascript
{ _id, email, passwordHash, displayName, role: 'user' | 'admin', createdAt, lastSeenAt }
```

Index: `{ email: 1 }` unique.

### `teams`

```javascript
{
  _id, code: 'CSK', name, shortName, city, homeGround, captain, coach,
  titles, accentColor,
  squad: [{ name, role, country }],
  stats: { played, won, lost, points, netRunRate, position },
  updatedAt
}
```

Index: `{ code: 1 }` unique. Pre-images enabled where the deployment allows it.

### `subscriptions`

```javascript
{ _id, userId, teamId, teamCode, paths: ['stats.points', 'captain'], createdAt, updatedAt }
```

Indexes: `{ userId: 1, teamId: 1 }` unique, `{ teamId: 1 }`.

This collection is the source of truth. The in-memory routing table is a cache of it, kept current by a change
stream on this collection — which is what allows more than one instance.

### `notifications`

```javascript
{
  _id, userId, hlc, eventId, teamId, teamCode, teamName, operation,
  changedPaths, matchedPaths,
  changes: [{ path, before, after }],
  detectedAt, readAt, createdAt
}
```

| Index | Purpose |
|---|---|
| `{ userId: 1, hlc: -1 }` | Replay and keyset paging |
| `{ userId: 1, createdAt: -1 }` partial on `readAt: null` | Unread badge, proportional to unread rows only |
| `{ userId: 1, eventId: 1 }` unique | Exactly-once per user per source event |

### `stream_checkpoints`

```javascript
{ _id: 'teams', resumeToken, hlc, updatedAt }
```

One document. Written at most once per 500 ms. Deleting it makes the watcher start from *now* rather than replaying
the oplog.

---

## 13. Tests

```bash
npm test                   # 112 unit tests, no network
npm run test:integration   # 9 end-to-end tests, needs MONGODB_URI
npm run test:all           # 121 tests
npm run typecheck
```

### Unit tests

Cover every data structure independently of the application: trie matching in all three directions, clock
monotonicity under a frozen and a backward-moving clock, ring buffer wraparound and overflow accounting, token
bucket refill, LRU eviction order, bloom filter false-positive rate measured over 20,000 probes, heap ordering
under randomised churn, jump hash distribution and its 4→5 remap ratio, streaming quantiles checked against exact
quantiles, sliding window expiry, and the document diff including array indexing and truncated arrays.

### Integration tests

Run against a real replica set with nothing mocked. They boot the whole container on an ephemeral port, connect
real Socket.IO clients, write to MongoDB, and assert who received what. They create their own team and users with a
run-scoped suffix and delete them afterwards.

What they prove:

1. A field change reaches only the subscribers of that field.
2. Before and after values are both reported.
3. A multi-field write is projected down to each subscriber's own paths.
4. A change made while a subscriber is offline is stored and replayed on reconnect.
5. Exactly one notification row exists per subscriber per source event.
6. Notifications are ordered by their clock stamp.
7. Removing a subscription stops delivery.
8. A subscription written straight into the collection is picked up by the routing table.
9. The unread badge and mark-as-read behave.

---

## 14. Production build and deployment

```bash
npm ci
npm run build
NODE_ENV=production npm start
```

`npm run build` cleans `dist/` and compiles `src/` only, so `dist/server.js` is the entry point. `public/` is served
from disk and is not compiled.

Checklist before deploying:

- [ ] `JWT_SECRET` is a fresh 32-byte random value, not the example
- [ ] `MONGODB_URI` uses a user scoped to this database
- [ ] `NODE_ENV=production` so logs are JSON lines
- [ ] Database user has `collMod` rights if you want pre-images, or accept the snapshot fallback
- [ ] A process supervisor restarts the service — it resumes from its checkpoint
- [ ] If behind a proxy, WebSocket upgrade headers are forwarded
- [ ] A TTL index on `notifications.createdAt` if you want retention limits

`SIGINT` and `SIGTERM` are handled: the HTTP server stops accepting, sockets close, the checkpoint is flushed, and
the Mongo client disconnects before exit.

---

## 15. Running several instances

Each instance tails the same change stream but handles only the documents in its own bucket, assigned by jump
consistent hashing on the team id.

```bash
PORT=4000 SHARD_COUNT=2 SHARD_INDEX=0 npm start
PORT=4001 SHARD_COUNT=2 SHARD_INDEX=1 npm start
```

With a load balancer in front, any client may connect to any instance. Three things make this correct:

1. **No duplicate delivery.** The shard gate means exactly one instance processes a given team's events.
2. **Routing tables converge.** Every instance watches the `subscriptions` collection, so a subscription created
   through instance A reaches instance B's table.
3. **Delivery is idempotent.** The unique `(userId, eventId)` index means even a misconfiguration cannot produce two
   notifications for one event.

The remaining limitation: a user connected to instance B will not receive a *live* push for a team owned by
instance A. They still get the durable row, and see it on their next sync or refresh. Closing that gap needs a
shared pub/sub channel between instances — see the write-up for why that was left out.

Rules: every instance must use the same `SHARD_COUNT`; `SHARD_INDEX` values must be distinct and cover `0` to
`SHARD_COUNT - 1`. Changing `SHARD_COUNT` moves only `1/n` of the teams.

---

## 16. Operations and observability

### `GET /api/metrics`

```jsonc
{
  "throughput": {
    "ingestedTotal": 128, "deliveredTotal": 96,
    "ingestPerSecond": 1.4, "deliverPerSecond": 1.2,
    "ingestedLastMinute": 84, "deliveredLastMinute": 61
  },
  "fanout": {
    "matched": 96, "persisted": 96,
    "suppressedDuplicates": 0, "droppedToLaggingClients": 0
  },
  "latency": { "count": 96, "meanMs": 71.2, "p50Ms": 68, "p95Ms": 104, "p99Ms": 131, "minMs": 42, "maxMs": 131 },
  "stream": { "state": "running", "processed": 128, "skippedByShard": 0, "clock": "01a28d76acb60000",
              "snapshotCache": { "hits": 126, "misses": 2, "size": 10, "capacity": 512 } },
  "routing": { "teams": 4, "subscribers": 3, "pathEntries": 7, "applied": 5, "tracked": 3 },
  "transport": { "sockets": 2, "onlineUsers": 2 },
  "shard": { "index": 0, "count": 1 }
}
```

| Signal | Healthy | Investigate when |
|---|---|---|
| `stream.state` | `running` | `reconnecting` for more than a few seconds |
| `latency.p95Ms` | tens of ms | Climbing steadily — fan-out or the database is the bottleneck |
| `fanout.droppedToLaggingClients` | `0` | Rising — clients cannot keep up; raise `SOCKET_BUFFER_CAPACITY` or lower write volume |
| `fanout.suppressedDuplicates` | small | Large and growing — the stream is repeatedly resuming over the same window |
| `stream.snapshotCache.misses` | near zero after warmup | High — raise the cache size, or enable pre-images |
| `routing.pathEntries` | matches expectations | Zero while users are subscribed — the table did not hydrate |

### Logs

Human-readable and coloured in development, one JSON object per line under `NODE_ENV=production`. Scopes: `mongo`,
`indexes`, `registry-sync`, `watcher`, `delivery`, `subscriptions`, `socket`, `http`, `server`, `container`.

Set `LOG_LEVEL=debug` to see per-event fan-out results.

---

## 17. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Connected deployment is a standalone server` | Not a replica set | §3 |
| `Invalid environment configuration` | Missing or malformed `.env` | The message names each offending key |
| `JWT_SECRET must be at least 16 characters` | Secret too short | Generate one, §4 |
| `SHARD_INDEX must be less than SHARD_COUNT` | Misconfigured sharding | §15 |
| `MongoServerSelectionError` | IP not allowed, or wrong host | Atlas → Network Access; check the URI |
| `pre-images unavailable` warning | Deployment refused `collMod` | Harmless. Before-values come from the snapshot cache instead. |
| Console loads, status stuck on `Connecting` | WebSocket blocked by a proxy | Allow upgrade headers, or let Socket.IO fall back to polling |
| Signed in, no events arrive | Not subscribed to the changed field | Open the field tree and check the scope badge |
| Events arrive for fields you did not pick | You are subscribed to an ancestor | Ticking `stats` covers `stats.points` by design |
| Second tab signs the first one out | Same origin, one token in `localStorage` | Use `127.0.0.1` for the second session, §8 |
| `409 CONFLICT` on register | Email already exists | Sign in, or use another address |
| `403 FORBIDDEN` on a write | Subscriber account | Sign in as the administrator |
| Nothing after restarting | Checkpoint resumed past the events | Expected; make a new change |
| `resume token not found` | Oplog rolled past the checkpoint | Delete the `stream_checkpoints` document and restart |
| Integration tests time out | Slow or unreachable cluster | Check `MONGODB_URI`; they allow 15 s per assertion |

### Starting over

```javascript
use enterprisebot
db.notifications.deleteMany({})
db.subscriptions.deleteMany({})
db.stream_checkpoints.deleteMany({})
```

Then `npm run seed` and restart.

---

## 18. Security notes

What is in place:

- Passwords hashed with bcrypt at cost 10; a failed login still performs a comparison so response time does not
  reveal whether the account exists.
- JWT bearer tokens, 12 hours by default, verified identically by the REST API and the socket handshake.
- Role checks on every administrative route; subscribers cannot write.
- Writable fields are allow-listed, so a patch cannot reach `_id` or invent fields.
- Every request body and query is validated with zod before it reaches a service.
- Internal errors are logged server-side and returned as a generic message.
- `.env` is git-ignored; `.env.example` carries no real credentials.

What a production deployment would still need:

- HTTPS termination, and a CORS origin allow-list in place of the development default
- Refresh tokens and revocation
- Rate limiting on `/api/auth/*` — the token bucket currently guards delivery, not sign-in
- A retention policy on `notifications`
- Secrets from a manager rather than a file

---

## 19. Project layout

```
enterprisebot/
├── src/
│   ├── core/                      data structures, independent of the application
│   │   ├── field-path-trie.ts         subscription matching
│   │   ├── hybrid-logical-clock.ts    event ordering and the replay cursor
│   │   ├── ring-buffer.ts             bounded per-connection queue
│   │   ├── token-bucket.ts            per-connection rate limit
│   │   ├── lru-cache.ts               document snapshots for before-values
│   │   ├── bloom-filter.ts            idempotency pre-filter
│   │   ├── retry-scheduler.ts         min-heap of deferred retries
│   │   ├── jump-hash.ts               shard assignment
│   │   ├── streaming-quantile.ts      constant-memory latency percentiles
│   │   └── sliding-window-counter.ts  per-second throughput
│   ├── realtime/
│   │   ├── change-stream-watcher.ts   tails the oplog, normalises, checkpoints
│   │   ├── subscription-registry.ts   the routing table
│   │   ├── registry-sync.ts           keeps the table correct across processes
│   │   ├── delivery-engine.ts         fan-out, persistence, exactly-once
│   │   ├── connection-hub.ts          live sockets and backpressure
│   │   └── socket-gateway.ts          authentication and replay
│   ├── domain/                    types and the field-level diff
│   ├── services/                  auth, teams, subscriptions, notifications
│   ├── http/                      routes and middleware
│   ├── db/                        connection and schema
│   ├── observability/metrics.ts   counters, rates and percentiles
│   ├── config/                    validated environment
│   ├── container.ts               composition root
│   ├── app.ts                     express wiring
│   └── server.ts                  entry point and shutdown
├── public/                        console, no build step
│   ├── index.html
│   ├── styles.css
│   └── js/                        api, store, realtime, views, field-tree, palette, dom, main
├── scripts/                       seed.ts, simulate.ts
├── tests/                         core/ unit, integration/ end-to-end
├── MANUAL.md                      this document
├── WRITEUP.md                     design reasoning and sources
└── README.md                      index and quick start
```

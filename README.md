# EnterpriseBot

Real-time notification service for MongoDB. Users register, subscribe to an IPL team — optionally down to individual
fields of the team document — and receive changes as they happen. Changes that arrive while a user is offline are kept
and replayed the next time they sign in.

Design notes and the reasoning behind the approach are in [WRITEUP.md](WRITEUP.md).

---

## What it does

| Requirement | How it is met |
|---|---|
| Register and sign in | `bcrypt` password hashing, JWT bearer tokens shared by the REST API and the socket handshake |
| Subscribe to a team | `POST /api/subscriptions` with `paths: ["*"]` |
| Subscribe to a single field | the same call with `paths: ["stats.points", "captain"]` |
| Notified in real time | a change stream on `teams` fans out over Socket.IO |
| Administrator changes the data | via `PATCH /api/admin/teams/:code`, or by writing to MongoDB directly — the pipeline is driven by the change stream, not by the write path |
| Data persists while logged out | every match is written to a `notifications` collection before any push is attempted |
| Shown on next sign-in | the client sends the clock stamp of the last change it saw and the server replays everything newer |

---

## Requirements

- **Node.js 20 or newer** (developed on 24). `node -v`
- **MongoDB 6.0+ as a replica set or Atlas cluster.** Change streams do not exist on a standalone server; the app
  refuses to start against one. A free Atlas M0 tier is enough.
- No other services. No Redis, no message broker, no build step for the front end.

---

## Install and run

```bash
npm install
cp .env.example .env        # then edit MONGODB_URI and JWT_SECRET
npm run seed                # creates collections, indexes, 10 IPL teams, 3 accounts
npm run dev                 # http://localhost:4000
```

Open <http://localhost:4000>. The sign-in screen lists the seeded accounts; selecting one fills the form.

| Account | Password | Role |
|---|---|---|
| `rohan@enterprisebot.dev` | `Rohan@12345` | subscriber |
| `priya@enterprisebot.dev` | `Priya@12345` | subscriber |
| `admin@enterprisebot.dev` | `Admin@12345` | administrator |

For production: `npm run build && npm start`.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `MONGODB_URI` | — | Required. Replica set or Atlas connection string |
| `MONGODB_DB` | `enterprisebot` | Database name |
| `PORT` | `4000` | HTTP and socket port |
| `JWT_SECRET` | — | Required, 16 characters minimum |
| `JWT_TTL` | `12h` | Token lifetime |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | see `.env.example` | Administrator created by `npm run seed` |
| `SHARD_COUNT` / `SHARD_INDEX` | `1` / `0` | Run several instances, each owning a slice of the teams |
| `SOCKET_BUFFER_CAPACITY` | `256` | Outbound queue depth per connection before it is told to resync |
| `SOCKET_RATE_BURST` / `SOCKET_RATE_REFILL` | `60` / `20` | Per-connection delivery budget |

The app validates this configuration at startup and names anything missing or malformed instead of failing later.

---

## Trying it out

### In the browser

1. Sign in as **Rohan**. The status in the header reads `Live` once the socket is up.
2. Press **Follow** on Chennai Super Kings. You are now subscribed to every field.
3. Field chips appear. Press `stats.points` and `captain` — the subscription narrows to those two paths.
4. In a second browser (or a private window), sign in as **admin**. Use *Edit a team* to set `coach` on CSK.
   Nothing appears in Rohan's ledger: nobody subscribed to that field.
5. Set `stats.points` to `6`. It arrives immediately, showing the old value and the new one.
6. Press **Record a win**. Four stat fields change at once, but Rohan is sent only `stats.points`.
7. Sign Rohan out, change something on CSK, then sign back in. The missed changes are replayed, marked unread.

> Two sessions in the same browser need different origins, because the token is held in `localStorage`.
> Use `http://localhost:4000` in one tab and `http://127.0.0.1:4000` in the other.

### From a script

`npm run simulate` writes a sequence of field-level updates straight to MongoDB, bypassing the API, to show that the
pipeline follows the database rather than the HTTP layer. Set `SIMULATE_DELAY_MS` to change the pacing.

### From the shell

```bash
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"rohan@enterprisebot.dev","password":"Rohan@12345"}' | jq -r .token)

# Subscribe to two fields
curl -s -X POST localhost:4000/api/subscriptions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"team":"CSK","paths":["stats.points","captain"]}'

ADMIN=$(curl -s -X POST localhost:4000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@enterprisebot.dev","password":"Admin@12345"}' | jq -r .token)

# A field nobody subscribed to: no notification
curl -s -X PATCH localhost:4000/api/admin/teams/CSK \
  -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"coach":"Eric Simons"}'

# A subscribed field: one notification
curl -s -X PATCH localhost:4000/api/admin/teams/CSK \
  -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"stats":{"points":6}}'

curl -s "localhost:4000/api/notifications?limit=5" -H "Authorization: Bearer $TOKEN" | jq
```

---

## API

All routes except `/health`, `/api/auth/register` and `/api/auth/login` need `Authorization: Bearer <token>`.

### Authentication

| Method | Path | Body | Returns |
|---|---|---|---|
| `POST` | `/api/auth/register` | `{ email, password, displayName }` | `{ user, token }` |
| `POST` | `/api/auth/login` | `{ email, password }` | `{ user, token }` |
| `GET` | `/api/auth/me` | — | `{ user, subscriptions, unreadCount }` |

### Teams

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/teams` | every team with its follower count |
| `GET` | `/api/teams/fields` | the field paths that may be subscribed to |
| `GET` | `/api/teams/:idOrCode` | one team |

### Subscriptions

| Method | Path | Body |
|---|---|---|
| `GET` | `/api/subscriptions` | — |
| `POST` | `/api/subscriptions` | `{ team: "CSK", paths: ["stats.points"] }` — creates or replaces |
| `DELETE` | `/api/subscriptions/:team` | — |

`paths` accepts `"*"` for the whole document or any dotted path, including into arrays (`squad.2.role`). Subscribing to
`stats` covers everything beneath it.

### Notifications

| Method | Path | Query / body |
|---|---|---|
| `GET` | `/api/notifications` | `since`, `before`, `limit`, `unreadOnly`, `teamCode` |
| `POST` | `/api/notifications/read` | `{ ids: [...] }` |
| `POST` | `/api/notifications/read-all` | — |
| `DELETE` | `/api/notifications` | — |

`since` and `before` take a hybrid clock stamp, the `hlc` field of a notification. Paging is keyset based, so page 50
costs the same as page 1.

### Administration (role `admin`)

| Method | Path | Body |
|---|---|---|
| `POST` | `/api/admin/teams` | a full team document |
| `PATCH` | `/api/admin/teams/:idOrCode` | a partial document, e.g. `{"stats":{"points":6}}` |
| `POST` | `/api/admin/teams/:idOrCode/match-result` | `{ outcome: "win" \| "loss", netRunRateDelta }` |
| `DELETE` | `/api/admin/teams/:idOrCode` | — |
| `GET` | `/api/admin/stats` | watcher state, delivery counters, routing table size, live connections |

A patch is applied with `$set` on flattened dotted paths, so the change stream reports exactly the fields that moved —
replacing the whole document would make every field look changed and wake every subscriber.

### Socket events

Connect with `io(url, { auth: { token } })`.

| Direction | Event | Payload |
|---|---|---|
| server → client | `ready` | `{ user, subscriptions, unreadCount }` |
| server → client | `notification` | one notification |
| server → client | `resync` | the live feed fell behind; reload history |
| client → server | `sync` | `{ since }` — replays everything newer, acknowledged with a count |
| client → server | `notification:read` | `{ ids }` |

---

## Tests

```bash
npm test              # 95 unit tests, no network
npm run test:integration   # 9 end-to-end tests, needs MONGODB_URI
npm run test:all
npm run typecheck
```

The unit tests cover the data structures: trie matching, clock monotonicity, ring buffer wraparound and overflow,
token bucket refill, LRU eviction, bloom filter error rate, heap ordering, hash distribution and remap ratio, and the
document diff.

The integration tests run against a real replica set with nothing mocked — a write lands in MongoDB, the change stream
picks it up, and the assertions check who received what. They create their own team and users and remove them
afterwards.

---

## Layout

```
src/
  core/            data structures, each independent of the app
    field-path-trie.ts        subscription matching
    hybrid-logical-clock.ts   event ordering and the replay cursor
    ring-buffer.ts            bounded per-connection queue
    token-bucket.ts           per-connection rate limit
    lru-cache.ts              document snapshots for before-values
    bloom-filter.ts           idempotency pre-filter
    retry-scheduler.ts        min-heap of deferred retries
    jump-hash.ts              shard assignment
  realtime/
    change-stream-watcher.ts  tails the oplog, normalises events, checkpoints
    subscription-registry.ts  the routing table
    registry-sync.ts          keeps the routing table correct across processes
    delivery-engine.ts        fan-out, persistence, exactly-once
    connection-hub.ts         live sockets, backpressure
    socket-gateway.ts         authentication and replay
  domain/          types and the field-level diff
  services/        auth, teams, subscriptions, notifications
  http/            routes, middleware
  db/              connection and schema
public/            the browser client, no build step
scripts/           seed and simulate
tests/             unit and integration
```

---

## Operational notes

- **Restart safety.** The resume token of the last processed change is checkpointed every 500 ms. A restart continues
  from that oplog position rather than losing the gap or replaying the whole window.
- **Running more than one instance.** Set `SHARD_COUNT` to the number of processes and give each a distinct
  `SHARD_INDEX`. Each one tails the same stream but only handles the teams in its own jump-hash bucket, so no event is
  delivered twice. The routing table converges on every instance through a change stream on `subscriptions`.
- **Pre-images.** `npm run seed` tries to enable `changeStreamPreAndPostImages` on `teams` so before-values come
  straight from the change event. If the deployment refuses, the watcher falls back to an in-memory snapshot cache and
  logs that it did.
- **Slow clients.** A connection that stops reading fills its ring buffer, is marked lagged, and is sent a `resync`
  instead of an unbounded queue. Nothing is lost — the durable log is the recovery path.

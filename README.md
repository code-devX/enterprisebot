# EnterpriseBot

Subscribe to a MongoDB document — or to one field inside it — and receive changes in real time.

Register, follow an IPL team, and narrow the subscription to exactly the fields you care about. An administrator
changes the data through the API or by writing straight to the database; subscribers see the change within
milliseconds. Changes that happen while a subscriber is away are stored and replayed when they return.

| Document | Contents |
|---|---|
| **[MANUAL.md](MANUAL.md)** | Usage manual — requirements, install, configuration, every endpoint, the socket protocol, operations and troubleshooting |
| **[WRITEUP.md](WRITEUP.md)** | How the solution was arrived at — what was considered, what was discarded and why, with sources |

---

## Quick start

Needs **Node.js 20+** and a **MongoDB 6+ replica set** — change streams read the oplog, so a standalone `mongod` has
none. A free Atlas cluster works out of the box; [MANUAL.md §3](MANUAL.md#3-getting-a-mongodb-that-supports-change-streams)
covers every option.

```bash
npm install
cp .env.example .env          # set MONGODB_URI and JWT_SECRET
npm run seed                  # indexes, 10 IPL teams, 3 accounts
npm run dev                   # http://localhost:4000
```

Sign in as `rohan@enterprisebot.dev` / `Rohan@12345`, follow a team, press **Choose fields** and tick
`stats.points`. Then, in another terminal:

```bash
npm run simulate              # writes straight to MongoDB, bypassing the API
```

Only the changes to the fields you ticked arrive. That is the whole idea.

---

## How it works

```
MongoDB change stream ──▶ field diff ──▶ path trie ──▶ durable log ──▶ sockets
  one cursor per            dotted paths   whose paths    one row per     live push
  collection, resumable     + before/after  matched       subscriber      to whoever is on
```

A change is written down before it is pushed. An offline subscriber has unread rows and no socket; signing in
replays from the same collection the live path writes to. One mechanism, not two — the socket is an optimisation over
the record, never the record itself.

Matching uses a **prefix tree over path segments**, one per team. Walking a changed path from the root collects both
exact subscribers and ancestor subscribers in a single descent, so the cost depends on the depth of the field path and
not on how many people follow the team.

## Engineering notes

| Structure | Where | Why |
|---|---|---|
| Field path trie | Subscription matching | Ancestor, exact and descendant matches in one `O(depth)` walk |
| Hybrid logical clock | Event ordering | Fixed-width hex, so lexicographic order is chronological — one value serves as sort key, index key, paging cursor and replay cursor |
| Bloom filter | Idempotency pre-filter | Clears the majority with no I/O; only suspects reach the unique `(userId, eventId)` index, so a false positive costs a read and never a dropped notification |
| Ring buffer + token bucket | Per connection | Bounds the memory and the write rate one slow client can cost, with a `resync` signal instead of unbounded growth |
| Min-heap retry scheduler | Reconnects and failed writes | One timer armed to the earliest due task, with decorrelated jitter |
| Jump consistent hashing | Shard assignment | Stateless, `O(ln n)`, moves the optimal `1/n` of keys when the instance count changes |
| P² streaming quantiles | Latency percentiles | p50/p95/p99 over an unbounded stream in five numbers per quantile |
| Sliding window counter | Throughput | Per-second buckets with lazy expiry — reading a rate is a handful of array reads |
| LRU cache | Document snapshots | Supplies before-values where the deployment will not enable pre-images |

All nine are covered by unit tests that exercise them independently of the application.

## Verifying

```bash
npm test                   # 112 unit tests, no network needed
npm run test:integration   # 9 end-to-end tests against a real replica set, nothing mocked
npm run test:all           # 121
npm run typecheck
```

The integration tests boot the whole container on an ephemeral port, connect real Socket.IO clients, write to
MongoDB and assert who received what: that a field change reaches only that field's subscribers, that a multi-field
write is projected down to each subscriber's own paths, that offline changes replay in order, and that exactly one
row exists per subscriber per source event.

## Layout

```
src/core/           data structures, independent of the application
src/realtime/       watcher, routing table, delivery, sockets
src/domain/         types and the field-level diff
src/services/       auth, teams, subscriptions, notifications
src/http/           routes and middleware
src/observability/  counters, rates and percentiles
public/             the console — no build step, no framework
scripts/            seed.ts, simulate.ts
tests/              core/ unit, integration/ end-to-end
```

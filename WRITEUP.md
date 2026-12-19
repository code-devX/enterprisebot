# How this was built

The brief is short enough to restate in one line: let an HTTP client subscribe to changes in a MongoDB database in
real time, keep the data for them while they are away, and — for extra credit — let them subscribe to a single field
rather than a whole document.

That last clause is the one that shapes the design. Everything else is a well-trodden path.

---

## 1. Finding out that MongoDB changed

Three options, in the order I looked at them.

**Poll the collection.** A `setInterval` that re-reads documents and diffs them against the last copy. It needs no
special deployment, which is its only merit. The cost is proportional to the number of watchers times the polling
frequency, latency is half the interval, and a document that changes twice between polls loses the intermediate state.
Discarded quickly.

**Tail the oplog directly.** Before 3.6 this was how everyone did it — open a tailable cursor on `local.oplog.rs` and
parse the raw entries. It works, and libraries like `mongo-oplog` still wrap it. But it requires privileges on the
`local` database, the entry format is internal and has changed between releases, and you get no resume semantics
beyond remembering a timestamp. It is the thing change streams were built to replace.

**Change streams.** A server-side aggregation over the oplog, exposed as a cursor, with a resume token per event. This
is the right answer and what the service uses. The relevant properties:

- `updateDescription.updatedFields` reports exactly which paths an update touched, as dotted strings. The server has
  already done the field-level diffing. That is the feature which makes field-level subscriptions cheap rather than
  something I would have to compute by diffing whole documents.
- `resumeAfter` takes a token from any prior event and continues from that position in the oplog.
- `fullDocumentBeforeChange` gives the pre-image, if the collection has `changeStreamPreAndPostImages` enabled.

The one hard requirement is a replica set — change streams read the oplog, and a standalone `mongod` has none. The app
checks the topology on connect and refuses to start otherwise rather than failing confusingly later.

**One stream, not one per subscriber.** An early version opened a change stream per subscription, which is the obvious
first thing to write and the wrong shape: each stream is a server-side cursor, so a thousand subscribers means a
thousand cursors on the primary. One stream per collection, fanned out in process, is the design that survives.

### What an update event actually gives you

```js
{
  _id: { _data: '8265...' },                       // resume token, also the event identity
  operationType: 'update',
  documentKey: { _id: ObjectId('...') },
  updateDescription: {
    updatedFields: { 'stats.points': 6 },          // which paths moved, and to what
    removedFields: [],
    truncatedArrays: []
  },
  fullDocument: { ... },                           // with fullDocument: 'updateLookup'
  clusterTime: Timestamp(...)
}
```

`updatedFields` says what the field became but not what it was. Pre-images supply the previous value directly; the
service asks for them with `whenAvailable` and keeps an LRU of recent document snapshots as a fallback, because
pre-images are a cluster-level setting I cannot assume. Having both means the before/after pair in the UI works on any
replica set.

One subtlety worth knowing: `$set`-ing a field to the value it already holds does not appear in `updatedFields` at all.
MongoDB reports what changed, not what was written. That is why the administrator endpoint applies patches with `$set`
on flattened dotted paths instead of replacing the document — a whole-document replace marks every field as changed and
wakes every subscriber.

---

## 2. Getting it to the browser

**Server-sent events** were tempting: unidirectional push is exactly the shape of this problem, it is plain HTTP, and
it reconnects on its own. Two things ruled it out. `EventSource` cannot set an `Authorization` header, so the token has
to travel in the query string and end up in access logs. And there is no clean channel back from the client, which I
need for the replay cursor and read receipts.

**A raw `ws` server** is the lightest thing that works, and I would have had to write heartbeats, reconnect with
backoff, and a room abstraction on top of it — three things that are easy to get subtly wrong.

**Socket.IO**, chosen. Acknowledgement callbacks make the `sync` handshake a request/response rather than a pair of
events, reconnection and heartbeats are handled, and the handshake carries the JWT in `auth` where it belongs. The cost
is a non-standard wire protocol and a client library, which is an acceptable price here.

---

## 3. Field-level subscriptions

This is the interesting part.

A change arrives carrying a set of dotted paths, say `['stats.points']`. Three groups of subscribers must hear about
it:

1. whoever subscribed to `stats.points` exactly;
2. whoever subscribed to an **ancestor** — `stats`, or the whole document — because the change happened inside what
   they are watching;
3. whoever subscribed to a **descendant**, say `stats.points.bonus`, because replacing a parent replaces everything
   below it.

The obvious implementation is a list of `(user, paths)` and a nested loop: for every subscriber, for every subscribed
path, for every changed path, test for a prefix relationship. That is `O(S × P × C)` per event. It is fine for ten
users and falls over exactly where a notification service is supposed to work — a popular team with a hundred thousand
followers.

The structure that fits is a **prefix tree over path segments**, one per team. Insert `stats.points` as `stats` →
`points` and record the subscriber at the terminal node. To match a changed path, walk it from the root and collect
members at every node you pass — that is group 1 and group 2 in a single descent, `O(d)` where `d` is the depth of the
path, bounded by the schema rather than by the number of subscribers. Group 3 is the subtree below the terminal node,
and each node carries a `subtreeSize` counter so an empty subtree is skipped in constant time instead of walked.

```
root ─┬─ stats ──┬── points ── {alice, bob}
      │          └── position ── {carol}
      └─ captain ── {dave}

changed: stats.points  →  walk stats, then points
                          collect {} at stats, {alice, bob} at points
                          subtree below points is empty → done
carol and dave are never examined.
```

Matching cost became independent of how many people follow a team, which is the property worth having. The unit tests
include a case with 40,000 subscribers on two sibling paths to keep that honest.

Two refinements followed from using it:

- **Wildcard at the root.** Subscribing to the whole document is just a member on the root node, so it falls out of
  the same walk with no special case in the matching loop.
- **Payload projection.** Once you know which of a subscriber's paths matched, you can also trim the notification to
  those fields. When the administrator records a win, four stat fields change, but someone watching only
  `stats.points` is sent only `stats.points`. The subscription controls what you are told, not just whether you are
  told.

---

## 4. Ordering

Change streams deliver in order on one stream, but the client needs a cursor it can store and send back as "this is
the last thing I saw" — and several events frequently land in the same millisecond, so a wall-clock timestamp cannot
break the tie.

A Lamport counter orders events but cannot be compared against anything the client already has. A wall clock is
comparable but not monotonic across a restart or a clock adjustment. A **hybrid logical clock** (Kulkarni et al.,
2014) is both: wall time that stays within clock drift of real time, plus a counter that increments for events sharing
a millisecond and resets when time moves on.

The stamp is encoded as a fixed-width hex string, which means lexicographic order and chronological order are the same
thing. The same value is the Mongo sort key, the index key, the keyset paging cursor and the client's replay cursor,
with no conversion anywhere. The clock itself is checkpointed with the resume token so it survives a restart.

---

## 5. Durability, and the offline requirement

The brief asks that data survive a user being logged out. The temptation is to treat that as a separate feature — a
queue, or a catch-up job. It is not: it is what happens when you write the notification down before you try to send it.

So the order is always: resolve subscribers, write one row per subscriber, then push to whoever is connected. An
offline user simply has unread rows and no socket. Signing in replays them from the same collection the live path
writes to. There is one mechanism, not two, and the live socket is an optimisation over the record rather than the
record itself.

**Exactly-once per user per event.** A resumed change stream will legitimately re-present events it has already
handled — resume semantics are at-least-once. A unique index on `(userId, eventId)` makes a replayed event a duplicate
key error instead of a second notification, and the batch is inserted unordered so one duplicate does not block the
rest.

In front of that index sits a **bloom filter** over `eventId:userId`. It is a pre-filter, never the decision: a
negative answer is certain, so those recipients skip the check entirely; a positive answer is only a suspicion, and
those few are confirmed against the index in one covered query. A false positive costs one indexed read. It cannot
cost a dropped notification, because the read decides and the filter does not.

I went back and corrected this. The first version used the filter to skip delivery on a positive, which is wrong —
a false positive would have silently swallowed a real notification. A probabilistic structure can be allowed to
create work, never to suppress it.

---

## 6. Slow clients

A socket that stops reading while events keep arriving is an unbounded queue in disguise, and the failure shows up as
heap growth rather than as a dropped connection.

Each connection gets a fixed-size **ring buffer** and a **token bucket**. The buffer caps the memory one client can
hold; on overflow the oldest event is dropped, the connection is marked lagged, and it is sent a `resync` telling it to
reload history. The bucket caps how fast a hot document can make the server write to that client, refilled lazily from
elapsed time so idle connections cost nothing.

This is the contract a Redis stream consumer or a Postgres replication slot offers, and it is only safe because the
durable log exists: dropping an in-memory event is a performance event, not a correctness one.

---

## 7. Surviving restarts and running more than one process

**Restarts.** The resume token of the last processed event is written to a checkpoint document, coalesced to at most
one write per 500 ms so a burst of a thousand events costs one upsert rather than a thousand. On boot the watcher
resumes from it.

**Reconnects.** Every deferred retry — stream reconnects, failed notification writes — goes through a single binary
min-heap keyed by due time, with one timer armed to the root. Giving each retry its own `setTimeout` makes live timers
grow with the backlog. Backoff uses decorrelated jitter rather than plain exponential, because the failure mode worth
designing for is every worker losing the same upstream at the same instant and then retrying in lockstep.

**More than one process.** Each instance tails the same stream but handles only the documents in its own bucket, using
**jump consistent hashing** (Lamping & Veach, 2014) on the team id. Ring-based consistent hashing needs a sorted
structure of virtual nodes and megabytes of state for a decent distribution; jump hash needs no state at all, runs in
`O(ln n)`, and moves the optimal `1/n` keys when the bucket count changes. The test asserts the remap ratio for
4 → 5 buckets lands near 20%.

That left a hole I only noticed while recording the demo, when a subscription deleted straight in the database kept
receiving notifications. The routing table is in memory, and it was only ever updated by the API call that happened to
land on that process. A second instance would never learn about a subscription created by the first, which quietly
made the sharding story untrue. The fix is a second change stream, on `subscriptions`, that applies inserts, updates
and deletes to the routing table wherever the write happened. Same machinery, and now the table converges on every
instance and on direct database writes alike.

---

## 8. Measuring it

A real-time system that cannot tell you its own latency is a system you have to trust. I wanted the console to show
the number, which meant deciding where to measure from and how to summarise it.

**Where from.** The useful figure is detection to arrival: the moment the watcher saw the change event, to the moment
the browser rendered it. So `detectedAt` is stamped on the normalised change, carried through the notification row,
and returned in the payload — the client subtracts it from its own clock for the per-event figure, and the server
records its own detection-to-persisted span for the percentiles.

**How to summarise.** The honest answer for percentiles is to keep every sample and sort, which is `O(n)` memory for
something that runs forever. Reservoir sampling bounds the memory but gives you an estimate whose error you cannot
state for the tail, which is the part anyone actually asks about. A t-digest is the right answer at scale and is
several hundred lines of merging logic.

What this needs is p50, p95 and p99 over an unbounded stream in constant memory, and that is exactly the problem the
**P-square algorithm** (Jain & Chlamtac, 1985) solves. It keeps five markers per quantile — the minimum, the
estimate, the maximum and two flanking positions — and on each sample it adjusts marker heights using a piecewise
parabolic interpolation, nudging each marker towards where it ought to be for the count so far. Five numbers per
quantile, one pass, no sorting, no sample retention. The first five observations are kept exactly and used to
initialise the markers. The test asserts the estimates against exactly-computed quantiles over a skewed
distribution, which is where a bad estimator shows itself.

**Rates.** Totals say nothing about whether the system is busy now. Throughput uses a **sliding window counter**: a
fixed array of per-second buckets with the second each one was stamped in, so a bucket that has aged out is treated
as zero rather than being cleared by a sweep. Reading the rate over the last ten seconds is ten array reads, and
recording an event is one add. The alternative — a timestamp list filtered on read — grows with traffic for a number
that is thrown away immediately.

Both of these are the same bargain as the bloom filter: give up exactness in a place where exactness buys nothing, in
exchange for a bound that holds whatever the load does. The one place where I did not take that bargain is delivery
itself, where the unique index decides.

---

## 9. Things deliberately left out

- **A message broker.** Redis or Kafka between the watcher and the sockets would decouple fan-out from delivery and is
  what I would reach for past a few thousand concurrent connections. It is a second piece of infrastructure to run,
  and MongoDB is already a durable ordered log here. The seam exists — `DeliveryEngine` does not know what a socket
  is — so it is an addition rather than a rewrite.
- **Refresh tokens.** Access tokens expire in 12 hours and that is the whole session model. Rotation is a real
  concern and not one this brief exercises.
- **Notification retention.** The collection grows without bound. A TTL index on `createdAt`, or archiving read rows,
  is the obvious next step.
- **Per-user delivery preferences.** Email or push digests are an obvious product direction and no part of the
  question asked.

### Known limits

- Fan-out for one event is a single `bulkWrite` of all matched subscribers. Past a few thousand subscribers on one
  document, that wants chunking and a queue.
- The routing table is held per process. It converges through the `subscriptions` stream, but it is still bounded by
  the memory of one process; past that it belongs in a shared store.
- The bloom filter is reset wholesale when it exceeds its configured load rather than being aged. A rotating pair of
  filters would hold the error rate steadier.

---

## 10. Sources

- MongoDB manual — [Change Streams](https://www.mongodb.com/docs/manual/changeStreams/),
  [Change events](https://www.mongodb.com/docs/manual/reference/change-events/), and
  [document pre- and post-images](https://www.mongodb.com/docs/manual/changeStreams/#change-streams-with-document-pre--and-post-images).
  The `updateDescription` reference is what made field-level subscriptions tractable.
- Kulkarni, Demirbas, Madappa, Avva, Leone — *Logical Physical Clocks and Consistent Snapshots in Globally Distributed
  Databases* (2014), for the hybrid logical clock.
- Lamping & Veach — *A Fast, Minimal Memory, Consistent Hash Algorithm* (2014), for jump consistent hashing.
- Jain & Chlamtac — *The P-square Algorithm for Dynamic Calculation of Quantiles and Histograms Without Storing
  Observations* (1985), for the constant-memory latency percentiles.
- Kirsch & Mitzenmacher — *Less Hashing, Same Performance: Building a Better Bloom Filter* (2006), for deriving `k`
  hashes from two.
- AWS Architecture Blog — *Exponential Backoff and Jitter*, for decorrelated jitter over plain exponential backoff.
- Socket.IO documentation on middleware and handshake authentication.
- The ring-buffer-plus-resync contract is modelled on how Redis Streams consumer groups and Postgres logical
  replication slots handle a consumer that falls behind.

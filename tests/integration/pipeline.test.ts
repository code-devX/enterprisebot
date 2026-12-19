import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { ObjectId } from 'mongodb';
import { createContainer, type Container } from '../../src/container.js';
import { createApp } from '../../src/app.js';
import type { NotificationPayload } from '../../src/domain/types.js';

/**
 * Exercises the real pipeline: a write lands in MongoDB, the change stream picks
 * it up, the routing table resolves subscribers, and the socket delivers to the
 * right ones. Nothing here is mocked, because the parts worth testing are the
 * ones that only exist when a real replica set is on the other end.
 */

const RUN = new ObjectId().toHexString().slice(-6);
const TEAM_CODE = `T${RUN.slice(0, 3).toUpperCase()}`;
const WAIT_MS = 15_000;

let container: Container;
let server: Server;
let baseUrl: string;

interface Actor {
  id: string;
  email: string;
  token: string;
  socket?: Socket;
  received: NotificationPayload[];
}

const actors: Record<'points' | 'coach' | 'offline', Actor> = {} as never;
let teamId: ObjectId;

beforeAll(async () => {
  container = await createContainer();
  server = createServer(createApp(container));
  container.gateway.attach(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('server did not bind a port');
  baseUrl = `http://127.0.0.1:${address.port}`;

  const team = await container.teams.create({
    code: TEAM_CODE,
    name: `Integration Test XI ${RUN}`,
    shortName: 'Test XI',
    city: 'Testville',
    homeGround: 'Integration Oval',
    captain: 'First Captain',
    coach: 'First Coach',
    titles: 0,
    accentColor: '#5fd39b',
    squad: [{ name: 'Opener One', role: 'Batter', country: 'India' }],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 11 },
  });
  teamId = team._id;

  for (const [key, paths] of [
    ['points', ['stats.points']],
    ['coach', ['coach']],
    ['offline', ['stats.position']],
  ] as const) {
    const email = `${key}-${RUN}@integration.test`;
    const { user, token } = await container.auth.register({
      email,
      password: 'Integration@123',
      displayName: `${key} tester`,
    });
    await container.subscriptions.subscribe(user.id, TEAM_CODE, paths);
    actors[key] = { id: user.id, email, token, received: [] };
  }

  await Promise.all([connect(actors.points), connect(actors.coach)]);
}, 90_000);

afterAll(async () => {
  for (const actor of Object.values(actors)) actor.socket?.disconnect();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  const userIds = Object.values(actors).map((actor) => new ObjectId(actor.id));
  await container.repos.notifications.deleteMany({ userId: { $in: userIds } });
  await container.repos.subscriptions.deleteMany({ userId: { $in: userIds } });
  await container.repos.users.deleteMany({ _id: { $in: userIds } });
  await container.repos.teams.deleteOne({ _id: teamId });

  await container.shutdown();
}, 60_000);

async function connect(actor: Actor): Promise<void> {
  const socket = io(baseUrl, { auth: { token: actor.token }, transports: ['websocket'] });
  actor.socket = socket;
  socket.on('notification', (payload: NotificationPayload) => actor.received.push(payload));
  await new Promise<void>((resolve, reject) => {
    socket.once('ready', () => resolve());
    socket.once('connect_error', reject);
    setTimeout(() => reject(new Error(`${actor.email} never became ready`)), WAIT_MS);
  });
}

function waitForNotification(
  actor: Actor,
  predicate: (payload: NotificationPayload) => boolean,
): Promise<NotificationPayload> {
  const existing = actor.received.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      actor.socket?.off('notification', listener);
      reject(new Error(`${actor.email} did not receive a matching notification in ${WAIT_MS}ms`));
    }, WAIT_MS);

    const listener = (payload: NotificationPayload): void => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      actor.socket?.off('notification', listener);
      resolve(payload);
    };
    actor.socket?.on('notification', listener);
  });
}

const settle = (ms = 2_500): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('change stream to subscriber pipeline', () => {
  it('delivers a field change only to the subscribers of that field', async () => {
    const before = actors.coach.received.length;
    await container.teams.patch(TEAM_CODE, { stats: { points: 2 } });

    const delivered = await waitForNotification(actors.points, (payload) =>
      payload.changedPaths.includes('stats.points'),
    );

    expect(delivered.teamCode).toBe(TEAM_CODE);
    expect(delivered.operation).toBe('update');
    expect(delivered.matchedPaths).toEqual(['stats.points']);

    await settle();
    expect(actors.coach.received.length).toBe(before);
  });

  it('reports the previous and the new value of the field', async () => {
    await container.teams.patch(TEAM_CODE, { coach: 'Second Coach' });

    const delivered = await waitForNotification(actors.coach, (payload) =>
      payload.changes.some((change) => change.path === 'coach'),
    );
    const change = delivered.changes.find((entry) => entry.path === 'coach');

    expect(change).toEqual({ path: 'coach', before: 'First Coach', after: 'Second Coach' });
  });

  it('narrows the payload to the subscriber own fields on a multi-field write', async () => {
    await container.teams.patch(TEAM_CODE, {
      stats: { points: 6, position: 4, netRunRate: 1.25 },
    });

    const delivered = await waitForNotification(
      actors.points,
      (payload) =>
        payload.changes.some((change) => change.path === 'stats.points' && change.after === 6),
    );

    expect(delivered.changedPaths).toEqual(
      expect.arrayContaining(['stats.points', 'stats.position', 'stats.netRunRate']),
    );
    expect(delivered.changes.map((change) => change.path)).toEqual(['stats.points']);
  });

  it('stores a change made while the subscriber is offline and replays it on reconnect', async () => {
    const offline = actors.offline;
    expect(offline.socket).toBeUndefined();

    await container.teams.patch(TEAM_CODE, { stats: { position: 7 } });
    await settle(4_000);

    const stored = await container.notifications.history(offline.id, { unreadOnly: true });
    expect(stored.items.length).toBeGreaterThan(0);
    expect(stored.unreadCount).toBeGreaterThan(0);

    await connect(offline);
    const replayed = await new Promise<NotificationPayload[]>((resolve, reject) => {
      offline.socket!.emit('sync', {}, (result: { replayed: number }) => {
        if (typeof result?.replayed !== 'number') return reject(new Error('sync did not acknowledge'));
        setTimeout(() => resolve(offline.received), 500);
      });
      setTimeout(() => reject(new Error('sync never acknowledged')), WAIT_MS);
    });

    expect(replayed.some((payload) => payload.changes.some((change) => change.path === 'stats.position'))).toBe(
      true,
    );
  });

  it('writes exactly one notification per subscriber per source event', async () => {
    await container.teams.patch(TEAM_CODE, { coach: 'Third Coach' });
    const delivered = await waitForNotification(actors.coach, (payload) =>
      payload.changes.some((change) => change.after === 'Third Coach'),
    );

    const count = await container.repos.notifications.countDocuments({
      userId: new ObjectId(actors.coach.id),
      eventId: delivered.eventId,
    });

    expect(count).toBe(1);
  });

  it('keeps notifications ordered by their hybrid clock stamp', async () => {
    const page = await container.notifications.history(actors.points.id, { limit: 50 });
    const stamps = page.items.map((item) => item.hlc);

    expect([...stamps].sort().reverse()).toEqual(stamps);
  });

  it('stops routing once the subscription is removed', async () => {
    await container.subscriptions.unsubscribe(actors.coach.id, TEAM_CODE);
    const before = actors.coach.received.length;

    await container.teams.patch(TEAM_CODE, { coach: 'Fourth Coach' });
    await settle(4_000);

    expect(actors.coach.received.length).toBe(before);
  });

  it('picks up a subscription written straight to the collection', async () => {
    const userId = new ObjectId(actors.coach.id);
    await container.repos.subscriptions.insertOne({
      _id: new ObjectId(),
      userId,
      teamId,
      teamCode: TEAM_CODE,
      paths: ['homeGround'],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // The routing table converges from the subscriptions change stream, not from
    // the API call that would normally have updated it in process.
    await settle(3_000);
    expect(container.registry.pathsFor(actors.coach.id, teamId.toHexString())).toEqual(['homeGround']);

    await container.teams.patch(TEAM_CODE, { homeGround: 'Second Oval' });
    const delivered = await waitForNotification(actors.coach, (payload) =>
      payload.changes.some((change) => change.path === 'homeGround'),
    );

    expect(delivered.matchedPaths).toEqual(['homeGround']);
  });

  it('serves the unread badge and marks history read', async () => {
    const pending = await container.notifications.unreadCount(actors.points.id);
    expect(pending).toBeGreaterThan(0);

    const updated = await container.notifications.markAllRead(actors.points.id);
    expect(updated).toBe(pending);
    expect(await container.notifications.unreadCount(actors.points.id)).toBe(0);
  });
});

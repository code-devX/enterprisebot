import { describe, expect, it } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  SubscriptionRegistry,
  normalizePaths,
  pathsOverlap,
} from '../../src/realtime/subscription-registry.js';
import { projectChanges } from '../../src/realtime/delivery-engine.js';
import type { SubscriptionDocument } from '../../src/domain/types.js';

const TEAM = new ObjectId().toHexString();
const OTHER_TEAM = new ObjectId().toHexString();

describe('SubscriptionRegistry', () => {
  it('returns the subscribed paths a change overlapped', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['stats.points', 'captain']);

    expect(registry.match(TEAM, ['stats.points'])).toEqual(new Map([['alice', ['stats.points']]]));
  });

  it('leaves a field-level subscriber alone when another field changes', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['stats.points']);
    registry.set('bob', TEAM, ['coach']);

    expect([...registry.match(TEAM, ['coach']).keys()]).toEqual(['bob']);
  });

  it('matches a whole-document subscriber on any field', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['*']);

    expect(registry.match(TEAM, ['squad.2.country'])).toEqual(new Map([['alice', ['*']]]));
  });

  it('isolates teams from one another', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['stats.points']);

    expect(registry.match(OTHER_TEAM, ['stats.points']).size).toBe(0);
  });

  it('replaces paths instead of accumulating them', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['stats.points']);
    registry.set('alice', TEAM, ['coach']);

    expect(registry.pathsFor('alice', TEAM)).toEqual(['coach']);
    expect(registry.match(TEAM, ['stats.points']).size).toBe(0);
  });

  it('forgets a user across every team on removal', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['*']);
    registry.set('alice', OTHER_TEAM, ['*']);
    registry.removeUser('alice');

    expect(registry.userCount).toBe(0);
    expect(registry.teamCount).toBe(0);
  });

  it('treats an empty path list as no subscription', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, []);

    expect(registry.subscriberCount(TEAM)).toBe(0);
  });

  it('falls back to a whole-document match when a change reports no paths', () => {
    const registry = new SubscriptionRegistry();
    registry.set('alice', TEAM, ['stats.points']);

    expect(registry.match(TEAM, []).size).toBe(1);
  });

  it('rebuilds itself from stored subscriptions', () => {
    const teamId = new ObjectId();
    const rows = [
      {
        _id: new ObjectId(),
        userId: new ObjectId(),
        teamId,
        teamCode: 'CSK',
        paths: ['stats.points'],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] satisfies SubscriptionDocument[];

    const registry = new SubscriptionRegistry();
    registry.load(rows);

    expect(registry.subscriberCount(teamId.toHexString())).toBe(1);
    expect(registry.match(teamId.toHexString(), ['stats.points']).size).toBe(1);
  });
});

describe('pathsOverlap', () => {
  it('matches equal paths, ancestors and descendants', () => {
    expect(pathsOverlap('stats', 'stats')).toBe(true);
    expect(pathsOverlap('stats', 'stats.points')).toBe(true);
    expect(pathsOverlap('stats.points', 'stats')).toBe(true);
    expect(pathsOverlap('*', 'anything.at.all')).toBe(true);
  });

  it('does not match siblings or prefix lookalikes', () => {
    expect(pathsOverlap('stats.points', 'stats.position')).toBe(false);
    expect(pathsOverlap('stats', 'statsExtra')).toBe(false);
  });
});

describe('normalizePaths', () => {
  it('collapses to the wildcard when one is present', () => {
    expect(normalizePaths(['stats.points', '*'])).toEqual(['*']);
  });

  it('removes duplicates and sorts', () => {
    expect(normalizePaths(['coach', 'captain', 'coach'])).toEqual(['captain', 'coach']);
  });
});

describe('projectChanges', () => {
  const changes = [
    { path: 'stats.points', before: 2, after: 4 },
    { path: 'stats.position', before: 3, after: 1 },
    { path: 'captain', before: 'A', after: 'B' },
  ];

  it('narrows the payload to the fields the user subscribed to', () => {
    expect(projectChanges(changes, ['stats.points'])).toEqual([changes[0]]);
  });

  it('includes descendants of a subscribed ancestor', () => {
    expect(projectChanges(changes, ['stats'])).toEqual([changes[0], changes[1]]);
  });

  it('passes everything through for a whole-document subscriber', () => {
    expect(projectChanges(changes, ['*'])).toEqual(changes);
  });
});

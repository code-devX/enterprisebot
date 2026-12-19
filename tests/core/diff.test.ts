import { describe, expect, it } from 'vitest';
import type { UpdateDescription } from 'mongodb';
import {
  changesFromUpdateDescription,
  coveringPaths,
  describePath,
  diffDocuments,
  flattenLeafPaths,
} from '../../src/domain/diff.js';

describe('flattenLeafPaths', () => {
  it('indexes into arrays so nested members get their own path', () => {
    const flattened = flattenLeafPaths({
      squad: [{ name: 'Rohit Sharma', role: 'Batter' }],
    });

    expect(flattened.get('squad.0.name')).toBe('Rohit Sharma');
    expect(flattened.get('squad.0.role')).toBe('Batter');
  });

  it('treats dates as leaves rather than objects', () => {
    const updatedAt = new Date('2026-04-01T00:00:00.000Z');
    expect(flattenLeafPaths({ updatedAt }).get('updatedAt')).toBe(updatedAt);
  });

  it('keeps empty containers addressable', () => {
    const flattened = flattenLeafPaths({ squad: [], stats: {} });

    expect(flattened.get('squad')).toEqual([]);
    expect(flattened.get('stats')).toEqual({});
  });
});

describe('diffDocuments', () => {
  it('reports only the fields that moved', () => {
    const before = { captain: 'Rajat Patidar', stats: { points: 2, position: 3 } };
    const after = { captain: 'Virat Kohli', stats: { points: 2, position: 1 } };

    expect(diffDocuments(before, after)).toEqual([
      { path: 'captain', before: 'Rajat Patidar', after: 'Virat Kohli' },
      { path: 'stats.position', before: 3, after: 1 },
    ]);
  });

  it('marks an added field with no before value', () => {
    expect(diffDocuments({ a: 1 }, { a: 1, b: 2 })).toEqual([{ path: 'b', before: undefined, after: 2 }]);
  });

  it('marks a removed field with no after value', () => {
    expect(diffDocuments({ a: 1, b: 2 }, { a: 1 })).toEqual([{ path: 'b', before: 2, after: undefined }]);
  });

  it('ignores the bookkeeping fields that change on every write', () => {
    const before = { _id: 'x', updatedAt: new Date(1), coach: 'A' };
    const after = { _id: 'x', updatedAt: new Date(2), coach: 'A' };

    expect(diffDocuments(before, after)).toEqual([]);
  });

  it('treats an insert as every field being new', () => {
    const changes = diffDocuments(undefined, { code: 'CSK', stats: { points: 0 } });

    expect(changes.map((change) => change.path)).toEqual(['code', 'stats.points']);
    expect(changes.every((change) => change.before === undefined)).toBe(true);
  });
});

describe('changesFromUpdateDescription', () => {
  it('pairs each updated field with its previous value', () => {
    const description = { updatedFields: { 'stats.points': 4 }, removedFields: [] } as UpdateDescription;
    const before = { stats: { points: 2, position: 3 } };

    expect(changesFromUpdateDescription(description, before)).toEqual([
      { path: 'stats.points', before: 2, after: 4 },
    ]);
  });

  it('expands an object written at one path into its leaves', () => {
    const description = {
      updatedFields: { 'squad.4': { name: 'Nathan Ellis', role: 'Bowler', country: 'Australia' } },
      removedFields: [],
    } as UpdateDescription;

    expect(changesFromUpdateDescription(description, {}).map((change) => change.path)).toEqual([
      'squad.4.country',
      'squad.4.name',
      'squad.4.role',
    ]);
  });

  it('records removed fields', () => {
    const description = { updatedFields: {}, removedFields: ['coach'] } as unknown as UpdateDescription;

    expect(changesFromUpdateDescription(description, { coach: 'Stephen Fleming' })).toEqual([
      { path: 'coach', before: 'Stephen Fleming', after: undefined },
    ]);
  });

  it('records a truncated array with its new size', () => {
    const description = {
      updatedFields: {},
      removedFields: [],
      truncatedArrays: [{ field: 'squad', newSize: 3 }],
    } as unknown as UpdateDescription;

    expect(changesFromUpdateDescription(description, {})).toEqual([
      { path: 'squad', before: undefined, after: { newSize: 3 } },
    ]);
  });
});

describe('coveringPaths', () => {
  it('drops descendants already covered by an ancestor', () => {
    const changes = [
      { path: 'stats', before: 1, after: 2 },
      { path: 'stats.points', before: 1, after: 2 },
      { path: 'captain', before: 'A', after: 'B' },
    ];

    expect(coveringPaths(changes)).toEqual(['captain', 'stats']);
  });

  it('keeps siblings that share a prefix string but not a path', () => {
    const changes = [
      { path: 'stats', before: 1, after: 2 },
      { path: 'statsExtra', before: 1, after: 2 },
    ];

    expect(coveringPaths(changes)).toEqual(['stats', 'statsExtra']);
  });
});

describe('describePath', () => {
  it('renders array indices as human positions', () => {
    expect(describePath('squad.3.role')).toBe('squad › #4 › role');
  });
});

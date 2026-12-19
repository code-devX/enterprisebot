import { ObjectId, type Filter } from 'mongodb';
import type { Repositories } from '../db/client.js';
import type { TeamDocument } from '../domain/types.js';
import { badRequest, notFound } from '../util/errors.js';

/** Paths an administrator may write. Anything else is rejected before it reaches Mongo. */
const MUTABLE_ROOTS = new Set([
  'name',
  'shortName',
  'city',
  'homeGround',
  'captain',
  'coach',
  'titles',
  'accentColor',
  'squad',
  'stats',
]);

export class TeamService {
  constructor(private readonly repos: Repositories) {}

  async list(): Promise<TeamDocument[]> {
    return this.repos.teams.find({}).sort({ 'stats.position': 1, code: 1 }).toArray();
  }

  async get(idOrCode: string): Promise<TeamDocument> {
    const team = await this.repos.teams.findOne(this.identify(idOrCode));
    if (!team) throw notFound(`No team matches "${idOrCode}"`);
    return team;
  }

  /**
   * Applies a patch with `$set` on flattened dotted paths, so the change stream
   * reports exactly the fields that moved. Replacing the whole document instead
   * would make every field look changed and wake every subscriber.
   */
  async patch(idOrCode: string, patch: Record<string, unknown>): Promise<TeamDocument> {
    const updates = flattenPatch(patch);
    if (updates.size === 0) throw badRequest('Patch contains no updatable fields');

    for (const path of updates.keys()) {
      const root = path.split('.')[0] ?? path;
      if (!MUTABLE_ROOTS.has(root)) {
        throw badRequest(`Field "${path}" is not writable`, { writable: [...MUTABLE_ROOTS] });
      }
    }

    const result = await this.repos.teams.findOneAndUpdate(
      this.identify(idOrCode),
      { $set: { ...Object.fromEntries(updates), updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!result) throw notFound(`No team matches "${idOrCode}"`);
    return result;
  }

  async create(team: Omit<TeamDocument, '_id' | 'updatedAt'>): Promise<TeamDocument> {
    const document: TeamDocument = { ...team, _id: new ObjectId(), updatedAt: new Date() };
    await this.repos.teams.insertOne(document);
    return document;
  }

  async remove(idOrCode: string): Promise<void> {
    const result = await this.repos.teams.deleteOne(this.identify(idOrCode));
    if (result.deletedCount === 0) throw notFound(`No team matches "${idOrCode}"`);
  }

  /** Field paths a client may subscribe to, derived from a real document. */
  async subscribablePaths(): Promise<string[]> {
    const sample = await this.repos.teams.findOne({});
    if (!sample) return [];
    const paths = new Set<string>();
    for (const root of MUTABLE_ROOTS) {
      const value = (sample as Record<string, unknown>)[root];
      paths.add(root);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        for (const key of Object.keys(value)) paths.add(`${root}.${key}`);
      }
    }
    return [...paths].sort();
  }

  private identify(idOrCode: string): Filter<TeamDocument> {
    return ObjectId.isValid(idOrCode)
      ? { _id: new ObjectId(idOrCode) }
      : { code: idOrCode.trim().toUpperCase() };
  }
}

/** Turns `{ stats: { points: 14 } }` into `stats.points -> 14`, leaving arrays whole. */
export function flattenPatch(patch: Record<string, unknown>, prefix = '', sink = new Map<string, unknown>()) {
  for (const [key, value] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      flattenPatch(value as Record<string, unknown>, path, sink);
    } else {
      sink.set(path, value);
    }
  }
  return sink;
}

import { ObjectId } from 'mongodb';
import type { Repositories } from '../db/client.js';
import type { SubscriptionDocument } from '../domain/types.js';
import { SubscriptionRegistry, normalizePaths } from '../realtime/subscription-registry.js';
import { TeamService } from './team-service.js';
import { badRequest, notFound } from '../util/errors.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('subscriptions');

export interface SubscriptionView {
  id: string;
  teamId: string;
  teamCode: string;
  teamName: string;
  paths: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Owns both halves of a subscription: the durable row in Mongo and the matching
 * entry in the in-memory routing table. The table is a cache of the collection,
 * so every write goes to Mongo first and the table is updated only once the row
 * is committed. Updating it here is a local fast path - `RegistrySync` applies
 * the same change from the collection's change stream, which is what keeps other
 * processes correct.
 */
export class SubscriptionService {
  constructor(
    private readonly repos: Repositories,
    private readonly registry: SubscriptionRegistry,
    private readonly teams: TeamService,
  ) {}

  async listForUser(userId: string): Promise<SubscriptionView[]> {
    const rows = await this.repos.subscriptions.find({ userId: new ObjectId(userId) }).toArray();
    const teams = await this.teams.list();
    const names = new Map(teams.map((team) => [team._id.toHexString(), team.name]));
    return rows
      .map((row) => toView(row, names.get(row.teamId.toHexString()) ?? row.teamCode))
      .sort((a, b) => a.teamCode.localeCompare(b.teamCode));
  }

  /** Creates or replaces the user's subscription for one team. */
  async subscribe(userId: string, teamIdOrCode: string, paths: readonly string[]): Promise<SubscriptionView> {
    const team = await this.teams.get(teamIdOrCode);
    const normalized = normalizePaths(paths.length > 0 ? paths : ['*']);

    const allowed = new Set(await this.teams.subscribablePaths());
    for (const path of normalized) {
      if (path === '*') continue;
      const root = path.split('.')[0] ?? path;
      if (!allowed.has(path) && !allowed.has(root)) {
        throw badRequest(`"${path}" is not a subscribable field`, { subscribable: [...allowed] });
      }
    }

    const now = new Date();
    const result = await this.repos.subscriptions.findOneAndUpdate(
      { userId: new ObjectId(userId), teamId: team._id },
      {
        $set: { paths: normalized, teamCode: team.code, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!result) throw notFound('Subscription could not be stored');

    this.registry.set(userId, team._id.toHexString(), normalized);
    log.info('subscription stored', { userId, team: team.code, paths: normalized });
    return toView(result, team.name);
  }

  async unsubscribe(userId: string, teamIdOrCode: string): Promise<void> {
    const team = await this.teams.get(teamIdOrCode);
    const result = await this.repos.subscriptions.deleteOne({
      userId: new ObjectId(userId),
      teamId: team._id,
    });
    if (result.deletedCount === 0) throw notFound('No subscription for that team');
    this.registry.remove(userId, team._id.toHexString());
    log.info('subscription removed', { userId, team: team.code });
  }

  /** Per-team follower counts, served straight from the routing table. */
  async audience(): Promise<Record<string, number>> {
    const teams = await this.teams.list();
    return Object.fromEntries(
      teams.map((team) => [team.code, this.registry.subscriberCount(team._id.toHexString())]),
    );
  }
}

function toView(row: SubscriptionDocument, teamName: string): SubscriptionView {
  return {
    id: row._id.toHexString(),
    teamId: row.teamId.toHexString(),
    teamCode: row.teamCode,
    teamName,
    paths: row.paths,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

import { COLLECTIONS, type Repositories } from './client.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('indexes');

/**
 * Creates the collections and indexes the service depends on, and turns on
 * pre-images for `teams` so a change event can report the previous value of a
 * field. Pre-images are a cluster-level feature; when the deployment refuses the
 * command the watcher falls back to its own snapshot cache, so this is a
 * best-effort step rather than a hard requirement.
 */
export async function ensureSchema(repos: Repositories): Promise<{ preImages: boolean }> {
  const existing = new Set((await repos.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const name of Object.values(COLLECTIONS)) {
    if (!existing.has(name)) await repos.db.createCollection(name);
  }

  await Promise.all([
    repos.users.createIndex({ email: 1 }, { unique: true, name: 'uniq_email' }),
    repos.teams.createIndex({ code: 1 }, { unique: true, name: 'uniq_code' }),
    repos.subscriptions.createIndex({ userId: 1, teamId: 1 }, { unique: true, name: 'uniq_user_team' }),
    repos.subscriptions.createIndex({ teamId: 1 }, { name: 'by_team' }),
    // Replay cursor: every "what did I miss" query is userId plus an hlc range.
    repos.notifications.createIndex({ userId: 1, hlc: -1 }, { name: 'by_user_hlc' }),
    // Partial index keeps the unread badge query proportional to unread rows only.
    repos.notifications.createIndex(
      { userId: 1, createdAt: -1 },
      { name: 'unread_by_user', partialFilterExpression: { readAt: null } },
    ),
    // Exactly-once guard behind the bloom pre-filter.
    repos.notifications.createIndex({ userId: 1, eventId: 1 }, { unique: true, name: 'uniq_user_event' }),
  ]);

  const preImages = await enablePreImages(repos);
  log.info('schema ready', { preImages });
  return { preImages };
}

async function enablePreImages(repos: Repositories): Promise<boolean> {
  try {
    await repos.db.command({ collMod: COLLECTIONS.teams, changeStreamPreAndPostImages: { enabled: true } });
    return true;
  } catch (error) {
    log.warn('pre-images unavailable, using snapshot cache for before-values', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

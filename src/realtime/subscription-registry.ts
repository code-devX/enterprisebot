import { FieldPathTrie, WILDCARD, normalizePath } from '../core/field-path-trie.js';
import type { SubscriptionDocument } from '../domain/types.js';

/**
 * In-memory routing table: for a change to a team document, which users must be
 * notified and which of their subscribed paths the change overlapped.
 *
 * One trie per team keeps the match cost proportional to the depth of the
 * changed path rather than to the number of subscribers on that team, so a team
 * with a hundred thousand followers matches as fast as one with ten. The table
 * is derived state - `subscriptions` in Mongo stays the source of truth and the
 * table is rebuilt from it at boot.
 */
export class SubscriptionRegistry {
  private readonly byTeam = new Map<string, FieldPathTrie<string>>();
  private readonly teamsByUser = new Map<string, Set<string>>();

  get teamCount(): number {
    return this.byTeam.size;
  }

  get userCount(): number {
    return this.teamsByUser.size;
  }

  get entryCount(): number {
    let total = 0;
    for (const trie of this.byTeam.values()) total += trie.size;
    return total;
  }

  load(subscriptions: readonly SubscriptionDocument[]): void {
    this.byTeam.clear();
    this.teamsByUser.clear();
    for (const subscription of subscriptions) {
      this.set(subscription.userId.toHexString(), subscription.teamId.toHexString(), subscription.paths);
    }
  }

  /** Replaces the user's paths for one team. An empty path list removes them. */
  set(userId: string, teamId: string, paths: readonly string[]): void {
    this.remove(userId, teamId);
    const normalized = normalizePaths(paths);
    if (normalized.length === 0) return;

    let trie = this.byTeam.get(teamId);
    if (!trie) {
      trie = new FieldPathTrie<string>();
      this.byTeam.set(teamId, trie);
    }
    for (const path of normalized) trie.insert(path, userId);

    const teams = this.teamsByUser.get(userId);
    if (teams) teams.add(teamId);
    else this.teamsByUser.set(userId, new Set([teamId]));
  }

  remove(userId: string, teamId: string): boolean {
    const trie = this.byTeam.get(teamId);
    if (!trie) return false;
    const removed = trie.removeMember(userId) > 0;
    if (trie.size === 0) this.byTeam.delete(teamId);

    const teams = this.teamsByUser.get(userId);
    teams?.delete(teamId);
    if (teams?.size === 0) this.teamsByUser.delete(userId);
    return removed;
  }

  removeUser(userId: string): void {
    for (const teamId of [...(this.teamsByUser.get(userId) ?? [])]) this.remove(userId, teamId);
  }

  pathsFor(userId: string, teamId: string): string[] {
    return this.byTeam.get(teamId)?.pathsOf(userId) ?? [];
  }

  teamsFor(userId: string): string[] {
    return [...(this.teamsByUser.get(userId) ?? [])];
  }

  subscriberCount(teamId: string): number {
    return this.byTeam.get(teamId)?.memberCount ?? 0;
  }

  /** Matched users mapped to the subscribed paths that the change overlapped. */
  match(teamId: string, changedPaths: readonly string[]): Map<string, string[]> {
    const trie = this.byTeam.get(teamId);
    const result = new Map<string, string[]>();
    if (!trie) return result;

    const paths = changedPaths.length > 0 ? changedPaths : [WILDCARD];
    for (const userId of trie.match(paths)) {
      const overlapped = trie
        .pathsOf(userId)
        .filter((subscribed) => paths.some((changed) => pathsOverlap(subscribed, changed)));
      if (overlapped.length > 0) result.set(userId, overlapped.sort());
    }
    return result;
  }
}

/** True when two paths are equal or one is an ancestor of the other. */
export function pathsOverlap(a: string, b: string): boolean {
  if (a === WILDCARD || b === WILDCARD) return true;
  if (a === b) return true;
  return a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

export function normalizePaths(paths: readonly string[]): string[] {
  const normalized = new Set(paths.map(normalizePath).filter((path) => path.length > 0));
  if (normalized.has(WILDCARD)) return [WILDCARD];
  return [...normalized].sort();
}

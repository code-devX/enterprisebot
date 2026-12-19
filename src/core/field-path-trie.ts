/**
 * Prefix tree over dotted document paths, used to resolve "which subscribers care
 * about this change" without scanning the subscriber set.
 *
 * A change to `stats.points` must reach three kinds of subscriber:
 *   - exact      subscribed to `stats.points`
 *   - ancestor   subscribed to `stats` or to the whole document (`*`)
 *   - descendant subscribed to `stats.points.bonus`, because replacing an ancestor
 *                also replaces everything beneath it
 *
 * Walking the changed path collects the first two in O(d) node hops (d = path
 * depth, bounded by the schema, not by subscriber count). The third is the
 * subtree below the terminal node, visited only when it is non-empty thanks to
 * the `subtreeSize` counter maintained on insert and delete.
 *
 *   insert / remove   O(d)
 *   match             O(d + m)   m = subscribers actually matched
 *   space             O(unique path segments)
 *
 * The alternative — storing `Map<subscriberId, string[]>` and testing every
 * subscriber against every changed path — is O(S * P * d) per change event and
 * degrades linearly with popularity, which is exactly the wrong shape for a
 * fan-out service.
 */

export const WILDCARD = '*';

const SEPARATOR = '.';

class TrieNode<T> {
  readonly children = new Map<string, TrieNode<T>>();
  readonly members = new Set<T>();
  /** Members held by this node plus every node beneath it. Enables O(1) pruning. */
  subtreeSize = 0;

  constructor(readonly parent: TrieNode<T> | null = null, readonly segment = '') {}
}

export class FieldPathTrie<T> {
  private readonly root = new TrieNode<T>();
  private readonly memberPaths = new Map<T, Set<string>>();

  get size(): number {
    return this.root.subtreeSize;
  }

  get memberCount(): number {
    return this.memberPaths.size;
  }

  /** Registers `member` against `path`. `*` registers against the whole document. */
  insert(path: string, member: T): void {
    const normalized = normalizePath(path);
    const owned = this.memberPaths.get(member);
    if (owned?.has(normalized)) return;

    let node = this.root;
    if (normalized !== WILDCARD) {
      for (const segment of normalized.split(SEPARATOR)) {
        let next = node.children.get(segment);
        if (!next) {
          next = new TrieNode<T>(node, segment);
          node.children.set(segment, next);
        }
        node = next;
      }
    }

    node.members.add(member);
    for (let cursor: TrieNode<T> | null = node; cursor; cursor = cursor.parent) {
      cursor.subtreeSize += 1;
    }

    if (owned) owned.add(normalized);
    else this.memberPaths.set(member, new Set([normalized]));
  }

  remove(path: string, member: T): boolean {
    const normalized = normalizePath(path);
    const node = this.locate(normalized);
    if (!node || !node.members.delete(member)) return false;

    for (let cursor: TrieNode<T> | null = node; cursor; cursor = cursor.parent) {
      cursor.subtreeSize -= 1;
    }
    this.prune(node);

    const owned = this.memberPaths.get(member);
    owned?.delete(normalized);
    if (owned?.size === 0) this.memberPaths.delete(member);
    return true;
  }

  /** Drops every path held by `member`. Returns the number of entries removed. */
  removeMember(member: T): number {
    const owned = this.memberPaths.get(member);
    if (!owned) return 0;
    let removed = 0;
    for (const path of [...owned]) {
      if (this.remove(path, member)) removed += 1;
    }
    return removed;
  }

  pathsOf(member: T): string[] {
    const owned = this.memberPaths.get(member);
    return owned ? [...owned] : [];
  }

  /**
   * Members whose subscription overlaps any of `changedPaths`: ancestors of the
   * change, exact matches, and the subtree underneath it.
   */
  match(changedPaths: readonly string[]): Set<T> {
    const matched = new Set<T>();
    for (const raw of changedPaths) {
      const normalized = normalizePath(raw);
      for (const member of this.root.members) matched.add(member);
      if (normalized === WILDCARD) {
        this.collectSubtree(this.root, matched);
        continue;
      }

      let node: TrieNode<T> | undefined = this.root;
      for (const segment of normalized.split(SEPARATOR)) {
        node = node.children.get(segment);
        if (!node) break;
        for (const member of node.members) matched.add(member);
      }
      if (node && node !== this.root) this.collectSubtree(node, matched);
    }
    return matched;
  }

  private collectSubtree(node: TrieNode<T>, sink: Set<T>): void {
    if (node.subtreeSize === node.members.size) return;
    const stack: TrieNode<T>[] = [...node.children.values()];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current.subtreeSize === 0) continue;
      for (const member of current.members) sink.add(member);
      for (const child of current.children.values()) stack.push(child);
    }
  }

  private locate(normalized: string): TrieNode<T> | undefined {
    if (normalized === WILDCARD) return this.root;
    let node: TrieNode<T> | undefined = this.root;
    for (const segment of normalized.split(SEPARATOR)) {
      node = node?.children.get(segment);
      if (!node) return undefined;
    }
    return node;
  }

  /** Releases nodes that no longer hold members, bottom up. */
  private prune(from: TrieNode<T>): void {
    let node: TrieNode<T> | null = from;
    while (node?.parent && node.subtreeSize === 0) {
      node.parent.children.delete(node.segment);
      node = node.parent;
    }
  }
}

export function normalizePath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === '' || trimmed === WILDCARD) return WILDCARD;
  return trimmed
    .split(SEPARATOR)
    .filter((segment) => segment.length > 0)
    .join(SEPARATOR);
}

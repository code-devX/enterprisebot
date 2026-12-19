import type { UpdateDescription } from 'mongodb';
import type { FieldChange } from './types.js';

const INTERNAL_FIELDS = new Set(['_id', 'updatedAt']);

/**
 * Flattens a document into `dotted.path -> leaf value`. Arrays are indexed, so a
 * change to one squad member yields `squad.3.role` rather than invalidating the
 * whole array, which is what makes field-level subscriptions meaningful on
 * nested data.
 */
export function flattenLeafPaths(
  value: unknown,
  prefix = '',
  sink = new Map<string, unknown>(),
): Map<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0 && prefix) sink.set(prefix, []);
    value.forEach((entry, index) => flattenLeafPaths(entry, join(prefix, String(index)), sink));
    return sink;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0 && prefix) sink.set(prefix, {});
    for (const key of keys) flattenLeafPaths(value[key], join(prefix, key), sink);
    return sink;
  }
  if (prefix) sink.set(prefix, value);
  return sink;
}

/** Field-level difference between two document snapshots. */
export function diffDocuments(before: unknown, after: unknown): FieldChange[] {
  const beforeLeaves = flattenLeafPaths(before);
  const afterLeaves = flattenLeafPaths(after);
  const changes: FieldChange[] = [];

  for (const [path, afterValue] of afterLeaves) {
    if (isInternal(path)) continue;
    const beforeValue = beforeLeaves.get(path);
    if (!beforeLeaves.has(path) || !sameValue(beforeValue, afterValue)) {
      changes.push({ path, before: beforeLeaves.has(path) ? beforeValue : undefined, after: afterValue });
    }
  }
  for (const [path, beforeValue] of beforeLeaves) {
    if (isInternal(path) || afterLeaves.has(path)) continue;
    changes.push({ path, before: beforeValue, after: undefined });
  }

  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Turns a change stream `updateDescription` into field changes. Mongo reports
 * the paths it actually touched, so the after-value comes from the update itself
 * and only the before-value needs a snapshot.
 */
export function changesFromUpdateDescription(
  description: UpdateDescription,
  beforeSnapshot: unknown,
): FieldChange[] {
  const beforeLeaves = flattenLeafPaths(beforeSnapshot);
  const changes = new Map<string, FieldChange>();

  for (const [path, value] of Object.entries(description.updatedFields ?? {})) {
    for (const [leafPath, leafValue] of flattenLeafPaths(value, path)) {
      if (isInternal(leafPath)) continue;
      changes.set(leafPath, { path: leafPath, before: beforeLeaves.get(leafPath), after: leafValue });
    }
  }

  for (const path of description.removedFields ?? []) {
    const key = String(path);
    if (isInternal(key)) continue;
    changes.set(key, { path: key, before: beforeLeaves.get(key), after: undefined });
  }

  for (const truncated of description.truncatedArrays ?? []) {
    const key = truncated.field;
    if (isInternal(key)) continue;
    changes.set(key, { path: key, before: beforeLeaves.get(key), after: { newSize: truncated.newSize } });
  }

  return [...changes.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Shortest set of paths that covers `changes`, with redundant descendants removed. */
export function coveringPaths(changes: readonly FieldChange[]): string[] {
  const paths = [...new Set(changes.map((change) => change.path))].sort();
  const covered: string[] = [];
  for (const path of paths) {
    const last = covered[covered.length - 1];
    if (last && path.startsWith(`${last}.`)) continue;
    covered.push(path);
  }
  return covered;
}

/** Human-readable label for a dotted path, used by the client feed. */
export function describePath(path: string): string {
  return path
    .split('.')
    .map((segment) => (/^\d+$/.test(segment) ? `#${Number(segment) + 1}` : segment))
    .join(' › ');
}

function join(prefix: string, segment: string): string {
  return prefix ? `${prefix}.${segment}` : segment;
}

function isInternal(path: string): boolean {
  const root = path.split('.')[0] ?? path;
  return INTERNAL_FIELDS.has(root);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value) || value instanceof Date) return false;
  // BSON values (ObjectId, Decimal128, Binary) are leaves, not containers.
  return !('_bsontype' in (value as Record<string, unknown>));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as { toString(): string };
    const right = b as { toString(): string };
    return left.toString() === right.toString();
  }
  return false;
}

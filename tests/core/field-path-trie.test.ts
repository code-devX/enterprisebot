import { describe, expect, it } from 'vitest';
import { FieldPathTrie, normalizePath } from '../../src/core/field-path-trie.js';

describe('FieldPathTrie', () => {
  it('matches the exact subscribed path', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('captain', 'bob');

    expect([...trie.match(['stats.points'])]).toEqual(['alice']);
    expect([...trie.match(['captain'])]).toEqual(['bob']);
  });

  it('notifies an ancestor subscriber when a descendant field changes', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats', 'alice');

    expect([...trie.match(['stats.points'])]).toEqual(['alice']);
    expect([...trie.match(['stats.netRunRate'])]).toEqual(['alice']);
  });

  it('notifies a descendant subscriber when an ancestor is replaced', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('stats.form.last5', 'bob');

    expect([...trie.match(['stats'])].sort()).toEqual(['alice', 'bob']);
  });

  it('treats the wildcard as a subscription to the whole document', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('*', 'alice');
    trie.insert('coach', 'bob');

    expect([...trie.match(['squad.2.role'])]).toEqual(['alice']);
    expect([...trie.match(['*'])].sort()).toEqual(['alice', 'bob']);
  });

  it('does not notify unrelated siblings', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('stats.position', 'bob');

    expect([...trie.match(['stats.points'])]).toEqual(['alice']);
  });

  it('matches every path in a multi-field change exactly once', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('stats.won', 'alice');
    trie.insert('captain', 'bob');

    const matched = trie.match(['stats.points', 'stats.won', 'captain']);
    expect(matched.size).toBe(2);
    expect([...matched].sort()).toEqual(['alice', 'bob']);
  });

  it('removes a single path without disturbing the member other paths', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('coach', 'alice');

    expect(trie.remove('stats.points', 'alice')).toBe(true);
    expect([...trie.match(['stats.points'])]).toEqual([]);
    expect([...trie.match(['coach'])]).toEqual(['alice']);
    expect(trie.pathsOf('alice')).toEqual(['coach']);
  });

  it('drops every path held by a member and empties the tree', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('stats.points', 'alice');
    trie.insert('stats.position', 'alice');
    trie.insert('*', 'alice');

    expect(trie.removeMember('alice')).toBe(3);
    expect(trie.size).toBe(0);
    expect(trie.memberCount).toBe(0);
    expect([...trie.match(['stats.points'])]).toEqual([]);
  });

  it('keeps subtree counts consistent across inserts and removals', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('a.b.c', 'one');
    trie.insert('a.b', 'two');
    trie.insert('a', 'three');
    expect(trie.size).toBe(3);

    trie.remove('a.b', 'two');
    expect(trie.size).toBe(2);
    expect([...trie.match(['a.b.c'])].sort()).toEqual(['one', 'three']);
  });

  it('ignores a duplicate insert of the same member and path', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('coach', 'alice');
    trie.insert('coach', 'alice');

    expect(trie.size).toBe(1);
    expect(trie.pathsOf('alice')).toEqual(['coach']);
  });

  it('reports false when removing a path that was never registered', () => {
    const trie = new FieldPathTrie<string>();
    trie.insert('coach', 'alice');

    expect(trie.remove('captain', 'alice')).toBe(false);
    expect(trie.remove('coach', 'bob')).toBe(false);
  });

  it('scales match cost with path depth rather than subscriber count', () => {
    const trie = new FieldPathTrie<string>();
    for (let i = 0; i < 20_000; i += 1) trie.insert('stats.points', `user-${i}`);
    for (let i = 0; i < 20_000; i += 1) trie.insert('stats.position', `other-${i}`);

    const started = performance.now();
    const matched = trie.match(['stats.points']);
    const elapsed = performance.now() - started;

    expect(matched.size).toBe(20_000);
    expect(elapsed).toBeLessThan(250);
  });
});

describe('normalizePath', () => {
  it('collapses blank and malformed input to the wildcard', () => {
    expect(normalizePath('')).toBe('*');
    expect(normalizePath('   ')).toBe('*');
    expect(normalizePath('*')).toBe('*');
  });

  it('strips empty segments and surrounding whitespace', () => {
    expect(normalizePath(' stats..points ')).toBe('stats.points');
    expect(normalizePath('.stats.points.')).toBe('stats.points');
  });
});

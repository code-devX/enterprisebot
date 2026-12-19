import { el, formatValue } from './dom.js';

/** Roots the server accepts a subscription on, in the order they are shown. */
const SUBSCRIBABLE_ROOTS = [
  'stats',
  'captain',
  'coach',
  'squad',
  'titles',
  'homeGround',
  'city',
  'name',
  'shortName',
  'accentColor',
];

const expanded = new Set(['stats']);

/**
 * Turns a team document into the same shape the server's path trie indexes, so
 * what is on screen and what the matcher walks are the same structure.
 */
export function buildFieldTree(team) {
  return SUBSCRIBABLE_ROOTS.filter((root) => root in team).map((root) => toNode(root, root, team[root]));
}

function toNode(label, path, value) {
  if (Array.isArray(value)) {
    return {
      label,
      path,
      summary: `${value.length} item${value.length === 1 ? '' : 's'}`,
      children: value.map((entry, index) => toNode(String(index), `${path}.${index}`, entry)),
    };
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    return {
      label,
      path,
      summary: `${entries.length} field${entries.length === 1 ? '' : 's'}`,
      children: entries.map(([key, inner]) => toNode(key, `${path}.${key}`, inner)),
    };
  }
  return { label, path, summary: formatValue(value), children: [] };
}

/**
 * How a node stands against the current subscription.
 *
 *   selected  the exact path is subscribed
 *   covered   an ancestor is subscribed, so changes here already arrive
 *   partial   something beneath it is subscribed
 */
export function nodeState(path, paths) {
  if (paths.includes('*')) return 'covered';
  if (paths.includes(path)) return 'selected';
  if (paths.some((subscribed) => path.startsWith(`${subscribed}.`))) return 'covered';
  if (paths.some((subscribed) => subscribed.startsWith(`${path}.`))) return 'partial';
  return 'none';
}

/** Subscription paths after toggling `path`, with redundant descendants removed. */
export function togglePath(paths, path) {
  const state = nodeState(path, paths);
  if (state === 'selected') return paths.filter((entry) => entry !== path);
  if (state === 'covered' && !paths.includes('*')) {
    return paths.filter((entry) => !path.startsWith(`${entry}.`)).concat(path);
  }
  return paths
    .filter((entry) => entry !== '*' && !entry.startsWith(`${path}.`))
    .concat(path);
}

export function renderFieldTree(team, paths, onToggle) {
  const whole = paths.includes('*') || paths.length === 0;
  const scope = whole ? 'every field' : `${paths.length} field${paths.length === 1 ? '' : 's'}`;

  return el('div', { class: 'tree' }, [
    el('div', { class: 'tree__scope' }, [
      el('strong', { text: `Watching ${scope}.` }),
      el('span', {
        text: whole ? 'Tick a field to narrow it.' : 'Ticking a parent covers everything beneath it.',
      }),
    ]),
    renderLevel(buildFieldTree(team), paths, onToggle),
  ]);
}

function renderLevel(nodes, paths, onToggle) {
  return el(
    'ul',
    {},
    nodes.map((node) => {
      const state = nodeState(node.path, paths);
      const isOpen = expanded.has(node.path);
      const hasChildren = node.children.length > 0;

      const row = el('div', { class: `node${state === 'selected' ? ' is-selected' : ''}${state === 'covered' ? ' is-covered' : ''}` }, [
        el('button', {
          type: 'button',
          class: `node__caret${hasChildren ? '' : ' node__caret--leaf'}`,
          'aria-expanded': hasChildren ? String(isOpen) : null,
          'aria-label': hasChildren ? `Expand ${node.path}` : null,
          onClick: (event) => {
            event.stopPropagation();
            if (!hasChildren) return;
            if (isOpen) expanded.delete(node.path);
            else expanded.add(node.path);
            onToggle(null);
          },
        }),
        el('button', {
          type: 'button',
          role: 'checkbox',
          class: 'node__check',
          'aria-checked': state === 'selected' || state === 'covered' ? 'true' : state === 'partial' ? 'mixed' : 'false',
          'aria-label': `Subscribe to ${node.path}`,
          onClick: () => onToggle(node.path),
        }),
        el('button', {
          type: 'button',
          class: 'node__label',
          text: node.label,
          onClick: () => onToggle(node.path),
        }),
        el('span', { class: 'node__value', text: node.summary, title: node.summary }),
      ]);

      return el('li', {}, [row, hasChildren && isOpen ? renderLevel(node.children, paths, onToggle) : null]);
    }),
  );
}

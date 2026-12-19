import { $, el, formatClockTime, formatCount, formatMs, formatRelative, formatValue } from './dom.js';
import { state, visibleEvents } from './store.js';
import { renderFieldTree } from './field-tree.js';

export function renderConnection() {
  const node = $('#conn');
  const labels = { live: 'Live', connecting: 'Connecting', offline: 'Reconnecting' };
  node.dataset.state = state.connection;
  $('.conn__label', node).textContent = labels[state.connection] ?? state.connection;

  const latency = $('#conn-latency');
  const show = state.connection === 'live' && state.lastLatencyMs !== null;
  latency.hidden = !show;
  if (show) latency.textContent = formatMs(state.lastLatencyMs);
}

export function renderIdentity() {
  if (!state.user) return;
  $('#identity-name').textContent = state.user.displayName;
  $('#identity-role').textContent = state.user.role === 'admin' ? 'Administrator' : 'Subscriber';
  const avatar = $('#identity-avatar');
  avatar.dataset.initials = state.user.displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  avatar.classList.toggle('avatar--admin', state.user.role === 'admin');
}

export function renderUnread() {
  const unreadFilter = $('.segmented__item[data-filter="unread"]');
  unreadFilter.textContent = state.unread > 0 ? `Unread ${state.unread}` : 'Unread';
  $('#mark-all').hidden = state.unread === 0;
}

export function renderTeams({ onFollow, onOpen, onTogglePath }) {
  const list = $('#teams');
  const sorted = [...state.teams].sort((a, b) => {
    const followed = Number(state.subscriptions.has(b.code)) - Number(state.subscriptions.has(a.code));
    return followed || a.stats.position - b.stats.position;
  });

  list.replaceChildren(
    ...sorted.map((team) => {
      const paths = state.subscriptions.get(team.code);
      const following = Array.isArray(paths);
      const isOpen = state.openTeam === team.code;

      const row = el('div', { class: 'team__row' }, [
        el('span', { class: 'team__accent' }),
        el('span', { class: 'team__code', text: team.code }),
        el('span', { class: 'team__name', text: team.name, title: team.name }),
        el('button', {
          type: 'button',
          class: 'team__toggle',
          text: following ? 'Following' : 'Follow',
          onClick: () => onFollow(team.code, following),
        }),
      ]);

      const children = [row];
      if (following) {
        children.push(
          el('div', { class: 'team__sub' }, [
            el('button', {
              type: 'button',
              class: 'team__expand',
              text: isOpen ? 'Hide fields' : 'Choose fields',
              onClick: () => onOpen(team.code),
            }),
            el('span', { class: 'team__scope', text: scopeLabel(paths), title: paths.join(', ') }),
          ]),
        );
        if (isOpen) {
          children.push(renderFieldTree(team, paths, (path) => onTogglePath(team.code, path)));
        }
      }

      return el(
        'li',
        {
          class: `team${following ? ' is-following' : ''}${isOpen ? ' is-open' : ''}`,
          style: { '--accent-color': team.accentColor },
        },
        children,
      );
    }),
  );

  $('#subs-counter').textContent = String(state.subscriptions.size);
}

export function renderFeed() {
  const events = visibleEvents();
  const feed = $('#feed');
  const empty = $('#feed-empty');

  empty.hidden = events.length > 0;
  $('#feed-hint').textContent = events.length
    ? `${events.length} event${events.length === 1 ? '' : 's'} on record${state.filter === 'unread' ? ', unread only' : ''}.`
    : state.filter === 'unread'
      ? 'Nothing unread.'
      : 'Waiting for the first change.';

  feed.replaceChildren(...events.map(renderEvent));
}

function renderEvent(event) {
  const team = state.teamsByCode.get(event.teamCode);

  const changes = event.changes.length
    ? event.changes.map((change) =>
        el('div', { class: 'change' }, [
          el('span', { class: 'change__path', text: change.path, title: change.path }),
          el('span', { class: 'change__values' }, [
            change.before === undefined
              ? null
              : el('span', { class: 'change__before', text: formatValue(change.before) }),
            change.before === undefined ? null : el('span', { class: 'change__arrow', text: '⟶' }),
            el('span', { class: 'change__after', text: formatValue(change.after) }),
          ]),
        ]),
      )
    : [el('p', { class: 'event__meta', text: `Document ${event.operation}d.` })];

  return el(
    'li',
    {
      class: `event${event.readAt ? ' is-read' : ''}`,
      style: { '--accent-color': team?.accentColor ?? '#5e6b7e' },
    },
    [
      el('span', { class: 'event__accent' }),
      el('div', {}, [
        el('div', { class: 'event__head' }, [
          event.readAt ? null : el('span', { class: 'event__unread', title: 'Unread' }),
          el('span', { class: 'event__time', text: formatClockTime(event.createdAt), title: formatRelative(event.createdAt) }),
          el('span', { class: 'event__team', text: event.teamCode }),
          el('span', { class: 'event__name', text: team?.name ?? event.teamName }),
          el('span', { class: 'event__op', text: event.operation }),
          el('span', {
            class: 'event__latency',
            text: event.clientLatencyMs === undefined
              ? formatRelative(event.createdAt)
              : `${formatMs(event.clientLatencyMs)} end to end`,
          }),
        ]),
        ...changes,
        el('p', { class: 'event__meta' }, [
          el('span', {
            text: `matched ${event.matchedPaths.join(', ')} of ${event.changedPaths.length} changed path${event.changedPaths.length === 1 ? '' : 's'}`,
          }),
          el('span', { class: 'event__hlc', text: event.hlc, title: 'Hybrid logical clock stamp' }),
        ]),
      ]),
    ],
  );
}

const METRIC_TARGETS = {
  '#m-ingest': (m) => formatCount(m.throughput.ingestedTotal),
  '#m-delivered': (m) => formatCount(m.throughput.deliveredTotal),
  '#m-ingest-rate': (m) => m.throughput.ingestPerSecond.toFixed(1),
  '#m-deliver-rate': (m) => m.throughput.deliverPerSecond.toFixed(1),
  '#m-p50': (m) => formatMs(m.latency.p50Ms),
  '#m-p95': (m) => formatMs(m.latency.p95Ms),
  '#m-p99': (m) => formatMs(m.latency.p99Ms),
  '#m-max': (m) => formatMs(m.latency.maxMs),
  '#m-matched': (m) => formatCount(m.fanout.matched),
  '#m-persisted': (m) => formatCount(m.fanout.persisted),
  '#m-dupes': (m) => formatCount(m.fanout.suppressedDuplicates),
  '#m-dropped': (m) => formatCount(m.fanout.droppedToLaggingClients),
  '#m-teams': (m) => formatCount(m.routing.teams),
  '#m-subscribers': (m) => formatCount(m.routing.subscribers),
  '#m-paths': (m) => formatCount(m.routing.pathEntries),
  '#m-applied': (m) => formatCount(m.routing.applied),
  '#m-state': (m) => m.stream.state,
  '#m-processed': (m) => formatCount(m.stream.processed),
  '#m-skipped': (m) => formatCount(m.stream.skippedByShard),
  '#m-clock': (m) => m.stream.clock,
  '#m-shard': (m) => `${m.shard.index + 1} of ${m.shard.count}`,
  '#m-sockets': (m) => `${m.transport.sockets} (${m.transport.onlineUsers} user${m.transport.onlineUsers === 1 ? '' : 's'})`,
};

export function renderMetrics() {
  const metrics = state.metrics;
  if (!metrics) return;
  for (const [selector, read] of Object.entries(METRIC_TARGETS)) {
    const node = $(selector);
    if (node) node.textContent = read(metrics);
  }
}

export function renderAdminOptions() {
  const select = $('#admin-team');
  const previous = select.value;
  select.replaceChildren(
    ...state.teams.map((team) => el('option', { value: team.code, text: `${team.code} — ${team.name}` })),
  );
  if (previous) select.value = previous;

  $('#admin-paths').replaceChildren(...state.fieldPaths.map((path) => el('option', { value: path })));
}

export function toast(message, tone = 'info') {
  if (!message) return;
  const node = el('div', { class: `toast${tone === 'warn' ? ' toast--warn' : ''}`, text: message });
  $('#toasts').append(node);
  setTimeout(() => node.remove(), 4800);
}

function scopeLabel(paths) {
  if (paths.includes('*') || paths.length === 0) return 'all fields';
  if (paths.length === 1) return paths[0];
  return `${paths.length} fields`;
}

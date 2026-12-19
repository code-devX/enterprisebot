const STORAGE_CURSOR = 'enterprisebot.cursor';
const FEED_LIMIT = 80;

/**
 * Single mutable application state with coarse change notification. Views
 * subscribe to the slices they render, so a metrics refresh does not re-render
 * the event stream and an arriving event does not rebuild the field tree.
 */
const listeners = new Map();

export const state = {
  user: null,
  teams: [],
  teamsByCode: new Map(),
  fieldPaths: [],
  subscriptions: new Map(),
  events: [],
  filter: 'all',
  unread: 0,
  metrics: null,
  connection: 'connecting',
  lastLatencyMs: null,
  openTeam: null,
  cursor: localStorage.getItem(STORAGE_CURSOR),
};

export function on(slice, handler) {
  const handlers = listeners.get(slice) ?? new Set();
  handlers.add(handler);
  listeners.set(slice, handlers);
}

export function emit(...slices) {
  for (const slice of slices) {
    for (const handler of listeners.get(slice) ?? []) handler();
  }
}

export function setTeams(teams) {
  state.teams = teams;
  state.teamsByCode = new Map(teams.map((team) => [team.code, team]));
  emit('teams');
}

export function setSubscriptions(rows) {
  state.subscriptions = new Map(rows.map((row) => [row.teamCode, row.paths]));
  emit('teams');
}

export function setEvents(events) {
  state.events = events.slice(0, FEED_LIMIT);
  advanceCursor(events[0]?.hlc);
  emit('feed');
}

export function addEvent(event) {
  if (state.events.some((existing) => existing.id === event.id)) return false;
  state.events = [event, ...state.events].slice(0, FEED_LIMIT);
  advanceCursor(event.hlc);
  if (!event.readAt) state.unread += 1;
  emit('feed', 'unread');
  return true;
}

export function markAllRead() {
  const now = new Date().toISOString();
  state.events = state.events.map((event) => (event.readAt ? event : { ...event, readAt: now }));
  state.unread = 0;
  emit('feed', 'unread');
}

export function setUnread(count) {
  state.unread = count;
  emit('unread');
}

export function setMetrics(metrics) {
  state.metrics = metrics;
  emit('metrics');
}

export function setConnection(status, latencyMs) {
  state.connection = status;
  if (latencyMs !== undefined) state.lastLatencyMs = latencyMs;
  emit('connection');
}

export function setFilter(filter) {
  state.filter = filter;
  emit('feed');
}

export function toggleOpenTeam(code) {
  state.openTeam = state.openTeam === code ? null : code;
  emit('teams');
}

export function visibleEvents() {
  return state.filter === 'unread' ? state.events.filter((event) => !event.readAt) : state.events;
}

export function reset() {
  state.user = null;
  state.teams = [];
  state.teamsByCode = new Map();
  state.subscriptions = new Map();
  state.events = [];
  state.unread = 0;
  state.metrics = null;
  state.openTeam = null;
  state.connection = 'connecting';
  state.lastLatencyMs = null;
}

function advanceCursor(hlc) {
  if (!hlc) return;
  if (!state.cursor || hlc > state.cursor) {
    state.cursor = hlc;
    localStorage.setItem(STORAGE_CURSOR, hlc);
  }
}

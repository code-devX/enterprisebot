import { api, getToken, onSessionLost, setToken } from './api.js';
import { $, $$ } from './dom.js';
import { togglePath } from './field-tree.js';
import { initPalette, setPaletteActions } from './palette.js';
import { connect, disconnect } from './realtime.js';
import {
  markAllRead as markAllReadLocally,
  on,
  reset,
  setConnection,
  setEvents,
  setFilter,
  setMetrics,
  setSubscriptions,
  setTeams,
  setUnread,
  state,
  toggleOpenTeam,
} from './store.js';
import {
  renderAdminOptions,
  renderConnection,
  renderFeed,
  renderIdentity,
  renderMetrics,
  renderTeams,
  renderUnread,
  toast,
} from './views.js';

const METRICS_INTERVAL_MS = 2000;
let metricsTimer = null;
let authMode = 'login';

/* ------------------------------ wiring ------------------------------ */

const teamActions = {
  onFollow: followTeam,
  onOpen: (code) => toggleOpenTeam(code),
  onTogglePath: changePath,
};

on('teams', () => renderTeams(teamActions));
on('feed', renderFeed);
on('unread', renderUnread);
on('metrics', renderMetrics);
on('connection', renderConnection);

onSessionLost(() => signOut({ silent: true }));

/* ------------------------------ sign in ------------------------------ */

$$('.tabs__tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    authMode = tab.dataset.mode;
    $$('.tabs__tab').forEach((other) => {
      const active = other === tab;
      other.classList.toggle('is-active', active);
      other.setAttribute('aria-selected', String(active));
    });
    const nameField = $('[data-field="displayName"]');
    nameField.hidden = authMode === 'login';
    $('input', nameField).required = authMode === 'register';
    $('[data-hint="register"]').hidden = authMode === 'login';
    $('#auth-submit').textContent = authMode === 'login' ? 'Sign in' : 'Create account';
    $('#auth-error').hidden = true;
  });
});

$('#demo-accounts').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-email]');
  if (!button) return;
  const form = $('#auth-form');
  form.email.value = button.dataset.email;
  form.password.value = button.dataset.password;
});

$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const error = $('#auth-error');
  const submit = $('#auth-submit');

  error.hidden = true;
  submit.disabled = true;

  try {
    const payload = {
      email: form.email.value.trim(),
      password: form.password.value,
      ...(authMode === 'register' ? { displayName: form.displayName.value.trim() } : {}),
    };
    const result = authMode === 'login'
      ? await api.login(payload.email, payload.password)
      : await api.register(payload);

    setToken(result.token);
    await enterConsole(result.user);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

$('#sign-out').addEventListener('click', () => signOut());

/* ------------------------------ console ------------------------------ */

async function enterConsole(user) {
  state.user = user;
  document.body.dataset.view = 'console';
  $('#gate').hidden = true;
  $('#console').hidden = false;

  renderIdentity();
  setConnection('connecting');

  const isAdmin = user.role === 'admin';
  $('#rail-control-tab').hidden = !isAdmin;
  $('#rail-tabs').hidden = !isAdmin;
  if (isAdmin) selectRail('control');

  const [teams, fields, subscriptions, history] = await Promise.all([
    api.teams(),
    api.fields(),
    api.subscriptions(),
    api.notifications('?limit=60'),
  ]);

  setTeams(teams.teams);
  state.fieldPaths = fields.paths;
  setSubscriptions(subscriptions.subscriptions);
  setEvents(history.items);
  setUnread(history.unreadCount);
  if (isAdmin) renderAdminOptions();

  connect({ onToast: toast, onResync: reloadHistory, onChange: scheduleTeamRefresh });
  startMetrics();
}

function signOut({ silent = false } = {}) {
  disconnect();
  stopMetrics();
  setToken(null);
  reset();
  document.body.dataset.view = 'gate';
  $('#console').hidden = true;
  $('#gate').hidden = false;
  if (!silent) toast('Signed out. Changes will keep accruing while you are away.');
}

async function reloadHistory() {
  const history = await api.notifications('?limit=60');
  setEvents(history.items);
  setUnread(history.unreadCount);
}

/* ------------------------------ subscriptions ------------------------------ */

async function followTeam(code, following) {
  try {
    if (following) {
      await api.unsubscribe(code);
      state.subscriptions.delete(code);
      if (state.openTeam === code) state.openTeam = null;
      toast(`Unfollowed ${code}.`);
    } else {
      const result = await api.subscribe(code, ['*']);
      state.subscriptions.set(code, result.subscription.paths);
      state.openTeam = code;
      toast(`Following ${code} on every field.`);
    }
    renderTeams(teamActions);
    void refreshTeams();
  } catch (failure) {
    toast(failure.message, 'warn');
  }
}

async function changePath(code, path) {
  if (path === null) {
    renderTeams(teamActions);
    return;
  }

  const current = state.subscriptions.get(code) ?? ['*'];
  const next = togglePath(current, path);

  try {
    const result = await api.subscribe(code, next);
    state.subscriptions.set(code, result.subscription.paths);
    renderTeams(teamActions);
    toast(
      result.subscription.paths.includes('*')
        ? `${code}: watching every field.`
        : `${code}: watching ${result.subscription.paths.join(', ')}.`,
    );
  } catch (failure) {
    toast(failure.message, 'warn');
  }
}

async function refreshTeams() {
  const teams = await api.teams();
  setTeams(teams.teams);
}

let refreshTimer = null;

/** Keeps the field tree showing live document values without one fetch per event. */
function scheduleTeamRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshTeams();
  }, 400);
}

/* ------------------------------ event stream ------------------------------ */

$$('.segmented__item[data-filter]').forEach((button) => {
  button.addEventListener('click', () => {
    $$('.segmented__item[data-filter]').forEach((other) => other.classList.toggle('is-active', other === button));
    setFilter(button.dataset.filter);
  });
});

$('#mark-all').addEventListener('click', async () => {
  await api.markAllRead();
  markAllReadLocally();
});

/* ------------------------------ right rail ------------------------------ */

$$('#rail-tabs .segmented__item').forEach((button) => {
  button.addEventListener('click', () => selectRail(button.dataset.rail));
});

function selectRail(name) {
  $$('#rail-tabs .segmented__item').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.rail === name),
  );
  $('#rail-pipeline').hidden = name !== 'pipeline';
  $('#rail-control').hidden = name !== 'control';
  $('#rail-heading').textContent = name === 'control' ? 'Control' : 'Pipeline';
}

function startMetrics() {
  stopMetrics();
  const tick = async () => {
    try {
      setMetrics(await api.metrics());
    } catch {
      /* a failed scrape is not worth interrupting the session for */
    }
  };
  void tick();
  metricsTimer = setInterval(tick, METRICS_INTERVAL_MS);
}

function stopMetrics() {
  if (metricsTimer) clearInterval(metricsTimer);
  metricsTimer = null;
}

/* ------------------------------ control ------------------------------ */

$('#admin-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('#admin-error');
  error.hidden = true;

  const team = $('#admin-team').value;
  const path = $('#admin-path').value.trim();
  const raw = $('#admin-value').value.trim();

  try {
    await api.writeField(team, nest(path, coerce(raw)));
    toast(`Wrote ${path} on ${team}.`);
    $('#admin-value').value = '';
    await refreshTeams();
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  }
});

$$('[data-outcome]').forEach((button) => {
  button.addEventListener('click', async () => {
    const error = $('#admin-error');
    error.hidden = true;
    const team = $('#admin-team').value;
    const outcome = button.dataset.outcome;

    try {
      await api.matchResult(team, outcome, outcome === 'win' ? 0.184 : -0.184);
      toast(`Recorded a ${outcome} for ${team}.`);
      await refreshTeams();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    }
  });
});

function coerce(raw) {
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function nest(path, value) {
  return path.split('.').reduceRight((inner, segment) => ({ [segment]: inner }), value);
}

/* ------------------------------ palette ------------------------------ */

initPalette([
  { kind: 'view', label: 'Show all events', run: () => applyFilter('all') },
  { kind: 'view', label: 'Show unread events only', run: () => applyFilter('unread') },
  { kind: 'action', label: 'Mark all events read', run: () => $('#mark-all').click() },
  { kind: 'view', label: 'Open pipeline metrics', run: () => selectRail('pipeline') },
  {
    kind: 'view',
    label: 'Open administrator control',
    run: () => (state.user?.role === 'admin' ? selectRail('control') : toast('Administrator role required.', 'warn')),
  },
  { kind: 'action', label: 'Sign out', run: () => signOut() },
]);

setPaletteActions({
  openTeam: (code) => {
    if (!state.subscriptions.has(code)) {
      toast(`Follow ${code} first to choose its fields.`);
      return;
    }
    state.openTeam = code;
    renderTeams(teamActions);
  },
});

function applyFilter(filter) {
  $$('.segmented__item[data-filter]').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.filter === filter),
  );
  setFilter(filter);
}

/* ------------------------------ relative time ------------------------------ */

setInterval(() => {
  if (document.body.dataset.view === 'console' && state.events.length > 0) renderFeed();
}, 30_000);

/* ------------------------------ resume session ------------------------------ */

if (getToken()) {
  api
    .session()
    .then((result) => enterConsole(result.user))
    .catch(() => signOut({ silent: true }));
}

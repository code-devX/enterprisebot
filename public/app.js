const STORAGE_TOKEN = 'enterprisebot.token';
const STORAGE_CURSOR = 'enterprisebot.cursor';
const FEED_LIMIT = 60;

const state = {
  token: localStorage.getItem(STORAGE_TOKEN),
  cursor: localStorage.getItem(STORAGE_CURSOR),
  user: null,
  teams: [],
  fieldPaths: [],
  subscriptions: new Map(),
  entries: [],
  socket: null,
};

const el = {
  body: document.body,
  authForm: document.getElementById('auth-form'),
  authError: document.getElementById('auth-error'),
  authSubmit: document.getElementById('auth-submit'),
  tabs: document.querySelectorAll('.tabs__tab'),
  nameField: document.querySelector('[data-field="displayName"]'),
  quickfill: document.querySelector('.quickfill'),
  status: document.getElementById('status'),
  unread: document.getElementById('unread'),
  unreadCount: document.getElementById('unread-count'),
  markAll: document.getElementById('mark-all'),
  whoamiName: document.getElementById('whoami-name'),
  whoamiRole: document.getElementById('whoami-role'),
  signOut: document.getElementById('sign-out'),
  teams: document.getElementById('teams'),
  feed: document.getElementById('feed'),
  feedHint: document.getElementById('feed-hint'),
  feedEmpty: document.getElementById('feed-empty'),
  admin: document.getElementById('admin'),
  adminForm: document.getElementById('admin-form'),
  adminTeam: document.getElementById('admin-team'),
  adminPath: document.getElementById('admin-path'),
  adminPaths: document.getElementById('admin-paths'),
  adminValue: document.getElementById('admin-value'),
  adminError: document.getElementById('admin-error'),
  toast: document.getElementById('toast'),
};

let authMode = 'login';
let toastTimer = null;

/* ---------- transport ---------- */

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...options.headers,
    },
  });

  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) signOut();
    throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
  }
  return body;
}

/* ---------- sign in ---------- */

el.tabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    authMode = tab.dataset.mode;
    el.tabs.forEach((other) => {
      const active = other === tab;
      other.classList.toggle('is-active', active);
      other.setAttribute('aria-selected', String(active));
    });
    el.nameField.hidden = authMode === 'login';
    el.nameField.querySelector('input').required = authMode === 'register';
    el.authSubmit.textContent = authMode === 'login' ? 'Sign in' : 'Create account';
    hide(el.authError);
  });
});

el.quickfill.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-email]');
  if (!button) return;
  el.authForm.email.value = button.dataset.email;
  el.authForm.password.value = button.dataset.password;
});

el.authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  hide(el.authError);
  el.authSubmit.disabled = true;

  const payload = {
    email: el.authForm.email.value.trim(),
    password: el.authForm.password.value,
    ...(authMode === 'register' ? { displayName: el.authForm.displayName.value.trim() } : {}),
  };

  try {
    const result = await api(`/auth/${authMode}`, { method: 'POST', body: JSON.stringify(payload) });
    state.token = result.token;
    localStorage.setItem(STORAGE_TOKEN, result.token);
    await enterConsole(result.user);
  } catch (error) {
    show(el.authError, error.message);
  } finally {
    el.authSubmit.disabled = false;
  }
});

el.signOut.addEventListener('click', signOut);

function signOut() {
  state.socket?.disconnect();
  state.socket = null;
  state.token = null;
  state.user = null;
  state.entries = [];
  state.subscriptions.clear();
  localStorage.removeItem(STORAGE_TOKEN);
  el.body.dataset.view = 'gate';
  document.getElementById('console').hidden = true;
  document.getElementById('gate').hidden = false;
}

/* ---------- console ---------- */

async function enterConsole(user) {
  state.user = user;
  el.body.dataset.view = 'console';
  document.getElementById('gate').hidden = true;
  document.getElementById('console').hidden = false;

  el.whoamiName.textContent = user.displayName;
  el.whoamiRole.textContent = user.role === 'admin' ? 'Tournament admin' : 'Subscriber';
  el.admin.hidden = user.role !== 'admin';

  const [teamsResponse, fieldsResponse, subscriptionsResponse, history] = await Promise.all([
    api('/teams'),
    api('/teams/fields'),
    api('/subscriptions'),
    api('/notifications?limit=40'),
  ]);

  state.teams = teamsResponse.teams;
  state.fieldPaths = orderPaths(fieldsResponse.paths);
  state.subscriptions = new Map(subscriptionsResponse.subscriptions.map((row) => [row.teamCode, row.paths]));
  state.entries = history.items;

  renderTeams();
  renderFeed();
  setUnread(history.unreadCount);
  if (user.role === 'admin') renderAdminOptions();
  connectSocket();
}

function connectSocket() {
  const socket = io({ auth: { token: state.token }, transports: ['websocket', 'polling'] });
  state.socket = socket;

  socket.on('connect', () => {
    setStatus('live', 'Live');
    socket.emit('sync', { since: state.cursor ?? undefined }, (result) => {
      if (result?.replayed > 0) {
        toast(`Replayed ${result.replayed} change${result.replayed === 1 ? '' : 's'} you missed while away.`);
      }
    });
  });

  socket.on('disconnect', () => setStatus('offline', 'Reconnecting'));
  socket.on('connect_error', (error) => {
    setStatus('offline', 'Disconnected');
    if (/token/i.test(error.message)) signOut();
  });

  socket.on('ready', (payload) => {
    state.subscriptions = new Map(payload.subscriptions.map((row) => [row.teamCode, row.paths]));
    renderTeams();
    setUnread(payload.unreadCount);
  });

  socket.on('notification', (payload) => {
    addEntry(payload);
    void refreshTeams();
  });

  socket.on('resync', async (payload) => {
    toast(payload.message);
    const history = await api('/notifications?limit=40');
    state.entries = history.items;
    renderFeed();
    setUnread(history.unreadCount);
  });
}

function addEntry(payload) {
  if (state.entries.some((entry) => entry.id === payload.id)) return;
  state.entries.unshift(payload);
  state.entries = state.entries.slice(0, FEED_LIMIT);
  if (!state.cursor || payload.hlc > state.cursor) {
    state.cursor = payload.hlc;
    localStorage.setItem(STORAGE_CURSOR, payload.hlc);
  }
  if (!payload.readAt) setUnread(Number(el.unreadCount.textContent || 0) + 1);
  renderFeed();
}

/* ---------- teams ---------- */

async function refreshTeams() {
  const response = await api('/teams');
  state.teams = response.teams;
  renderTeams();
}

function renderTeams() {
  el.teams.replaceChildren(
    ...state.teams.map((team) => {
      const paths = state.subscriptions.get(team.code);
      const following = Array.isArray(paths);

      const item = document.createElement('li');
      item.className = 'team';
      item.style.setProperty('--accent', team.accentColor);

      const row = document.createElement('div');
      row.className = 'team__row';
      row.innerHTML = `
        <span class="team__code">${team.code}</span>
        <span class="team__name">${escapeHtml(team.name)}</span>
        <span class="team__meta">${team.stats.points} pts · #${team.stats.position}</span>
      `;

      const follow = document.createElement('button');
      follow.type = 'button';
      follow.className = 'team__follow';
      follow.setAttribute('aria-pressed', String(following));
      follow.textContent = following ? 'Following' : 'Follow';
      follow.addEventListener('click', () => toggleFollow(team.code, following));
      row.append(follow);
      item.append(row);

      if (following) {
        const chips = document.createElement('div');
        chips.className = 'team__paths';
        chips.append(chip(team.code, '*', 'all fields', paths.includes('*')));
        for (const path of state.fieldPaths) {
          chips.append(chip(team.code, path, path, paths.includes(path)));
        }
        item.append(chips);
      }

      return item;
    }),
  );
}

function chip(teamCode, path, label, pressed) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chip';
  button.textContent = label;
  button.setAttribute('aria-pressed', String(pressed));
  button.addEventListener('click', () => togglePath(teamCode, path));
  return button;
}

async function toggleFollow(teamCode, following) {
  try {
    if (following) {
      await api(`/subscriptions/${teamCode}`, { method: 'DELETE' });
      state.subscriptions.delete(teamCode);
      toast(`Unfollowed ${teamCode}.`);
    } else {
      const result = await api('/subscriptions', {
        method: 'POST',
        body: JSON.stringify({ team: teamCode, paths: ['*'] }),
      });
      state.subscriptions.set(teamCode, result.subscription.paths);
      toast(`Following ${teamCode} on every field.`);
    }
    renderTeams();
  } catch (error) {
    toast(error.message);
  }
}

async function togglePath(teamCode, path) {
  const current = state.subscriptions.get(teamCode) ?? [];
  let next;

  if (path === '*') {
    next = current.includes('*') ? [] : ['*'];
  } else {
    const withoutWildcard = current.filter((entry) => entry !== '*');
    next = withoutWildcard.includes(path)
      ? withoutWildcard.filter((entry) => entry !== path)
      : [...withoutWildcard, path];
  }

  if (next.length === 0) next = ['*'];

  try {
    const result = await api('/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ team: teamCode, paths: next }),
    });
    state.subscriptions.set(teamCode, result.subscription.paths);
    renderTeams();
    toast(
      result.subscription.paths.includes('*')
        ? `${teamCode}: watching every field.`
        : `${teamCode}: watching ${result.subscription.paths.join(', ')}.`,
    );
  } catch (error) {
    toast(error.message);
  }
}

/* ---------- feed ---------- */

function renderFeed() {
  el.feedEmpty.hidden = state.entries.length > 0;
  el.feedHint.textContent = state.entries.length
    ? `${state.entries.length} change${state.entries.length === 1 ? '' : 's'} on record.`
    : 'Waiting for the first change.';

  el.feed.replaceChildren(
    ...state.entries.map((entry) => {
      const team = state.teams.find((candidate) => candidate.code === entry.teamCode);
      const item = document.createElement('li');
      item.className = `entry${entry.readAt ? ' is-read' : ''}`;
      item.style.setProperty('--accent', team?.accentColor ?? '#8296b6');

      const changes = entry.changes.length
        ? entry.changes
            .map(
              (change) => `
                <div class="entry__change">
                  <code class="path">${escapeHtml(change.path)}</code>
                  <span class="delta">
                    ${change.before === undefined ? '' : `<s>${escapeHtml(format(change.before))}</s>`}
                    <i>${escapeHtml(format(change.after))}</i>
                  </span>
                </div>`,
            )
            .join('')
        : `<p class="entry__op">Document ${entry.operation}d</p>`;

      item.innerHTML = `
        <span class="entry__team">${entry.teamCode}</span>
        <span class="entry__name">${escapeHtml(entry.teamName)}</span>
        <span class="entry__time">${relativeTime(entry.createdAt)}</span>
        <div class="entry__changes">${changes}</div>
      `;
      return item;
    }),
  );
}

el.markAll.addEventListener('click', async () => {
  await api('/notifications/read-all', { method: 'POST' });
  state.entries = state.entries.map((entry) => ({ ...entry, readAt: new Date().toISOString() }));
  renderFeed();
  setUnread(0);
});

/* ---------- admin ---------- */

function renderAdminOptions() {
  el.adminTeam.replaceChildren(
    ...state.teams.map((team) => {
      const option = document.createElement('option');
      option.value = team.code;
      option.textContent = `${team.code} — ${team.name}`;
      return option;
    }),
  );
  el.adminPaths.replaceChildren(
    ...state.fieldPaths.map((path) => {
      const option = document.createElement('option');
      option.value = path;
      return option;
    }),
  );
}

el.adminForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  hide(el.adminError);
  const team = el.adminTeam.value;
  const path = el.adminPath.value.trim();
  const raw = el.adminValue.value.trim();

  try {
    await api(`/admin/teams/${team}`, {
      method: 'PATCH',
      body: JSON.stringify(unflatten(path, coerce(raw))),
    });
    toast(`Saved ${path} on ${team}.`);
    el.adminValue.value = '';
    await refreshTeams();
  } catch (error) {
    show(el.adminError, error.message);
  }
});

document.querySelectorAll('[data-outcome]').forEach((button) => {
  button.addEventListener('click', async () => {
    hide(el.adminError);
    try {
      await api(`/admin/teams/${el.adminTeam.value}/match-result`, {
        method: 'POST',
        body: JSON.stringify({
          outcome: button.dataset.outcome,
          netRunRateDelta: button.dataset.outcome === 'win' ? 0.184 : -0.184,
        }),
      });
      toast(`Recorded a ${button.dataset.outcome} for ${el.adminTeam.value}.`);
      await refreshTeams();
    } catch (error) {
      show(el.adminError, error.message);
    }
  });
});

/* ---------- helpers ---------- */

function setStatus(stateName, label) {
  el.status.dataset.state = stateName;
  el.status.querySelector('.status__label').textContent = label;
}

function setUnread(count) {
  el.unreadCount.textContent = String(count);
  el.unread.hidden = count === 0;
}

function toast(message) {
  if (!message) return;
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 4200);
}

function show(node, message) {
  node.textContent = message;
  node.hidden = false;
}

function hide(node) {
  node.hidden = true;
}

/** Stats first, then identity, then the deep squad paths. */
function orderPaths(paths) {
  const weight = (path) => (path.startsWith('stats') ? 0 : path === 'squad' ? 2 : 1);
  return [...paths].sort((a, b) => weight(a) - weight(b) || a.localeCompare(b));
}

function format(value) {
  if (value === undefined) return 'unset';
  if (value === null) return 'null';
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? '' : 's'}`;
  if (typeof value === 'object') return Object.values(value).join(', ');
  return String(value);
}

function coerce(raw) {
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function unflatten(path, value) {
  return path.split('.').reduceRight((accumulator, segment) => ({ [segment]: accumulator }), value);
}

function relativeTime(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 5) return 'now';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return new Date(iso).toLocaleDateString();
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
  );
}

setInterval(() => {
  if (state.entries.length > 0 && el.body.dataset.view === 'console') renderFeed();
}, 30_000);

/* ---------- resume an existing session ---------- */

if (state.token) {
  api('/auth/me')
    .then((result) => enterConsole(result.user))
    .catch(() => signOut());
}

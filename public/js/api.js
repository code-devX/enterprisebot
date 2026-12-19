const STORAGE_TOKEN = 'enterprisebot.token';

let token = localStorage.getItem(STORAGE_TOKEN);
let onUnauthorized = () => {};

export function setToken(value) {
  token = value;
  if (value) localStorage.setItem(STORAGE_TOKEN, value);
  else localStorage.removeItem(STORAGE_TOKEN);
}

export const getToken = () => token;

export function onSessionLost(handler) {
  onUnauthorized = handler;
}

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (response.status === 204) return null;

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) onUnauthorized();
    const error = new Error(body?.error?.message ?? `Request failed with ${response.status}`);
    error.code = body?.error?.code;
    error.details = body?.error?.details;
    throw error;
  }
  return body;
}

const send = (method) => (path, payload) =>
  request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });

export const api = {
  get: (path) => request(path),
  post: send('POST'),
  patch: send('PATCH'),
  delete: send('DELETE'),

  login: (email, password) => send('POST')('/auth/login', { email, password }),
  register: (payload) => send('POST')('/auth/register', payload),
  session: () => request('/auth/me'),

  teams: () => request('/teams'),
  team: (code) => request(`/teams/${code}`),
  fields: () => request('/teams/fields'),

  subscriptions: () => request('/subscriptions'),
  subscribe: (team, paths) => send('POST')('/subscriptions', { team, paths }),
  unsubscribe: (team) => send('DELETE')(`/subscriptions/${team}`),

  notifications: (query = '') => request(`/notifications${query}`),
  markAllRead: () => send('POST')('/notifications/read-all'),

  metrics: () => request('/metrics'),

  writeField: (team, patch) => send('PATCH')(`/admin/teams/${team}`, patch),
  matchResult: (team, outcome, netRunRateDelta) =>
    send('POST')(`/admin/teams/${team}/match-result`, { outcome, netRunRateDelta }),
};

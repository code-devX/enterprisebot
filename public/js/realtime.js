import { getToken } from './api.js';
import { addEvent, setConnection, setSubscriptions, setUnread, state } from './store.js';

let socket = null;

/**
 * Socket lifecycle. On every connect the client replays from the clock stamp of
 * the last event it saw, so a reconnect and a fresh sign-in take the same path
 * and neither needs to know how long it was away.
 */
export function connect({ onToast, onResync, onChange }) {
  disconnect();

  socket = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'] });

  socket.on('connect', () => {
    setConnection('live');
    socket.emit('sync', { since: state.cursor ?? undefined }, (result) => {
      if (result?.replayed > 0) {
        onToast(`Replayed ${result.replayed} change${result.replayed === 1 ? '' : 's'} received while you were away.`);
      }
    });
  });

  socket.on('ready', (payload) => {
    setSubscriptions(payload.subscriptions);
    setUnread(payload.unreadCount);
  });

  socket.on('notification', (payload) => {
    const latency = Math.max(0, Date.now() - new Date(payload.detectedAt).getTime());
    setConnection('live', latency);
    addEvent({ ...payload, clientLatencyMs: latency });
    onChange();
  });

  socket.on('resync', (payload) => {
    onToast(payload.message, 'warn');
    onResync();
  });

  socket.on('disconnect', () => setConnection('offline'));
  socket.on('connect_error', (error) => {
    setConnection('offline');
    if (/token|auth/i.test(error.message)) onToast('Session expired. Sign in again.', 'warn');
  });

  return socket;
}

export function disconnect() {
  socket?.disconnect();
  socket = null;
}

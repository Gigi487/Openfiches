// Flusso in tempo reale: il server invia lo stato completo e autorevole dopo ogni operazione.
// In caso di disconnessione il client si ricollega da solo e riceve l'ultimo stato: nessun dato locale da riconciliare.
import { announce } from './accessibility.js';
import { api, ApiError } from './api.js';
import { refresh } from './dom.js';

const SILENCE = 25_000; // il server batte un colpo ogni 10 s: oltre questo silenzio la rete è caduta

/**
 * Segue una lobby come 'dealer' o 'player'.
 * Il risultato espone { view, error, conn: 'connecting' | 'online' | 'offline', reload(), close() }.
 */
export function follow(sessionId, as, { onNotice, onRevoked } = {}) {
  const path = as === 'dealer' ? `/sessions/${sessionId}` : '/play/state';
  let ws = null;
  let version = -1;
  let attempts = 0;
  let retry = null;
  let lastMessage = 0;
  let closed = false;

  const stream = { view: null, error: null, conn: 'connecting', reload, close };

  function accept(v) {
    const n = v.version ?? v.session?.version ?? 0;
    if (closed || n < version) return; // una vista più vecchia di quella mostrata viene scartata
    version = n;
    stream.view = v;
    stream.error = null;
    refresh();
  }

  async function reload() {
    try {
      accept(await api(path));
    } catch (e) {
      if (closed) return;
      stream.error = e;
      refresh();
    }
  }

  function setConn(state) {
    if (stream.conn === state) return;
    if (state === 'offline') announce('Connessione persa: il saldo potrebbe non essere aggiornato. Mi ricollego da solo.', true);
    else if (stream.conn === 'offline') announce('Di nuovo in linea.');
    stream.conn = state;
    refresh();
  }

  function connect() {
    clearTimeout(retry);
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = socket;
    lastMessage = Date.now();
    socket.onopen = () => {
      if (ws !== socket) return socket.close();
      attempts = 0;
      setConn('online');
      socket.send(JSON.stringify({ id: 1, event: 'subscribe', data: { sessionId, as } }));
      void reload();
    };
    socket.onmessage = (e) => {
      if (ws !== socket) return;
      lastMessage = Date.now();
      const { event, ack, data } = JSON.parse(e.data);
      if (ack && !data.ok) {
        stream.error = new ApiError(403, 'FORBIDDEN', data.error ?? 'Accesso negato');
        refresh();
      } else if (event === `${as}:view`) accept(data);
      else if (event === 'notice') onNotice?.(data);
      else if (event === 'auth:revoked') onRevoked?.(data.reason);
      else if (event === 'auth:refresh') {
        // Lo stato del dispositivo è cambiato (es. approvato): nuova connessione con i permessi aggiornati
        version = -1;
        reconnect();
      }
    };
    socket.onclose = (e) => {
      if (ws !== socket || closed) return;
      ws = null;
      setConn('offline');
      // 4401 / 4403: accesso mancante o revocato, riprovare non serve
      if (e.code === 4401 || e.code === 4403) return void reload();
      retry = setTimeout(connect, Math.min(500 * 2 ** attempts++, 5000));
    };
  }

  function reconnect() {
    const old = ws;
    ws = null;
    old?.close();
    connect();
  }

  // Ritorno in primo piano o di nuovo in rete: verifica subito, senza aspettare il prossimo tentativo
  function wake() {
    if (document.visibilityState !== 'visible') return;
    if (ws?.readyState === WebSocket.OPEN && Date.now() - lastMessage < SILENCE) void reload();
    else reconnect();
  }
  function onOffline() {
    setConn('offline');
  }
  const watchdog = setInterval(() => {
    if (ws && Date.now() - lastMessage > SILENCE) {
      setConn('offline');
      reconnect();
    }
  }, 5000);
  document.addEventListener('visibilitychange', wake);
  addEventListener('online', wake);
  addEventListener('offline', onOffline);

  function close() {
    closed = true;
    clearTimeout(retry);
    clearInterval(watchdog);
    document.removeEventListener('visibilitychange', wake);
    removeEventListener('online', wake);
    removeEventListener('offline', onOffline);
    const old = ws;
    ws = null;
    old?.close();
  }

  void reload();
  connect();
  return stream;
}

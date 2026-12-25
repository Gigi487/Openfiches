// Sincronizzazione in tempo reale su WebSocket.
// Modello "stato completo": dopo ogni commit il server ricostruisce le viste dal database e le
// invia ai client interessati. La riconnessione non può creare duplicazioni: il client riceve
// semplicemente l'ultimo stato autorevole.
//
// Messaggi JSON. Dal server: { event, data } (più { event: 'beat' } ogni 10 s). Dal client: { id, event: 'subscribe', data: { sessionId, as } },
// a cui il server risponde { ack: id, data: { ok, pending?, error? } }.
// Codici di chiusura: 4401 accesso mancante, 4403 accesso revocato (il client non deve riprovare da solo).
import { resolveAuth } from '../auth/auth.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { isUuid } from '../lib/validation.js';
import { acceptWebSockets } from '../lib/websocket.js';
import { onCommitted } from '../sessions/command.js';
import { realtimeHooks } from './hooks.js';
import { syncTimers } from './timers.js';
import { buildViews } from './views.js';

/** Connessioni aperte; null finché il canale non è attivo */
let clients = null;
let detach = null;

/** nome della stanza → connessioni */
const rooms = new Map();
/** sessionId → participantId → numero di connessioni aperte */
const presence = new Map();
const pending = new Map();
/** Invio in corso per sessione: gli invii sono serializzati, così una vista vecchia non può mai arrivare dopo una nuova. */
const inflight = new Map();

export function connectedSet(sessionId) {
  return new Set(presence.get(sessionId)?.keys());
}

const room = {
  dealer: (s) => `s:${s}:dealer`,
  participant: (s, p) => `s:${s}:p:${p}`,
  players: (s) => `s:${s}:players`,
  auth: (a) => `a:${a}`,
};

function join(client, ...names) {
  for (const name of names) {
    if (!rooms.has(name)) rooms.set(name, new Set());
    rooms.get(name).add(client);
    client.rooms.add(name);
  }
}

function leave(client, name) {
  const members = rooms.get(name);
  members?.delete(client);
  if (!members?.size) rooms.delete(name);
  client.rooms.delete(name);
}

function emit(name, event, data = null) {
  const members = rooms.get(name);
  if (!members) return;
  const text = JSON.stringify({ event, data });
  for (const c of members) c.ws.send(text);
}

/** Pubblica lo stato aggiornato (le richieste ravvicinate vengono unite, le notifiche mai perse). */
export function publish(sessionId, notices = []) {
  if (!clients) return;
  const cur = pending.get(sessionId);
  if (cur) return void cur.push(...notices);
  const queue = [...notices];
  pending.set(sessionId, queue);
  setTimeout(() => {
    pending.delete(sessionId);
    const next = (inflight.get(sessionId) ?? Promise.resolve()).then(() => flush(sessionId, queue));
    inflight.set(sessionId, next);
    void next.finally(() => {
      if (inflight.get(sessionId) === next) inflight.delete(sessionId);
    });
  }, 25);
}

async function flush(sessionId, notices) {
  // Nessuno in ascolto: lo stato completo verrà costruito alla prossima connessione
  if (!clients || !(rooms.has(room.dealer(sessionId)) || rooms.has(room.players(sessionId)))) return;
  try {
    const views = await buildViews(sessionId, connectedSet(sessionId));
    if (!views) return;
    emit(room.dealer(sessionId), 'dealer:view', views.dealer);
    for (const [pid, view] of views.players) emit(room.participant(sessionId, pid), 'player:view', view);
    for (const { to, notice } of notices) {
      if (to === 'all') emit(room.players(sessionId), 'notice', notice);
      if (to === 'all' || to === 'dealer') emit(room.dealer(sessionId), 'notice', notice);
      else emit(room.participant(sessionId, to.participantId), 'notice', notice);
    }
  } catch (e) {
    console.error('Errore nella costruzione delle viste', e);
  }
}

function changePresence(sessionId, participantId, delta) {
  if (!presence.has(sessionId)) presence.set(sessionId, new Map());
  const m = presence.get(sessionId);
  const before = m.get(participantId) ?? 0;
  const after = Math.max(0, before + delta);
  if (after) m.set(participantId, after);
  else m.delete(participantId);
  if (!m.size) presence.delete(sessionId);
  if (!before !== !after) publish(sessionId);
}

/** Limite dei messaggi per connessione: 20 di scorta, 5 al secondo. */
function tooFast(client) {
  const now = Date.now();
  const b = client.bucket;
  b.tokens = Math.min(20, b.tokens + ((now - b.at) / 1000) * 5);
  b.at = now;
  if (b.tokens < 1) return true;
  b.tokens -= 1;
  return false;
}

async function subscribe(client, msg) {
  const { dealer, device } = client.auth;
  const sessionId = msg?.sessionId;
  if (!isUuid(sessionId)) return { ok: false, error: 'Sessione non valida' };
  if (msg.as === 'dealer') {
    if (!dealer) return { ok: false, error: 'Non autorizzato' };
    // L'autorizzazione si legge dal database: una lobby creata dopo la connessione è subito gestibile
    const grant = await db.dealerGrants.one({ authSessionId: dealer.authSessionId, sessionId });
    if (!grant) return { ok: false, error: 'Non autorizzato' };
    if (!client.ws.open) return null;
    join(client, room.dealer(sessionId));
  } else {
    if (!device || device.sessionId !== sessionId) return { ok: false, error: 'Non autorizzato' };
    if (device.status !== 'ACTIVE') return { ok: true, pending: true };
    if (!client.seated) {
      client.seated = true;
      join(client, room.participant(sessionId, device.participantId), room.players(sessionId));
      changePresence(sessionId, device.participantId, +1);
    }
  }
  publish(sessionId);
  return { ok: true };
}

async function onMessage(client, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return client.ws.close(1007, 'JSON non valido');
  }
  if (msg?.event !== 'subscribe') return;
  let data;
  try {
    data = tooFast(client) ? { ok: false, error: 'Troppe richieste' } : await subscribe(client, msg.data);
  } catch (e) {
    console.error(e);
    data = { ok: false, error: 'Errore interno' };
  }
  if (data) client.ws.send(JSON.stringify({ ack: msg.id ?? null, data }));
}

async function onConnection(ws, req) {
  // I messaggi arrivati durante il riconoscimento del dispositivo aspettano il loro turno
  const early = [];
  const hold = (text) => early.length < 20 && early.push(text);
  ws.on('message', hold);
  let auth;
  try {
    auth = await resolveAuth(req.headers.cookie);
  } catch (e) {
    console.error(e);
    return ws.close(1011, 'Errore interno');
  }
  if (!ws.open || !clients) return ws.close(1001);
  if (!auth.dealer && !auth.device) return ws.close(4401, 'UNAUTHENTICATED');

  const client = { ws, auth, rooms: new Set(), seated: false, bucket: { tokens: 20, at: Date.now() } };
  clients.add(client);
  if (auth.device) join(client, room.auth(auth.device.authSessionId));
  if (auth.dealer) join(client, room.auth(auth.dealer.authSessionId));
  ws.on('close', () => {
    clients?.delete(client);
    for (const name of [...client.rooms]) leave(client, name);
    if (client.seated) changePresence(auth.device.sessionId, auth.device.participantId, -1);
  });
  ws.off('message', hold);
  ws.on('message', (text) => onMessage(client, text));
  for (const text of early) onMessage(client, text);
}

/** Solo la stessa origine (o quelle configurate). I client che non sono browser non inviano Origin. */
function allowOrigin(origin, req) {
  if (!origin) return true;
  if (config.allowedOrigins.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export function attachRealtime(server) {
  clients = new Set();
  const stopAccepting = acceptWebSockets(server, { path: '/ws', allowOrigin, onConnection });
  // I ping del protocollo non sono visibili al JavaScript del browser: un battito leggibile permette
  // al telefono di accorgersi che la rete è caduta in silenzio e di avvisare che il saldo non è aggiornato.
  const beat = setInterval(() => {
    for (const c of clients) c.ws.send('{"event":"beat"}');
  }, 10_000);
  detach = () => {
    stopAccepting();
    clearInterval(beat);
  };

  onCommitted((sessionId, notices, opts) => {
    publish(sessionId, notices);
    if (opts.timers) void syncTimers(sessionId);
  });

  realtimeHooks.revoke = (ids, reason) => {
    for (const id of ids) {
      emit(room.auth(id), 'auth:revoked', { reason });
      for (const c of [...(rooms.get(room.auth(id)) ?? [])]) c.ws.close(4403, 'revocato');
    }
  };
  realtimeHooks.refresh = (ids) => {
    for (const id of ids) emit(room.auth(id), 'auth:refresh');
  };
}

export function closeRealtime() {
  detach?.();
  const open = clients ?? [];
  clients = null;
  for (const c of [...open]) c.ws.close(1001, 'Server in arresto');
}

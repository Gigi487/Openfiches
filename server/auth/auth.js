// Accesso senza account: token opachi casuali in cookie httpOnly; nel database solo l'hash.
//   fiches_dealer → dispositivo che gestisce le lobby che ha creato (ogni lobby è una riga di dealer_grants)
//   fiches_device → dispositivo di un giocatore seduto in una lobby (entrato con codice e nickname)

import { config, COOKIE_DEALER, COOKIE_DEVICE } from '../config.js';
import { db } from '../db.js';
import { hashToken, newToken } from '../lib/crypto.js';
import { fail } from '../lib/errors.js';
import { parseCookies } from '../lib/http.js';
import { isUuid } from '../lib/validation.js';

const lastTouch = new Map();

/** Aggiorna "ultimo contatto", al massimo una volta al minuto per dispositivo. */
function touch(id) {
  const now = Date.now();
  if (now - (lastTouch.get(id) ?? 0) < 60_000) return;
  lastTouch.set(id, now);
  db.authSessions.update({ id }, { lastSeenAt: new Date() }).catch(() => {});
}

async function resolveDealer(token) {
  if (!token) return null;
  const s = await db.authSessions.one({ tokenHash: hashToken(token) });
  if (!s || s.kind !== 'DEALER' || s.status !== 'ACTIVE' || s.expiresAt < new Date()) return null;
  touch(s.id);
  const grants = await db.dealerGrants.find({ authSessionId: s.id });
  return { authSessionId: s.id, lobbies: grants.map((g) => g.sessionId) };
}

async function resolveDevice(token) {
  if (!token) return null;
  const s = await db.authSessions.one({ tokenHash: hashToken(token) });
  if (!s || s.kind !== 'DEVICE' || s.status === 'REVOKED' || s.expiresAt < new Date() || !s.participantId)
    return null;
  touch(s.id);
  const p = await db.participants.one({ id: s.participantId });
  return {
    authSessionId: s.id,
    participantId: p.id,
    sessionId: p.sessionId,
    nickname: p.nickname,
    status: s.status,
  };
}

/** Riconosce il dispositivo dai cookie (vale per le API e per il WebSocket). */
export async function resolveAuth(cookieHeader) {
  const cookies = parseCookies(cookieHeader);
  const [dealer, device] = await Promise.all([
    resolveDealer(cookies[COOKIE_DEALER]),
    resolveDevice(cookies[COOKIE_DEVICE]),
  ]);
  return { dealer, device };
}

export async function authenticate(req) {
  req.auth = await resolveAuth(req.headers.cookie);
}

const HOUR = 3600;
const expiry = (hours) => new Date(Date.now() + hours * HOUR * 1000);

/**
 * Accesso dealer del dispositivo: riusa quello esistente o ne crea uno nuovo (cookie impostato subito).
 * Si chiama solo alla creazione di una lobby.
 */
export async function ensureDealerSession(req, res) {
  const expiresAt = expiry(config.dealerSessionHours);
  if (req.auth.dealer) {
    // Ogni nuova lobby rinnova la scadenza, nel database e nel cookie
    await db.authSessions.update({ id: req.auth.dealer.authSessionId }, { expiresAt });
    res.cookie(COOKIE_DEALER, parseCookies(req.headers.cookie)[COOKIE_DEALER], config.dealerSessionHours * HOUR);
    return req.auth.dealer.authSessionId;
  }
  const token = newToken();
  const s = await db.authSessions.insert({
    tokenHash: hashToken(token),
    kind: 'DEALER',
    userAgent: req.header('user-agent')?.slice(0, 300) ?? null,
    expiresAt,
  });
  res.cookie(COOKIE_DEALER, token, config.dealerSessionHours * HOUR);
  req.auth.dealer = { authSessionId: s.id, lobbies: [] };
  return s.id;
}

export async function grantLobby(authSessionId, sessionId) {
  await db.sql`
    INSERT INTO dealer_grants (id, auth_session_id, session_id)
    VALUES (gen_random_uuid(), ${authSessionId}, ${sessionId})
    ON CONFLICT (auth_session_id, session_id) DO NOTHING`;
}

/** Crea il token del dispositivo; restituisce il token da impostare come cookie dopo il commit. */
export function newDeviceToken() {
  const token = newToken();
  return { token, tokenHash: hashToken(token), expiresAt: expiry(config.deviceSessionHours) };
}

export function setDeviceCookie(res, token) {
  res.cookie(COOKIE_DEVICE, token, config.deviceSessionHours * HOUR);
}

export async function revokeAuthSession(id, reason) {
  await db.authSessions.update({ id }, { status: 'REVOKED', revokedAt: new Date(), revokeReason: reason });
}

// ───────────────────────────── Guardie e attori ─────────────────────────────

const NOT_DEALER = 'La lobby si gestisce solo dal dispositivo che l’ha creata';

/** Il dispositivo deve essere quello che ha creato la lobby indicata. */
export function assertLobbyDealer(req, sessionId) {
  if (!isUuid(sessionId)) throw fail.notFound('Lobby non trovata');
  const d = req.auth.dealer;
  if (!d) throw fail.auth(NOT_DEALER);
  if (!d.lobbies.includes(sessionId)) throw fail.forbidden(NOT_DEALER);
  return d;
}

/** Guardia delle rotte del dealer: gira prima di leggere qualunque altro dato della richiesta. */
export function requireLobbyDealer(req) {
  if (!req.auth.dealer) throw fail.auth(NOT_DEALER);
  if (req.params.id !== undefined) assertLobbyDealer(req, req.params.id);
}

export const requireDevice =
  ({ allowPending = false } = {}) =>
  (req) => {
    const d = req.auth.device;
    if (!d) throw fail.auth('Entra nella lobby con il codice e il tuo nome');
    if (d.status === 'PENDING' && !allowPending)
      throw fail.forbidden('Il dealer deve ancora autorizzare questo dispositivo');
  };

export function dealerActor(d, lobbyId, name) {
  return { role: 'DEALER', name, participantId: null, authId: d.authSessionId, lobbyId };
}

export function deviceActor(d) {
  return { role: 'PLAYER', name: d.nickname, participantId: d.participantId, authId: null, lobbyId: null };
}

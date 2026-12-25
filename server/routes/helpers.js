import { assertLobbyDealer, dealerActor, deviceActor } from '../auth/auth.js';
import { db } from '../db.js';
import { fail } from '../lib/errors.js';
import { runCommand } from '../sessions/command.js';

export const POKER_ACTIONS = ['FOLD', 'CHECK', 'CALL', 'BET', 'RAISE', 'ALL_IN'];
export const BJ_ACTIONS = ['HIT', 'STAND', 'DOUBLE', 'SPLIT', 'SURRENDER', 'INSURANCE', 'NO_INSURANCE'];
export const TX_TYPES = [
  'CREDIT',
  'DEBIT',
  'LOCK',
  'REFUND',
  'WIN',
  'LOSS',
  'ADJUSTMENT',
  'TRANSFER',
  'REVERSAL',
];

/** La lobby, solo se questo dispositivo la gestisce. */
export async function dealerSession(req, sessionId) {
  assertLobbyDealer(req, sessionId);
  const s = await db.sessions.one({ id: sessionId });
  if (!s) throw fail.notFound('Lobby non trovata');
  return s;
}

const options = (req) => ({ idempotencyKey: req.header('idempotency-key') || null, ip: req.ip });

/** Comando del dealer sulla lobby che questo dispositivo gestisce. Nel registro compare il nome scelto alla creazione. */
export async function dealerCmd(req, route, fn) {
  const s = await dealerSession(req, req.params.id);
  const actor = dealerActor(req.auth.dealer, s.id, s.dealerName);
  return runCommand({ sessionId: s.id, actor, route, ...options(req) }, fn);
}

/** Comando del giocatore sulla propria sessione. */
export async function playerCmd(req, route, fn) {
  const d = req.auth.device;
  return runCommand(
    { sessionId: d.sessionId, actor: deviceActor(d), route, ...options(req) },
    async (ctx) => {
      const p = await ctx.tx.participants.one({ id: d.participantId });
      if (!p || p.sessionId !== ctx.session.id) throw fail.forbidden();
      if (['REMOVED', 'REJECTED'].includes(p.status)) throw fail.forbidden('Non sei più al tavolo');
      return fn(ctx, d.participantId);
    },
  );
}

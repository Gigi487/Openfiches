// Esecuzione atomica dei comandi di sessione.
//
// Ogni comando che tocca fiches o stato di gioco passa da qui:
//   1. coda in-process per sessione (niente contesa di connessioni sul lock);
//   2. transazione PostgreSQL con lock della riga di sessione (SELECT … FOR UPDATE): due richieste
//      concorrenti, anche da istanze diverse, vengono serializzate e non possono spendere le stesse fiches;
//   3. chiave di idempotenza (header Idempotency-Key) registrata nella stessa transazione: un doppio
//      clic o un reinvio dopo una disconnessione restituisce il risultato già registrato;
//   4. dopo il commit, notifica in tempo reale ai client.

import { db } from '../db.js';
import { AppError, fail, mapDbError } from '../lib/errors.js';
import { KeyedMutex } from '../lib/mutex.js';

const listeners = [];
export function onCommitted(fn) {
  listeners.push(fn);
}
export function emitCommitted(sessionId, notices = [], timers = true) {
  for (const l of listeners) {
    try {
      l(sessionId, notices, { timers });
    } catch (e) {
      console.error('Errore nella pubblicazione in tempo reale', e);
    }
  }
}

const mutex = new KeyedMutex();

export async function runCommand(opts, fn) {
  const scope = opts.actor.authId ?? opts.actor.participantId ?? 'system';
  const key = opts.idempotencyKey?.trim() || null;
  if (key && (key.length < 8 || key.length > 100))
    throw new AppError('BAD_REQUEST', 'Idempotency-Key non valida');

  return mutex.run(opts.sessionId, async () => {
    const notices = [];
    const afterFns = [];
    let duplicate = false;
    let timers = false;
    let result;
    try {
      result = await db.transaction(async (tx) => {
        if (key) {
          const inserted = await tx.sql`
              INSERT INTO idempotency_keys (scope, key, route, created_at) VALUES (${scope}, ${key}, ${opts.route}, now())
              ON CONFLICT DO NOTHING RETURNING key`;
          if (inserted.length === 0) {
            const prev = await tx.idempotency.one({ scope, key });
            if (prev && prev.route !== opts.route)
              throw fail.conflict('Chiave di idempotenza già usata per un’altra operazione');
            duplicate = true;
            return prev?.response ?? null;
          }
        }
        await tx.sql`SELECT id FROM game_sessions WHERE id = ${opts.sessionId} FOR UPDATE`;
        const session = await tx.sessions.one({ id: opts.sessionId });
        if (!session) throw fail.notFound('Sessione non trovata');
        let nickCache = null;
        const ctx = {
          tx,
          session,
          actor: opts.actor,
          now: new Date(),
          notify: (to, notice) => notices.push({ to, notice }),
          audit: async (action, details) => {
            await tx.audit.insert({
              sessionId: session.id,
              actorName: opts.actor.name,
              actorParticipantId: opts.actor.participantId,
              action,
              details: details ?? null,
              ip: opts.ip ?? null,
            });
          },
          nicknames: async () => {
            if (!nickCache) {
              const ps = await tx.participants.find({ sessionId: session.id });
              nickCache = new Map(ps.map((p) => [p.id, p.nickname]));
            }
            return nickCache;
          },
          touchTimers: () => {
            timers = true;
          },
          after: (f) => afterFns.push(f),
        };
        const r = await fn(ctx);
        // L'ultima attività serve alla chiusura automatica: contano solo le azioni delle persone
        await tx.sessions.update(
          { id: session.id },
          { version: { inc: 1 }, ...(opts.actor.role === 'SYSTEM' ? {} : { lastActivityAt: ctx.now }) },
        );
        if (key) {
          await tx.idempotency.update(
            { scope, key },
            { response: r === undefined ? null : JSON.parse(JSON.stringify(r)) },
          );
        }
        return r;
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      const mapped = mapDbError(e);
      if (mapped) throw mapped;
      throw e;
    }
    if (!duplicate) {
      emitCommitted(opts.sessionId, notices, timers);
      for (const f of afterFns) {
        try {
          await f();
        } catch (e) {
          console.error(e);
        }
      }
    }
    return result;
  });
}

export function assertDealer(ctx) {
  const a = ctx.actor;
  if (a.role === 'SYSTEM') return;
  if (a.role !== 'DEALER' || a.lobbyId !== ctx.session.id)
    throw fail.forbidden('Solo il dealer di questa lobby può eseguire l’operazione');
}

export function assertStatus(session, allowed, message) {
  if (!allowed.includes(session.status)) {
    const msgs = {
      DRAFT: 'La sessione non è ancora aperta',
      WAITING: 'La sessione non è ancora iniziata',
      PAUSED: 'Il tavolo è sospeso',
      CLOSED: 'La sessione è conclusa',
      ARCHIVED: 'La sessione è archiviata (sola lettura)',
      RUNNING: 'La sessione è in corso',
    };
    throw fail.state(message ?? msgs[session.status] ?? 'Operazione non consentita in questo stato');
  }
}

export const ACTIVE_STATUSES = ['DRAFT', 'WAITING', 'RUNNING', 'PAUSED'];

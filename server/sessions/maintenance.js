// Pulizie periodiche: chiude le lobby dimenticate e cancella le vecchie chiavi contro i doppi invii.
import { db } from '../db.js';
import { SYSTEM_ACTOR } from '../ledger/ledger.js';
import { ACTIVE_STATUSES, emitCommitted, runCommand } from './command.js';
import { closeSession } from './service.js';

const MINUTE = 60_000;

/** Dopo quanti minuti senza attività si chiude una lobby, secondo il suo stato. */
export const IDLE_MINUTES = {
  RUNNING: 30, // partita abbandonata
  PAUSED: 180, // sospesa apposta dal dealer
  WAITING: 180, // mai iniziata
  DRAFT: 180,
};
const WARNING_MINUTES = 5;
const KEYS_KEPT_DAYS = 2;

// A server spento nessuno può giocare: il tempo si conta al massimo dall'avvio
const startedAt = Date.now();
const warned = new Map(); // idLobby → ultima attività per cui è già stato mandato l'avviso

export function idleMinutes(session, now) {
  const last = session.lastActivityAt ? session.lastActivityAt.getTime() : 0;
  return (now.getTime() - Math.max(last, startedAt)) / MINUTE;
}

/** Chiude le lobby senza attività (le puntate in corso vengono restituite) e avvisa poco prima. */
export async function closeIdleLobbies(now = new Date()) {
  for (const s of await db.sessions.find({ status: ACTIVE_STATUSES })) {
    const limit = IDLE_MINUTES[s.status];
    const idle = idleMinutes(s, now);
    if (idle >= limit) {
      await runCommand({ sessionId: s.id, actor: SYSTEM_ACTOR, route: 'idle' }, async (ctx) => {
        // Ricontrollo con la lobby bloccata: qualcuno può aver giocato proprio adesso
        if (!ACTIVE_STATUSES.includes(ctx.session.status)) return;
        if (idleMinutes(ctx.session, now) < IDLE_MINUTES[ctx.session.status]) return;
        await closeSession(ctx, { force: true, reason: 'Lobby chiusa per inattività' });
      });
    } else if (s.status === 'RUNNING' && idle >= limit - WARNING_MINUTES) {
      const activity = s.lastActivityAt?.getTime() ?? 0;
      if (warned.get(s.id) === activity) continue;
      warned.set(s.id, activity);
      emitCommitted(
        s.id,
        [
          {
            to: 'all',
            notice: {
              kind: 'IDLE',
              title: 'Nessuna attività da un po’',
              message: `La lobby si chiude tra ${WARNING_MINUTES} minuti. Per una pausa più lunga il dealer può sospendere il tavolo.`,
              tone: 'warning',
            },
          },
        ],
        false,
      );
    }
  }
}

/** Le chiavi servono solo a riconoscere un reinvio ravvicinato. Il registro delle fiches non si tocca. */
export async function deleteOldKeys(now = new Date()) {
  const limit = new Date(now.getTime() - KEYS_KEPT_DAYS * 24 * 60 * MINUTE);
  return db.idempotency.remove({ createdAt: { lt: limit } });
}

let timers = [];

export function startMaintenance() {
  const run = (task) => () => task().catch((e) => console.error('Pulizia periodica non riuscita:', e));
  timers = [
    setInterval(run(closeIdleLobbies), MINUTE),
    setInterval(run(deleteOldKeys), 60 * MINUTE),
  ];
  run(deleteOldKeys)();
}

export function stopMaintenance() {
  for (const t of timers) clearInterval(t);
}

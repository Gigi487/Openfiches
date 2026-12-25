// Timer di sistema: scadenza del turno nel poker e cambi di livello del torneo.
// Lo stato dei timer è derivato dal database, quindi viene ricostruito dopo un riavvio del server.

import { db } from '../db.js';
import { runCommand, emitCommitted } from '../sessions/command.js';
import { SYSTEM_ACTOR } from '../ledger/ledger.js';

import { pokerTimeout } from '../poker/service.js';
import { clockInfo, getRuntime } from '../sessions/runtime.js';

const timers = new Map();

function clear(sessionId) {
  for (const t of timers.get(sessionId) ?? []) clearTimeout(t);
  timers.delete(sessionId);
}

export async function syncTimers(sessionId) {
  clear(sessionId);
  const s = await db.sessions.one({ id: sessionId });
  if (!s || s.status !== 'RUNNING') return;
  const list = [];

  const round = await db.rounds.one({ sessionId, status: 'ACTIVE', gameType: 'POKER' });
  if (round) {
    const h = round.state.hand;
    if (h.turnDeadline && h.toAct !== null) {
      const delay = Math.max(0, new Date(h.turnDeadline).getTime() - Date.now()) + 100;
      const seq = h.seq;
      list.push(
        setTimeout(
          () => {
            runCommand({ sessionId, actor: SYSTEM_ACTOR, route: 'timeout' }, (ctx) =>
              pokerTimeout(ctx, round.id, seq),
            ).catch((e) => console.error('Timeout del turno non applicato:', e?.message ?? e));
          },
          Math.min(delay, 2 ** 31 - 1),
        ),
      );
    }
  }

  const cfg = s.config;
  const rt = getRuntime(s.runtime);
  if (s.gameType === 'POKER' && cfg.mode === 'TOURNAMENT' && rt.clock?.runningSince && !rt.clock.finished) {
    const info = clockInfo(rt.clock, cfg.blindLevels, new Date());
    if (info.levelEndsAt) {
      const delay = Math.max(0, new Date(info.levelEndsAt).getTime() - Date.now()) + 200;
      list.push(
        setTimeout(
          () => {
            const next = cfg.blindLevels[info.clock.levelIndex + 1];
            emitCommitted(
              sessionId,
              next
                ? [
                    {
                      to: 'all',
                      notice: next.isBreak
                        ? { kind: 'INFO', title: 'Pausa del torneo', tone: 'neutral' }
                        : {
                            kind: 'INFO',
                            title: `Nuovo livello: ${next.smallBlind}/${next.bigBlind}`,
                            message: next.ante ? `Ante ${next.ante}` : undefined,
                            tone: 'neutral',
                          },
                    },
                  ]
                : [],
              true,
            );
          },
          Math.min(delay, 2 ** 31 - 1),
        ),
      );
    }
  }
  if (list.length) timers.set(sessionId, list);
}

export async function restoreTimers() {
  const running = await db.sessions.find({ status: 'RUNNING' });
  for (const s of running) await syncTimers(s.id);
  return running.length;
}

export function clearAllTimers() {
  for (const id of [...timers.keys()]) clear(id);
}

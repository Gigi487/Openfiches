// Modalità torneo: eliminazioni, classifica, rebuy e add-on. I premi sono esclusivamente virtuali (punti).

import { readBalances } from '../ledger/ledger.js';
import { clockInfo, getRuntime } from '../sessions/runtime.js';

export function currentLevelNumber(cfg, runtime, now) {
  if (!runtime.clock) return 1;
  return clockInfo(runtime.clock, cfg.blindLevels, now).clock.levelIndex + 1;
}

export function rebuyOpen(cfg, runtime, now) {
  return (
    cfg.mode === 'TOURNAMENT' &&
    cfg.rebuy.enabled &&
    currentLevelNumber(cfg, runtime, now) <= cfg.rebuy.untilLevel &&
    !runtime.clock?.finished
  );
}

export function addOnOpen(cfg, runtime, now) {
  return (
    cfg.mode === 'TOURNAMENT' &&
    cfg.addOn.enabled &&
    currentLevelNumber(cfg, runtime, now) === cfg.addOn.atLevel &&
    !runtime.clock?.finished
  );
}

/**
 * Elimina i giocatori rimasti senza fiches che non possono più fare rebuy. Le posizioni finali
 * seguono la regola di torneo: tra più eliminati nella stessa mano, chi aveva più fiches a inizio
 * mano si classifica meglio.
 */
export async function processEliminations(ctx, roundId) {
  const cfg = ctx.session.config;
  if (ctx.session.gameType !== 'POKER' || cfg.mode !== 'TOURNAMENT') return [];
  const runtime = getRuntime((await ctx.tx.sessions.one({ id: ctx.session.id })).runtime);
  if (runtime.clock?.finished) return [];
  const active = await ctx.tx.participants.find({ sessionId: ctx.session.id, status: 'ACTIVE' });
  const balances = await readBalances(ctx.tx, ctx.session.id);
  const canRebuy = rebuyOpen(cfg, runtime, ctx.now);
  const busted = active.filter((p) => {
    const b = balances.players.get(p.id);
    const total = (b?.available ?? 0) + (b?.locked ?? 0);
    return total === 0 && !(canRebuy && p.rebuys < cfg.rebuy.maxPerPlayer);
  });
  const previouslyEliminated = await ctx.tx.participants.count({
    sessionId: ctx.session.id,
    status: 'ELIMINATED',
  });
  if (!busted.length && !(active.length === 1 && previouslyEliminated > 0)) return [];

  // Fiches a inizio mano, per l'ordine di uscita
  let startStacks = new Map();
  if (roundId) {
    const round = await ctx.tx.rounds.one({ id: roundId });
    const seats = round?.state?.hand?.seats ?? [];
    startStacks = new Map(seats.map((s) => [s.participantId, s.startStack]));
  }
  busted.sort(
    (a, b) => (startStacks.get(b.id) ?? 0) - (startStacks.get(a.id) ?? 0) || (a.seat ?? 0) - (b.seat ?? 0),
  );
  let position = active.length - busted.length + 1;
  const eliminated = [];
  for (const p of busted) {
    await ctx.tx.participants.update(
      { id: p.id },
      { status: 'ELIMINATED', finishPosition: position, seat: null },
    );
    eliminated.push({ participantId: p.id, seat: p.seat, position });
    ctx.notify(
      { participantId: p.id },
      {
        kind: 'LOSS',
        title: `Eliminato: ${position}° posto`,
        message: 'Grazie per aver giocato',
        tone: 'negative',
      },
    );
    ctx.notify('dealer', { kind: 'INFO', title: `${p.nickname} eliminato (${position}°)`, tone: 'neutral' });
    position += 1;
  }
  const remaining = active.filter((p) => !busted.includes(p));
  if (remaining.length === 1 && (busted.length > 0 || previouslyEliminated > 0)) {
    const winner = remaining[0];
    await assignFinalPositions(ctx);
    runtime.clock = runtime.clock
      ? { ...runtime.clock, finished: true, runningSince: null }
      : { levelIndex: 0, levelElapsedMs: 0, runningSince: null, finished: true };
    await ctx.tx.sessions.update({ id: ctx.session.id }, { runtime: runtime });
    eliminated.push({ participantId: winner.id, seat: winner.seat, position: 1 });
    ctx.notify('all', { kind: 'INFO', title: `Torneo concluso: vince ${winner.nickname}`, tone: 'positive' });
  }
  if (eliminated.length) await ctx.audit('TOURNAMENT_ELIMINATIONS', { eliminated });
  return eliminated;
}

/**
 * Posizioni definitive, a torneo finito o alla chiusura della lobby. Prima chi ha ancora fiches (per
 * quantità), poi gli altri dall'ultimo uscito al primo. Chi è rimasto senza fiches durante il periodo
 * dei rebuy e non è rientrato conta come uscito nella sua ultima mano, non quando il torneo finisce.
 */
export async function assignFinalPositions(ctx) {
  const cfg = ctx.session.config;
  if (ctx.session.gameType !== 'POKER' || cfg.mode !== 'TOURNAMENT') return;
  const sessionId = ctx.session.id;
  const lastHands = await ctx.tx.sql`
    SELECT DISTINCT ON (x.participant_id) x.participant_id, r.number, r.state
    FROM round_results x JOIN rounds r ON r.id = x.round_id
    WHERE r.session_id = ${sessionId} AND r.status = 'SETTLED'
    ORDER BY x.participant_id, r.number DESC`;
  if (!lastHands.length) return; // nessuna mano giocata: nessuna classifica
  const balances = await readBalances(ctx.tx, sessionId);
  const players = (await ctx.tx.participants.find({ sessionId, status: ['ACTIVE', 'ELIMINATED'] })).map(
    (p) => {
      const b = balances.players.get(p.id);
      const last = lastHands.find((x) => x.participantId === p.id);
      const seat = last?.state?.hand?.seats?.find((x) => x.participantId === p.id);
      return {
        id: p.id,
        chips: (b?.available ?? 0) + (b?.locked ?? 0),
        hand: last?.number ?? 0,
        stack: seat?.startStack ?? 0,
        seat: seat?.seat ?? p.seat ?? 0,
      };
    },
  );
  players.sort((a, b) => b.chips - a.chips || b.hand - a.hand || b.stack - a.stack || a.seat - b.seat);
  for (const [i, p] of players.entries())
    await ctx.tx.participants.update({ id: p.id }, { finishPosition: i + 1 });
}

/** Ripristina i giocatori eliminati da una mano il cui esito viene annullato. */
export async function restoreEliminated(ctx, list) {
  for (const e of list) {
    const p = await ctx.tx.participants.one({ id: e.participantId });
    if (!p) continue;
    if (p.status === 'ELIMINATED') {
      const taken =
        e.seat !== null &&
        (await ctx.tx.participants.one({
          sessionId: ctx.session.id,
          seat: e.seat,
          status: ['ACTIVE', 'PENDING'],
        }));
      await ctx.tx.participants.update(
        { id: p.id },
        { status: 'ACTIVE', finishPosition: null, seat: taken ? null : e.seat },
      );
    } else if (e.position === 1) {
      await ctx.tx.participants.update({ id: p.id }, { finishPosition: null });
    }
  }
  const s = await ctx.tx.sessions.one({ id: ctx.session.id });
  const runtime = getRuntime(s.runtime);
  if (runtime.clock?.finished) {
    runtime.clock = {
      ...runtime.clock,
      finished: false,
      runningSince: ctx.session.status === 'RUNNING' ? ctx.now.toISOString() : null,
    };
    await ctx.tx.sessions.update({ id: ctx.session.id }, { runtime: runtime });
  }
}

export function prizeFor(cfg, position) {
  if (!position) return 0;
  const pct = cfg.prizes.percentages[position - 1];
  return pct ? Math.floor((cfg.prizes.pool * pct) / 100) : 0;
}

export function buildTournamentView(cfg, runtimeJson, status, participants, chips, now) {
  if (cfg.mode !== 'TOURNAMENT') return null;
  const runtime = getRuntime(runtimeJson);
  const clock = runtime.clock ?? { levelIndex: 0, levelElapsedMs: 0, runningSince: null };
  const info = clockInfo(clock, cfg.blindLevels, now);
  const inPlay = participants.filter((p) => p.status === 'ACTIVE');
  const ranked = [
    ...inPlay
      .map((p) => ({
        participantId: p.id,
        nickname: p.nickname,
        position: p.finishPosition,
        chips: chips.get(p.id) ?? 0,
      }))
      .sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || b.chips - a.chips),
    ...participants
      .filter((p) => p.status === 'ELIMINATED')
      .map((p) => ({ participantId: p.id, nickname: p.nickname, position: p.finishPosition, chips: 0 }))
      .sort((a, b) => (a.position ?? 999) - (b.position ?? 999)),
  ];
  return {
    levelIndex: info.clock.levelIndex,
    level: info.level ?? { smallBlind: cfg.smallBlind, bigBlind: cfg.bigBlind, ante: cfg.ante, minutes: 0 },
    nextLevel: info.nextLevel,
    levelEndsAt: status === 'RUNNING' ? info.levelEndsAt : null,
    remainingMs: info.remainingMs,
    paused: status !== 'RUNNING' || !clock.runningSince,
    playersLeft: inPlay.length,
    standings: ranked.map((r) => ({ ...r, prize: prizeFor(cfg, r.position) })),
    rebuyOpen: rebuyOpen(cfg, runtime, now),
    addOnOpen: addOnOpen(cfg, runtime, now),
    finished: !!clock.finished,
  };
}

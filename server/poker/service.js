// Orchestrazione del poker: carica lo stato della mano, applica il motore e registra i movimenti
// nella stessa transazione. Nessuna fiche si muove senza una voce nel registro.
import { POKER_ACTION_LABELS, STREET_LABELS, formatChips } from '../../shared/index.js';

import { assertDealer, assertStatus } from '../sessions/command.js';
import { fail, AppError } from '../lib/errors.js';
import { moves, postOperation, readBalances, reverseOperation } from '../ledger/ledger.js';
import {
  advanceStreet,
  applyAction,
  forceFold,
  nextStreet,
  ablePlayers,
  settleHand,
  startHand,
  timeoutAction,
} from './engine.js';
import { currentBlinds, getRuntime, normalizeClock } from '../sessions/runtime.js';
import { processEliminations, restoreEliminated } from './tournament.js';

const MAX_HISTORY = 60;

export async function activeRound(ctx) {
  return ctx.tx.rounds.one({ sessionId: ctx.session.id, status: 'ACTIVE' });
}

async function requireActiveHand(ctx) {
  const round = await activeRound(ctx);
  if (!round || round.gameType !== 'POKER') throw fail.state('Nessuna mano in corso');
  return { round, state: round.state };
}

async function save(ctx, round, state, pushHistory) {
  const history = round.history ?? [];
  const nextHistory = pushHistory ? [...history, pushHistory].slice(-MAX_HISTORY) : history;
  await ctx.tx.rounds.update({ id: round.id }, { state: state, history: nextHistory });
}

async function lockEffects(ctx, roundId, kind, description, effects) {
  if (!effects.length) return;
  const nick = await ctx.nicknames();
  await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind,
      actor: ctx.actor,
      roundId,
      description,
      transactions: effects.map((e) =>
        moves.lock(e.participantId, e.amount, `${POKER_ACTION_LABELS[e.label] ?? e.label} — ${description}`, {
          roundId,
        }),
      ),
    },
    nick,
  );
}

function config(ctx) {
  return ctx.session.config;
}

function notifyTurn(ctx, hand) {
  if (hand.toAct === null) return;
  ctx.notify(
    { participantId: hand.seats[hand.toAct].participantId },
    { kind: 'YOUR_TURN', title: 'Tocca a te', tone: 'neutral' },
  );
}

export async function startPokerHand(ctx) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING']);
  if (ctx.session.gameType !== 'POKER') throw fail.state('Questa sessione non è di poker');
  if (await activeRound(ctx)) throw fail.state('C’è già una mano in corso');
  const cfg = config(ctx);
  const runtime = getRuntime(ctx.session.runtime);

  if (cfg.mode === 'TOURNAMENT') {
    if (runtime.clock) runtime.clock = normalizeClock(runtime.clock, cfg.blindLevels, ctx.now);
    await processEliminations(ctx, null);
    if (runtime.clock?.finished) throw fail.state('Il torneo è concluso');
  }
  const blinds = currentBlinds(cfg, runtime, ctx.now);
  if (blinds.isBreak)
    throw fail.state('Pausa del torneo in corso: la prossima mano partirà al termine della pausa');

  const participants = await ctx.tx.participants.find(
    { sessionId: ctx.session.id, status: 'ACTIVE', sittingOut: false, seat: { not: null } },
    { order: 'seat' },
  );
  const balances = await readBalances(ctx.tx, ctx.session.id);
  const players = participants
    .map((p) => ({
      participantId: p.id,
      nickname: p.nickname,
      seat: p.seat,
      stack: balances.players.get(p.id)?.available ?? 0,
    }))
    .filter((p) => p.stack > 0);
  if (players.length < 2) throw fail.state('Servono almeno due giocatori seduti con fiches disponibili');

  const number = ctx.session.roundCounter + 1;
  const { hand, effects } = startHand({
    handNumber: number,
    players,
    previousButtonSeat: runtime.buttonSeat ?? null,
    rotateButton: cfg.rotateButton,
    smallBlind: blinds.smallBlind,
    bigBlind: blinds.bigBlind,
    ante: blinds.ante,
    structure: cfg.bettingStructure,
    minBet: cfg.minBet,
    maxBet: cfg.maxBet,
    moveTimeSeconds: cfg.moveTimeSeconds,
    now: ctx.now,
  });
  const round = await ctx.tx.rounds.insert({
    sessionId: ctx.session.id,
    number,
    gameType: 'POKER',
    status: 'ACTIVE',
    state: { hand },
  });
  await lockEffects(ctx, round.id, 'POKER_BLINDS', `Mano #${number}`, effects);
  runtime.buttonSeat = hand.seats[hand.buttonIndex].seat;
  await ctx.tx.sessions.update({ id: ctx.session.id }, { roundCounter: number, runtime: runtime });
  await ctx.audit('POKER_HAND_START', { number, players: players.length, blinds });
  ctx.notify('all', {
    kind: 'INFO',
    title: `Mano #${number}`,
    message: `Bui ${blinds.smallBlind}/${blinds.bigBlind}${blinds.ante ? ` · ante ${blinds.ante}` : ''}`,
    tone: 'neutral',
  });
  notifyTurn(ctx, hand);
  ctx.touchTimers();
  if (hand.street === 'COMPLETE') await settleRound(ctx, round, { hand }, null);
  return { roundId: round.id, handNumber: number };
}

export async function pokerAction(ctx, participantId, action) {
  assertStatus(ctx.session, ['RUNNING']);
  const { round, state } = await requireActiveHand(ctx);
  const before = state.hand;
  const { hand, effects } = applyAction(before, participantId, action, ctx.now);
  const nick = await ctx.nicknames();
  await lockEffects(
    ctx,
    round.id,
    'POKER_BET',
    `Mano #${hand.handNumber} · ${STREET_LABELS[hand.street]}`,
    effects,
  );
  state.hand = hand;
  await save(ctx, round, state, before);
  const seat = hand.seats.find((s) => s.participantId === participantId);
  if (effects.length)
    ctx.notify(
      { participantId },
      {
        kind: 'BET_ACCEPTED',
        title: 'Puntata accettata',
        message: `${POKER_ACTION_LABELS[seat.lastAction?.type ?? 'BET'] ?? seat.lastAction?.type}: ${formatChips(effects[0].amount)} fiches impegnate`,
        tone: 'positive',
      },
    );
  await ctx.audit('POKER_ACTION', {
    participant: nick.get(participantId),
    ...action,
  });
  notifyTurn(ctx, hand);
  ctx.touchTimers();
  if (hand.street === 'COMPLETE') await settleRound(ctx, round, state, null);
  return { street: hand.street, toAct: hand.toAct !== null ? hand.seats[hand.toAct].participantId : null };
}

export async function pokerAdvance(ctx, opts = {}) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING']);
  const { round, state } = await requireActiveHand(ctx);
  const before = state.hand;
  let hand = advanceStreet(before, ctx.now);
  if (opts.toShowdown) {
    while (hand.street !== 'SHOWDOWN' && ablePlayers(hand).length <= 1 && nextStreet(hand))
      hand = advanceStreet(hand, ctx.now);
  }
  state.hand = hand;
  await save(ctx, round, state, before);
  await ctx.audit('POKER_ADVANCE', { street: hand.street });
  ctx.notify('all', {
    kind: 'INFO',
    title: hand.street === 'SHOWDOWN' ? 'Showdown' : `Si passa al ${hand.street.toLowerCase()}`,
    tone: 'neutral',
  });
  notifyTurn(ctx, hand);
  ctx.touchTimers();
  return { street: hand.street };
}

/** Annulla l'ultima azione registrata nella mano, restituendo le fiches impegnate con essa. */
export async function pokerUndoAction(ctx, reason) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  const { round, state } = await requireActiveHand(ctx);
  const history = round.history ?? [];
  const prev = history[history.length - 1];
  if (!prev) throw fail.state('Nessuna azione da annullare: per annullare l’intera mano usa “Annulla mano”');
  const nick = await ctx.nicknames();
  const refunds = [];
  for (const s of state.hand.seats) {
    const p = prev.seats.find((x) => x.participantId === s.participantId);
    const diff = s.totalBet - (p?.totalBet ?? 0);
    if (diff > 0)
      refunds.push(
        moves.refund(s.participantId, diff, `Storno ultima azione — mano #${state.hand.handNumber}`, {
          roundId: round.id,
        }),
      );
  }
  if (refunds.length)
    await postOperation(
      ctx.tx,
      {
        sessionId: ctx.session.id,
        kind: 'POKER_UNDO',
        actor: ctx.actor,
        roundId: round.id,
        description: `Annullata ultima azione — mano #${state.hand.handNumber}`,
        reason,
        transactions: refunds,
      },
      nick,
    );
  state.hand = {
    ...prev,
    turnDeadline:
      prev.toAct !== null && prev.moveTimeSeconds > 0
        ? new Date(ctx.now.getTime() + prev.moveTimeSeconds * 1000).toISOString()
        : null,
  };
  await ctx.tx.rounds.update({ id: round.id }, { state: state, history: history.slice(0, -1) });
  await ctx.audit('POKER_UNDO_ACTION', { reason });
  ctx.notify('all', {
    kind: 'INFO',
    title: 'Il dealer ha annullato l’ultima azione',
    message: reason,
    tone: 'warning',
  });
  ctx.touchTimers();
}

export async function pokerSettle(ctx, decisions) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  const { round, state } = await requireActiveHand(ctx);
  if (state.hand.street !== 'SHOWDOWN' && state.hand.street !== 'COMPLETE')
    throw fail.state('Il risultato si registra allo showdown: completa prima le fasi di puntata');
  return settleRound(ctx, round, state, decisions);
}

async function settleRound(ctx, round, state, decisions) {
  const hand = state.hand;
  const settlement = settleHand(hand, decisions);
  const nick = await ctx.nicknames();
  const transactions = [];
  for (const p of settlement.perPlayer) {
    const label = `Mano #${hand.handNumber}`;
    if (p.refunded > 0)
      transactions.push(
        moves.refund(p.participantId, p.refunded, `${label}: puntata non chiamata restituita`, {
          roundId: round.id,
        }),
      );
    const contributed = p.contributed - p.refunded;
    if (contributed > 0 || p.won > 0) {
      const desc =
        p.won > contributed
          ? `${label}: vincita`
          : p.won > 0
            ? `${label}: piatto diviso`
            : `${label}: mano persa`;
      transactions.push(moves.potSettle(p.participantId, contributed, p.won, desc, { roundId: round.id }));
    }
  }
  const op = await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'POKER_SETTLE',
      actor: ctx.actor,
      roundId: round.id,
      description: `Esito mano #${hand.handNumber}`,
      transactions,
    },
    nick,
  );
  state.result = settlement;
  state.hand = {
    ...hand,
    street: hand.street === 'SHOWDOWN' ? 'SHOWDOWN' : 'COMPLETE',
    toAct: null,
    turnDeadline: null,
  };
  await ctx.tx.rounds.update(
    { id: round.id },
    { status: 'SETTLED', endedAt: ctx.now, settlementOperationId: op?.id ?? null, state: state },
  );
  await ctx.tx.results.insertMany(
    settlement.perPlayer.map((p) => ({
      roundId: round.id,
      sessionId: ctx.session.id,
      participantId: p.participantId,
      gameType: 'POKER',
      wagered: p.contributed - p.refunded,
      returned: p.won,
      net: p.net,
      outcome: p.net > 0 ? 'WIN' : p.net < 0 ? 'LOSS' : 'EVEN',
      details: { pots: settlement.pots.length },
    })),
  );
  for (const p of settlement.perPlayer) {
    if (p.net > 0)
      ctx.notify(
        { participantId: p.participantId },
        {
          kind: 'WIN',
          title: `Hai vinto ${formatChips(p.won)} fiches`,
          message: `Mano #${hand.handNumber} · risultato +${formatChips(p.net)}`,
          tone: 'positive',
        },
      );
    else if (p.net < 0)
      ctx.notify(
        { participantId: p.participantId },
        {
          kind: 'LOSS',
          title: `Mano #${hand.handNumber} persa`,
          message: `${formatChips(-p.net)} fiches perse`,
          tone: 'negative',
        },
      );
  }
  await ctx.audit('POKER_SETTLE', { number: hand.handNumber, pots: settlement.pots });
  const eliminated = await processEliminations(ctx, round.id);
  if (eliminated.length) {
    state.eliminated = eliminated;
    await ctx.tx.rounds.update({ id: round.id }, { state: state });
  }
  ctx.touchTimers();
  return { settlement };
}

export async function pokerVoid(ctx, reason) {
  assertDealer(ctx);
  const { round, state } = await requireActiveHand(ctx);
  await voidPokerRound(ctx, round, state, reason);
}

export async function voidPokerRound(ctx, round, state, reason) {
  const nick = await ctx.nicknames();
  const refunds = state.hand.seats
    .filter((s) => s.totalBet > 0)
    .map((s) =>
      moves.refund(
        s.participantId,
        s.totalBet,
        `Mano #${state.hand.handNumber} annullata: puntate restituite`,
        { roundId: round.id },
      ),
    );
  await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'POKER_VOID',
      actor: ctx.actor,
      roundId: round.id,
      description: `Mano #${state.hand.handNumber} annullata`,
      reason,
      transactions: refunds,
    },
    nick,
  );
  state.hand = { ...state.hand, toAct: null, turnDeadline: null };
  await ctx.tx.rounds.update({ id: round.id }, { status: 'VOIDED', endedAt: ctx.now, state: state });
  await ctx.audit('POKER_VOID', { number: state.hand.handNumber, reason });
  ctx.notify('all', {
    kind: 'INFO',
    title: `Mano #${state.hand.handNumber} annullata`,
    message: 'Le puntate sono state restituite',
    tone: 'warning',
  });
  ctx.touchTimers();
}

/** Annulla l'esito dell'ultima mano conclusa: storno registrato e mano riportata allo showdown. */
export async function pokerUndoSettlement(ctx, reason) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  if (await activeRound(ctx))
    throw fail.state('C’è già una mano in corso: non è possibile riaprire la precedente');
  const round = await ctx.tx.rounds.one({ sessionId: ctx.session.id }, { order: '-number' });
  if (!round || round.gameType !== 'POKER' || round.status !== 'SETTLED' || !round.settlementOperationId)
    throw fail.state('Nessun esito da annullare: si può annullare solo l’ultima mano conclusa');
  const state = round.state;
  const nick = await ctx.nicknames();
  if (state.eliminated?.length) await restoreEliminated(ctx, state.eliminated);
  await reverseOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      operationId: round.settlementOperationId,
      actor: ctx.actor,
      reason,
      kind: 'POKER_UNSETTLE',
    },
    nick,
  );
  await ctx.tx.results.remove({ roundId: round.id });
  const restored = { hand: state.hand, result: null };
  await ctx.tx.rounds.update(
    { id: round.id },
    { status: 'ACTIVE', endedAt: null, settlementOperationId: null, state: restored },
  );
  await ctx.audit('POKER_UNDO_SETTLEMENT', { number: round.number, reason });
  ctx.notify('all', {
    kind: 'BALANCE_CHANGED',
    title: `Esito della mano #${round.number} annullato`,
    message: reason,
    tone: 'warning',
  });
}

/** Scadenza del tempo per agire (chiamata dal timer di sistema). */
export async function pokerTimeout(ctx, roundId, expectedSeq) {
  if (ctx.session.status !== 'RUNNING') return { skipped: true };
  const round = await activeRound(ctx);
  if (!round || round.id !== roundId) return { skipped: true };
  const state = round.state;
  const h = state.hand;
  if (h.seq !== expectedSeq || !h.turnDeadline || new Date(h.turnDeadline) > ctx.now)
    return { skipped: true };
  const before = h;
  const res = timeoutAction(h, ctx.now);
  if (!res) return { skipped: true };
  const pid = h.seats[h.toAct].participantId;
  await lockEffects(ctx, round.id, 'POKER_BET', `Mano #${h.handNumber} · tempo scaduto`, res.effects);
  state.hand = res.hand;
  await save(ctx, round, state, before);
  ctx.notify(
    { participantId: pid },
    { kind: 'INFO', title: 'Tempo scaduto', message: 'Azione automatica: check o fold', tone: 'warning' },
  );
  notifyTurn(ctx, res.hand);
  ctx.touchTimers();
  if (res.hand.street === 'COMPLETE') await settleRound(ctx, round, state, null);
  return { skipped: false };
}

/** Giocatore che lascia o viene rimosso durante una mano: fold automatico. */
export async function pokerParticipantLeaving(ctx, participantId) {
  const round = await activeRound(ctx);
  if (!round || round.gameType !== 'POKER') return;
  const state = round.state;
  if (!state.hand.seats.some((s) => s.participantId === participantId && !s.folded)) return;
  const before = state.hand;
  state.hand = forceFold(before, participantId, ctx.now);
  await save(ctx, round, state, before);
  notifyTurn(ctx, state.hand);
  ctx.touchTimers();
  if (state.hand.street === 'COMPLETE') await settleRound(ctx, round, state, null);
}

/** Quante fiches del giocatore sono nella mano in corso (per bloccare ritiri a metà mano). */
export async function inActivePokerHand(ctx, participantId) {
  const round = await activeRound(ctx);
  if (!round || round.gameType !== 'POKER') return false;
  const state = round.state;
  return state.hand.seats.some((s) => s.participantId === participantId);
}

export function assertPokerConsistency(state, locked) {
  for (const s of state.hand.seats) {
    if ((locked.get(s.participantId) ?? 0) !== s.totalBet)
      throw new AppError('INTERNAL', `Fiches impegnate incoerenti per ${s.nickname}`);
  }
}

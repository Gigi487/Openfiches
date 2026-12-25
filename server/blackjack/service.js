// Orchestrazione del blackjack: applica il motore, salva la mano e registra i movimenti di fiches
// nella stessa transazione.
//
// A tavolo in corso c'è sempre una mano: appena una si chiude, si riaprono le puntate per la successiva.
import { BJ_ACTION_LABELS, BJ_OUTCOME_LABELS, formatChips } from '../../shared/index.js';
import { moves, postOperation, readBalances, reverseOperation, SYSTEM_ACTOR } from '../ledger/ledger.js';
import { fail } from '../lib/errors.js';
import { assertDealer, assertStatus } from '../sessions/command.js';
import * as E from './engine.js';

const MAX_HISTORY = 80;

// ───────────────────────────── Caricamento e salvataggio ─────────────────────────────

async function activeBjRound(ctx) {
  return ctx.tx.rounds.one({ sessionId: ctx.session.id, status: 'ACTIVE', gameType: 'BLACKJACK' });
}

async function requireRound(ctx) {
  const round = await activeBjRound(ctx);
  if (!round) throw fail.state('Nessuna mano di blackjack in corso');
  return { round, state: round.state };
}

/** Salva il nuovo stato conservando il precedente; quando ogni mano ha un esito, paga e riapre le puntate. */
async function save(ctx, round, next, prev) {
  const history = [...(round.history ?? []), prev].slice(-MAX_HISTORY);
  await ctx.tx.rounds.update({ id: round.id }, { state: next, history });
  if (E.allMarked(next) && !next.reopened) await settle(ctx, round, next);
}

async function availableChips(ctx, participantId) {
  const b = await readBalances(ctx.tx, ctx.session.id);
  return b.players.get(participantId)?.available ?? 0;
}

/** Registra nel registro le fiches bloccate o restituite da un'azione. */
async function applyEffects(ctx, round, kind, effects, description) {
  if (!effects.length) return;
  await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind,
      actor: ctx.actor,
      roundId: round.id,
      description,
      transactions: effects.map((e) => {
        const move = e.kind === 'LOCK' ? moves.lock : moves.refund;
        return move(e.participantId, e.amount, `${e.label} — ${description}`, {
          roundId: round.id,
          handId: e.handId,
        });
      }),
    },
    await ctx.nicknames(),
  );
}

// ───────────────────────────── Apertura delle puntate ─────────────────────────────

/** Apre le puntate di una nuova mano. Chi la chiama ha già verificato che non ce ne sia una attiva. */
async function openRound(ctx) {
  const config = ctx.session.config;
  // Riletto dal database: nello stesso comando la mano precedente può essere stata appena chiusa
  const { roundCounter } = await ctx.tx.sessions.one({ id: ctx.session.id });
  const number = roundCounter + 1;
  const round = await ctx.tx.rounds.insert({
    sessionId: ctx.session.id,
    number,
    gameType: 'BLACKJACK',
    status: 'ACTIVE',
    state: E.newRound(number, config),
  });
  await ctx.tx.sessions.update({ id: ctx.session.id }, { roundCounter: number });
  await ctx.audit('BJ_OPEN_BETTING', { number });
  ctx.notify('all', {
    kind: 'BETTING_OPEN',
    title: 'Puntate aperte',
    message: `Mano #${number} · da ${config.minBet} a ${config.maxBet}`,
    tone: 'neutral',
  });
  return { roundId: round.id, roundNumber: number };
}

/** All'avvio e alla ripresa del tavolo le puntate si aprono da sole, se non c'è già una mano. */
export async function ensureBettingOpen(ctx) {
  if (!(await activeBjRound(ctx))) await openRound(ctx);
}

/** Di norma non serve: resta per il dealer che chiude una mano a tavolo sospeso e poi vuole ripartire. */
export async function bjOpenBetting(ctx) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING']);
  if (ctx.session.gameType !== 'BLACKJACK') throw fail.state('Questa sessione non è di blackjack');
  if (await activeBjRound(ctx)) throw fail.state('C’è già una mano in corso');
  return openRound(ctx);
}

/**
 * Toglie la mano aperta se nessuno ha puntato (tavolo sospeso o chiuso, correzione della mano precedente).
 * Senza movimenti di fiches sparisce del tutto; se qualcuno ha puntato e ritirato, resta come annullata.
 */
export async function discardEmptyRound(ctx) {
  const round = await activeBjRound(ctx);
  if (!round || round.state.phase !== 'BETTING' || round.state.hands.length) return;
  if (await ctx.tx.operations.count({ roundId: round.id }))
    return voidBjRound(ctx, round, round.state, 'Nessuna puntata');
  await ctx.tx.rounds.remove({ id: round.id });
  await ctx.tx.sessions.update({ id: ctx.session.id }, { roundCounter: round.number - 1 });
}

// ───────────────────────────── Puntate e scelte dei giocatori ─────────────────────────────

export async function bjPlaceBet(ctx, participantId, amount) {
  assertStatus(ctx.session, ['RUNNING']);
  const p = await ctx.tx.participants.one({ id: participantId });
  if (!p || p.sessionId !== ctx.session.id || p.status !== 'ACTIVE')
    throw fail.forbidden('Non sei al tavolo');
  if (p.seat === null) throw fail.state('Il dealer deve assegnarti un posto');
  if (p.sittingOut) throw fail.state('Sei in pausa: torna al tavolo per puntare');
  const round = await activeBjRound(ctx);
  if (!round) throw fail.state('Le puntate non sono aperte');
  const prev = round.state;
  const res = E.placeBet(
    prev,
    { participantId, nickname: p.nickname, seat: p.seat },
    amount,
    await availableChips(ctx, participantId),
  );
  await applyEffects(ctx, round, 'BJ_BET', res.effects, `Mano #${prev.roundNumber}`);
  await save(ctx, round, res.round, prev);
  ctx.notify(
    { participantId },
    {
      kind: 'BET_ACCEPTED',
      title: 'Puntata accettata',
      message: `${formatChips(amount)} fiches impegnate`,
      tone: 'positive',
    },
  );
  await ctx.audit('BJ_BET', { participant: p.nickname, amount });
  return { handId: res.handId };
}

function assertOwnHand(state, handId, participantId) {
  const hand = state.hands.find((h) => h.id === handId);
  if (!hand) throw fail.notFound('Mano non trovata');
  if (hand.participantId !== participantId) throw fail.forbidden('Questa mano non è tua');
  return hand;
}

/** Il giocatore ritira la propria puntata finché il dealer non chiude le puntate (anche a tavolo sospeso). */
export async function bjCancelBet(ctx, participantId, handId) {
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  const { round, state } = await requireRound(ctx);
  const hand = assertOwnHand(state, handId, participantId);
  const res = E.cancelBet(state, handId);
  await applyEffects(ctx, round, 'BJ_CANCEL_BET', res.effects, `Mano #${state.roundNumber}`);
  await save(ctx, round, res.round, state);
  await ctx.audit('BJ_CANCEL_BET', { participant: hand.nickname, amount: hand.bet });
}

/** Assicurazione, raddoppio, split e resa: muovono le fiches del giocatore, quindi li registra solo lui. */
export async function bjAction(ctx, participantId, { handId, type, amount }) {
  assertStatus(ctx.session, ['RUNNING']);
  const { round, state } = await requireRound(ctx);
  const hand = assertOwnHand(state, handId, participantId);
  const res = E.act(state, handId, type, await availableChips(ctx, participantId), amount);
  await applyEffects(
    ctx,
    round,
    'BJ_ACTION',
    res.effects,
    `Mano #${state.roundNumber} · ${BJ_ACTION_LABELS[type]}`,
  );
  await save(ctx, round, res.round, state);
  if (res.effects.length)
    ctx.notify(
      { participantId },
      {
        kind: 'BET_ACCEPTED',
        title: 'Puntata accettata',
        message: `${res.effects[0].label}: ${formatChips(res.effects[0].amount)} fiches impegnate`,
        tone: 'positive',
      },
    );
  await ctx.audit('BJ_ACTION', { participant: hand.nickname, handId, type });
}

// ───────────────────────────── Comandi del dealer ─────────────────────────────

/** Comando del dealer che fa avanzare la mano: `change(state)` restituisce il nuovo stato. */
async function dealerStep(ctx, change) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  const { round, state } = await requireRound(ctx);
  const next = change(state);
  await save(ctx, round, next, state);
  return next;
}

export async function bjCloseBetting(ctx) {
  assertStatus(ctx.session, ['RUNNING']);
  await dealerStep(ctx, E.closeBetting);
  ctx.notify('all', { kind: 'BETTING_CLOSED', title: 'Puntate chiuse', tone: 'neutral' });
}

export async function bjOfferInsurance(ctx, offer) {
  const { players } = await readBalances(ctx.tx, ctx.session.id);
  const next = await dealerStep(ctx, (state) =>
    E.offerInsurance(state, offer, (pid) => players.get(pid)?.available ?? 0),
  );
  if (!offer) return;
  const choosing = next.hands.filter((h) => !h.insuranceDecided).map((h) => h.participantId);
  for (const participantId of new Set(choosing))
    ctx.notify(
      { participantId },
      {
        kind: 'YOUR_TURN',
        title: 'Vuoi assicurarti?',
        message: 'Paga 2:1 se il banco ha Blackjack',
        tone: 'neutral',
      },
    );
}

export const bjCloseInsurance = (ctx) => dealerStep(ctx, E.closeInsurance);

export async function bjDeclareDealer(ctx, hasBlackjack) {
  await dealerStep(ctx, (state) => E.declareDealer(state, hasBlackjack));
  ctx.notify(
    'all',
    hasBlackjack
      ? { kind: 'INFO', title: 'Il banco ha Blackjack', tone: 'warning' }
      : { kind: 'INFO', title: 'Il banco non ha Blackjack', tone: 'neutral' },
  );
}

export const bjClosePlaying = (ctx) => dealerStep(ctx, E.closePlaying);
export const bjSetOutcome = (ctx, handId, outcome) =>
  dealerStep(ctx, (state) => E.setOutcome(state, handId, outcome));
export const bjSetAllOutcomes = (ctx, outcome) =>
  dealerStep(ctx, (state) => E.setAllOutcomes(state, outcome));

/** Conferma dopo «Annulla pagamenti». Nelle mani normali il pagamento parte da solo con l'ultimo esito. */
export async function bjSettle(ctx) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  const { round, state } = await requireRound(ctx);
  if (!E.allMarked(state)) throw fail.state('Segna prima l’esito di tutte le mani');
  await settle(ctx, round, state);
}

/** Paga la mano con un'unica operazione (o tutto o niente) e riapre le puntate. */
async function settle(ctx, round, state) {
  const label = `Mano #${state.roundNumber}`;
  const transactions = [];
  const perPlayer = new Map();
  for (const h of state.hands) {
    const p = E.handPayout(state, h);
    transactions.push(
      moves.bankSettle(
        h.participantId,
        p.staked,
        p.returned,
        `${label}: ${BJ_OUTCOME_LABELS[h.outcome].toLowerCase()}`,
        { roundId: round.id, handId: h.id, outcome: h.outcome },
      ),
    );
    if (h.insurance > 0)
      transactions.push(
        moves.bankSettle(h.participantId, h.insurance, p.insuranceReturned, `${label}: assicurazione`, {
          roundId: round.id,
          handId: h.id,
          insurance: true,
        }),
      );
    const total = perPlayer.get(h.participantId) ?? { wagered: 0, returned: 0, outcomes: [] };
    total.wagered += p.staked + h.insurance;
    total.returned += p.returned + p.insuranceReturned;
    total.outcomes.push(h.outcome);
    perPlayer.set(h.participantId, total);
  }
  const op = await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'BJ_SETTLE',
      // L'ultima scelta può essere di un giocatore (es. la resa): i pagamenti restano opera del sistema
      actor: ctx.actor.role === 'DEALER' ? ctx.actor : SYSTEM_ACTOR,
      roundId: round.id,
      description: `Pagamenti mano #${state.roundNumber}`,
      transactions,
    },
    await ctx.nicknames(),
  );
  await ctx.tx.rounds.update(
    { id: round.id },
    {
      status: 'SETTLED',
      endedAt: ctx.now,
      settlementOperationId: op.id,
      state: { ...state, phase: 'COMPLETE', reopened: false },
    },
  );
  await ctx.tx.results.insertMany(
    [...perPlayer].map(([participantId, t]) => ({
      roundId: round.id,
      sessionId: ctx.session.id,
      participantId,
      gameType: 'BLACKJACK',
      wagered: t.wagered,
      returned: t.returned,
      net: t.returned - t.wagered,
      outcome: t.returned > t.wagered ? 'WIN' : t.returned < t.wagered ? 'LOSS' : 'PUSH',
      details: { outcomes: t.outcomes },
    })),
  );
  await ctx.audit('BJ_SETTLE', {
    number: state.roundNumber,
    hands: state.hands.map((h) => ({ id: h.id, outcome: h.outcome })),
  });
  if (ctx.session.status === 'RUNNING') await openRound(ctx);
  // Dopo l'annuncio delle puntate: il risultato è la notifica che il giocatore vede per ultima
  for (const [participantId, t] of perPlayer) ctx.notify({ participantId }, resultNotice(state, t));
}

function resultNotice(state, { wagered, returned }) {
  const net = returned - wagered;
  const hand = `Mano #${state.roundNumber}`;
  if (net > 0)
    return {
      kind: 'WIN',
      title: `Hai vinto ${formatChips(net)} fiches`,
      message: `${hand}: ricevi ${formatChips(returned)}`,
      tone: 'positive',
    };
  if (net < 0)
    return {
      kind: 'LOSS',
      title: `${hand} persa`,
      message: `${formatChips(-net)} fiches perse`,
      tone: 'negative',
    };
  return { kind: 'PUSH', title: 'Pareggio', message: 'Puntata restituita', tone: 'neutral' };
}

// ───────────────────────────── Correzioni ─────────────────────────────

/** Annulla la mano restituendo tutte le puntate; a tavolo in corso si riaprono subito le puntate. */
export async function bjVoid(ctx, reason) {
  assertDealer(ctx);
  const { round, state } = await requireRound(ctx);
  if (!state.hands.length) throw fail.state('Nessuna puntata da annullare');
  await voidBjRound(ctx, round, state, reason);
  if (ctx.session.status === 'RUNNING') await openRound(ctx);
}

export async function voidBjRound(ctx, round, state, reason) {
  const transactions = [...E.lockedInRound(state)].map(([pid, amount]) =>
    moves.refund(pid, amount, `Mano #${state.roundNumber} annullata: puntate restituite`, {
      roundId: round.id,
    }),
  );
  if (transactions.length)
    await postOperation(
      ctx.tx,
      {
        sessionId: ctx.session.id,
        kind: 'BJ_VOID',
        actor: ctx.actor,
        roundId: round.id,
        description: `Mano #${state.roundNumber} annullata`,
        reason,
        transactions,
      },
      await ctx.nicknames(),
    );
  await ctx.tx.rounds.update({ id: round.id }, { status: 'VOIDED', endedAt: ctx.now });
  await ctx.audit('BJ_VOID', { number: state.roundNumber, reason });
  if (transactions.length)
    ctx.notify('all', {
      kind: 'INFO',
      title: `Mano #${state.roundNumber} annullata`,
      message: 'Le puntate sono state restituite',
      tone: 'warning',
    });
}

/** Torna allo stato precedente all'ultima azione, correggendo anche le fiches impegnate. */
export async function bjUndoAction(ctx, reason) {
  assertDealer(ctx);
  const { round, state } = await requireRound(ctx);
  const history = round.history ?? [];
  const prev = history.at(-1);
  if (!prev) throw fail.state('Nessuna azione da annullare');
  const now = E.lockedInRound(state);
  const before = E.lockedInRound(prev);
  const transactions = [];
  for (const pid of new Set([...now.keys(), ...before.keys()])) {
    const diff = (now.get(pid) ?? 0) - (before.get(pid) ?? 0);
    if (diff > 0)
      transactions.push(
        moves.refund(pid, diff, `Storno ultima azione — mano #${state.roundNumber}`, { roundId: round.id }),
      );
    if (diff < 0)
      transactions.push(
        moves.lock(pid, -diff, `Ripristino puntata — mano #${state.roundNumber}`, { roundId: round.id }),
      );
  }
  if (transactions.length)
    await postOperation(
      ctx.tx,
      {
        sessionId: ctx.session.id,
        kind: 'BJ_UNDO',
        actor: ctx.actor,
        roundId: round.id,
        description: `Annullata ultima azione — mano #${state.roundNumber}`,
        reason,
        transactions,
      },
      await ctx.nicknames(),
    );
  await ctx.tx.rounds.update({ id: round.id }, { state: prev, history: history.slice(0, -1) });
  await ctx.audit('BJ_UNDO_ACTION', { undone: state.lastAction, reason });
  ctx.notify('all', {
    kind: 'INFO',
    title: 'Il dealer ha annullato l’ultima azione',
    message: reason,
    tone: 'warning',
  });
}

/**
 * Annulla i pagamenti dell'ultima mano: storno registrato e mano di nuovo ai pagamenti, con gli esiti
 * già segnati da correggere e confermare. La mano nuova, se è ancora alle puntate, viene messa da parte.
 */
export async function bjUndoSettlement(ctx, reason) {
  assertDealer(ctx);
  assertStatus(ctx.session, ['RUNNING', 'PAUSED']);
  await discardEmptyRound(ctx);
  const current = await activeBjRound(ctx);
  if (current) {
    if (current.state.phase !== 'BETTING')
      throw fail.state('La mano successiva è già iniziata: annulla prima quella');
    await voidBjRound(ctx, current, current.state, `Correzione della mano precedente: ${reason}`);
  }
  const round = await ctx.tx.rounds.one(
    { sessionId: ctx.session.id, gameType: 'BLACKJACK', status: 'SETTLED' },
    { order: '-number' },
  );
  if (!round?.settlementOperationId) throw fail.state('Nessuna mano pagata da correggere');
  await reverseOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      operationId: round.settlementOperationId,
      actor: ctx.actor,
      reason,
      kind: 'BJ_UNSETTLE',
    },
    await ctx.nicknames(),
  );
  await ctx.tx.results.remove({ roundId: round.id });
  await ctx.tx.rounds.update(
    { id: round.id },
    {
      status: 'ACTIVE',
      endedAt: null,
      settlementOperationId: null,
      state: { ...round.state, phase: 'SETTLEMENT', reopened: true },
    },
  );
  await ctx.audit('BJ_UNDO_SETTLEMENT', { number: round.number, reason });
  ctx.notify('all', {
    kind: 'BALANCE_CHANGED',
    title: `Pagamenti della mano #${round.number} annullati`,
    message: reason,
    tone: 'warning',
  });
}

// ───────────────────────────── Uscita dal tavolo ─────────────────────────────

/** Giocatore che lascia: puntate rimborsate se la mano non è iniziata, altrimenti le sue mani restano ferme. */
export async function bjParticipantLeaving(ctx, participantId) {
  const round = await activeBjRound(ctx);
  const state = round?.state;
  const mine = state?.hands.filter((h) => h.participantId === participantId) ?? [];
  if (!mine.length) return;
  if (state.phase !== 'BETTING') return save(ctx, round, E.playerLeft(state, participantId), state);
  let next = state;
  for (const h of mine) {
    const res = E.cancelBet(next, h.id);
    await applyEffects(
      ctx,
      round,
      'BJ_CANCEL_BET',
      res.effects,
      `Mano #${state.roundNumber}: giocatore uscito`,
    );
    next = res.round;
  }
  await save(ctx, round, next, state);
}

export async function hasBjHands(ctx, participantId) {
  const round = await activeBjRound(ctx);
  return !!round?.state.hands.some((h) => h.participantId === participantId);
}

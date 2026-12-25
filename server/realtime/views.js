// Costruzione delle viste inviate ai client. Tutti i numeri provengono dal database: i client
// non calcolano mai saldi, piatti o azioni consentite.

import { db } from '../db.js';
import { chipBreakdown, MANUAL_KINDS, readBalances } from '../ledger/ledger.js';
import { allowedActions as pokerAllowed, computePots, nextStreet, isRoundComplete } from '../poker/engine.js';

import * as BJ from '../blackjack/engine.js';
import { buildTournamentView } from '../poker/tournament.js';

function pokerView(round, nick) {
  const st = round.state;
  const h = st.hand;
  const { pots, refunds } = computePots(h);
  const history = round.history ?? [];
  return {
    roundId: round.id,
    handNumber: h.handNumber,
    street: h.street,
    seats: h.seats.map((s) => ({
      participantId: s.participantId,
      nickname: nick.get(s.participantId) ?? s.nickname,
      seat: s.seat,
      stack: s.stack,
      roundBet: s.roundBet,
      totalBet: s.totalBet,
      folded: s.folded,
      allIn: s.allIn,
      lastAction: s.lastAction,
    })),
    buttonParticipantId: h.seats[h.buttonIndex].participantId,
    sbParticipantId: h.sbIndex !== null ? h.seats[h.sbIndex].participantId : null,
    bbParticipantId: h.seats[h.bbIndex].participantId,
    currentBet: h.currentBet,
    minRaiseTo: h.currentBet === 0 ? h.minBet : h.currentBet + h.minRaise,
    potTotal: h.seats.reduce((a, s) => a + s.totalBet, 0),
    pots: pots.map((p, i) => ({
      amount: p.amount,
      eligible: p.eligible,
      label: i === 0 ? 'Piatto principale' : `Side pot ${i}`,
    })),
    refunds,
    toActParticipantId: h.toAct !== null ? h.seats[h.toAct].participantId : null,
    turnDeadline: round.status === 'ACTIVE' ? h.turnDeadline : null,
    roundComplete: isRoundComplete(h),
    canAdvance: round.status === 'ACTIVE' && nextStreet(h) !== null,
    nextStreet: round.status === 'ACTIVE' ? nextStreet(h) : null,
    awaitingShowdown: round.status === 'ACTIVE' && (h.street === 'SHOWDOWN' || h.street === 'COMPLETE'),
    smallBlind: h.smallBlind,
    bigBlind: h.bigBlind,
    ante: h.ante,
    log: h.log.slice(-40).map((l) => ({ ...l, nickname: nick.get(l.participantId) ?? '' })),
    status: round.status,
    result: st.result
      ? {
          pots: st.result.pots,
          refunds: st.result.refunds,
          net: st.result.perPlayer.map((p) => ({ participantId: p.participantId, net: p.net })),
        }
      : null,
    canUndoAction: round.status === 'ACTIVE' && history.length > 0,
  };
}

function bjView(round, nick) {
  const r = round.state;
  return {
    roundId: round.id,
    roundNumber: r.roundNumber,
    status: round.status,
    phase: r.phase,
    dealer: r.dealer,
    reopened: r.reopened,
    lastAction: round.status === 'ACTIVE' && (round.history ?? []).length ? r.lastAction : null,
    hands: r.hands.map((h) => {
      let payout = null;
      if (h.outcome) {
        const p = BJ.handPayout(r, h);
        // L'assicurazione appartiene alla mano: il risultato mostrato deve coincidere con i movimenti
        const returned = p.returned + p.insuranceReturned;
        payout = { returned, profit: returned - p.staked - h.insurance };
      }
      return {
        id: h.id,
        participantId: h.participantId,
        nickname: nick.get(h.participantId) ?? h.nickname,
        bet: h.bet,
        insurance: h.insurance,
        insuranceDecided: h.insuranceDecided,
        doubled: h.doubled,
        fromSplit: h.fromSplit,
        status: h.status,
        outcome: h.outcome,
        payout,
      };
    }),
  };
}

/** Risultato dell'ultima mano pagata: resta visibile mentre si punta per la successiva. */
function lastBjResults(round, nick) {
  const byPlayer = new Map();
  for (const h of bjView(round, nick).hands) {
    const r = byPlayer.get(h.participantId) ?? {
      participantId: h.participantId,
      nickname: h.nickname,
      net: 0,
      outcomes: [],
    };
    r.net += h.payout.profit;
    r.outcomes.push(h.outcome);
    byPlayer.set(h.participantId, r);
  }
  return { roundNumber: round.number, players: [...byPlayer.values()] };
}

/** Movimenti dal più recente, con chi li ha eseguiti, l'effetto sui saldi del giocatore e l'eventuale storno. */
export async function ledgerEntries(
  sessionId,
  { participantId = null, type = null, beforeSeq = null, limit = 50 } = {},
) {
  const rows = await db.sql`
    WITH page AS (
      SELECT * FROM ledger_transactions
      WHERE session_id = ${sessionId}
        AND (${participantId}::uuid IS NULL OR participant_id = ${participantId}::uuid)
        AND (${type}::text IS NULL OR type::text = ${type}::text)
        AND (${beforeSeq}::bigint IS NULL OR seq < ${beforeSeq}::bigint)
      ORDER BY seq DESC LIMIT ${Math.min(limit, 500)}
    )
    SELECT t.id, t.seq, t.operation_id, t.type::text AS type, t.participant_id, t.amount, t.description,
           t.metadata, t.created_at, o.kind, o.reason, o.actor_name, o.reverses_id,
           p.nickname, r.number AS round_number,
           EXISTS (SELECT 1 FROM ledger_operations x WHERE x.reverses_id = o.id) AS reversed,
           COALESCE((SELECT SUM(q.delta) FROM ledger_postings q JOIN accounts a ON a.id = q.account_id
             WHERE q.transaction_id = t.id AND a.participant_id = t.participant_id AND a.kind = 'AVAILABLE'), 0) AS available_delta,
           COALESCE((SELECT SUM(q.delta) FROM ledger_postings q JOIN accounts a ON a.id = q.account_id
             WHERE q.transaction_id = t.id AND a.participant_id = t.participant_id AND a.kind = 'LOCKED'), 0) AS locked_delta
    FROM page t
    JOIN ledger_operations o ON o.id = t.operation_id
    LEFT JOIN participants p ON p.id = t.participant_id
    LEFT JOIN rounds r ON r.id = t.round_id
    ORDER BY t.seq DESC`;
  return rows.map(({ kind, reversed, reversesId, ...t }) => ({
    ...t,
    status: reversed ? 'REVERSED' : 'POSTED',
    reversible: MANUAL_KINDS.includes(kind) && !reversed && !reversesId,
  }));
}

export async function buildViews(sessionId, connected) {
  const s = await db.sessions.one({ id: sessionId });
  if (!s) return null;
  const now = new Date();
  const [participants, balances, lastRounds, pendingDevices, recentLedger] = await Promise.all([
    db.participants.find({ sessionId }, { order: ['seat', 'joinedAt'] }),
    readBalances(db, sessionId),
    // Nel blackjack le puntate si riaprono subito: serve anche la mano appena pagata. Le annullate non contano.
    s.gameType === 'BLACKJACK'
      ? db.rounds.find({ sessionId, status: { not: 'VOIDED' } }, { order: '-number', limit: 2 })
      : db.rounds.find({ sessionId }, { order: '-number', limit: 1 }),
    db.sql`
      SELECT d.id AS auth_session_id, d.participant_id, p.nickname, d.user_agent, d.created_at
      FROM auth_sessions d JOIN participants p ON p.id = d.participant_id
      WHERE d.status = 'PENDING' AND d.kind = 'DEVICE' AND p.session_id = ${sessionId}
      ORDER BY d.created_at`,
    ledgerEntries(sessionId, { limit: 40 }),
  ]);
  const nick = new Map(participants.map((p) => [p.id, p.nickname]));
  const round = lastRounds[0] ?? null;
  const settled = lastRounds.find((r) => r.status === 'SETTLED') ?? null;
  const pViews = participants
    .filter((p) => p.status !== 'REJECTED')
    .map((p) => {
      const b = balances.players.get(p.id) ?? { available: 0, locked: 0 };
      return {
        id: p.id,
        nickname: p.nickname,
        seat: p.seat,
        status: p.status,
        connected: connected.has(p.id),
        sittingOut: p.sittingOut,
        balances: { available: b.available, locked: b.locked, total: b.available + b.locked },
        finishPosition: p.finishPosition,
        rebuys: p.rebuys,
        addOns: p.addOns,
      };
    });

  const poker = round && round.gameType === 'POKER' ? pokerView(round, nick) : null;
  const blackjack = round && round.gameType === 'BLACKJACK' && round.status === 'ACTIVE' ? bjView(round, nick) : null;
  const chipsMap = new Map(pViews.map((p) => [p.id, p.balances.total]));
  const tournament =
    s.gameType === 'POKER'
      ? buildTournamentView(s.config, s.runtime, s.status, participants, chipsMap, now)
      : null;

  const pub = {
    id: s.id,
    code: s.code,
    tableName: s.name,
    gameType: s.gameType,
    status: s.status,
    config: s.config,
    denominations: s.denominations,
    dealerName: s.dealerName,
    isPrivate: s.isPrivate,
    requireApproval: s.requireApproval,
    version: s.version,
    participants: pViews,
    poker,
    blackjack,
    lastBlackjack: settled?.gameType === 'BLACKJACK' ? lastBjResults(settled, nick) : null,
    tournament,
    createdAt: s.createdAt.toISOString(),
    startedAt: s.startedAt?.toISOString() ?? null,
    closedAt: s.closedAt?.toISOString() ?? null,
  };

  // Nel blackjack si può correggere la mano precedente finché quella nuova è ancora alle puntate
  const canUndoSettlement =
    !!settled?.settlementOperationId &&
    (settled === round || blackjack?.phase === 'BETTING') &&
    (s.status === 'RUNNING' || s.status === 'PAUSED');

  const dealer = {
    ...pub,
    pendingDevices,
    bank: balances.bank,
    totalInPlay: pViews.reduce((a, p) => a + p.balances.total, 0),
    recentLedger,
    canUndoSettlement,
    // Esiti che il dealer può assegnare adesso a ogni mano: { idMano: ['LOSS', 'PUSH', …] }
    bjOutcomes: blackjack
      ? Object.fromEntries(round.state.hands.map((h) => [h.id, BJ.allowedOutcomes(round.state, h)]))
      : {},
  };

  const players = new Map();
  const denominations = s.denominations;
  for (const p of pViews) {
    let pk = null;
    let bj = null;
    if (poker && round?.status === 'ACTIVE' && s.status === 'RUNNING') {
      const st = round.state;
      const seat = st.hand.seats.find((x) => x.participantId === p.id);
      pk = {
        allowed: p.status === 'ACTIVE' ? pokerAllowed(st.hand, p.id) : [],
        isMyTurn: poker.toActParticipantId === p.id,
        toCall: seat ? Math.max(0, st.hand.currentBet - seat.roundBet) : 0,
      };
    }
    if (s.gameType === 'BLACKJACK') {
      const cfg = s.config;
      const r = blackjack ? round.state : null;
      const mine = r ? r.hands.filter((h) => h.participantId === p.id) : [];
      bj = {
        canBet:
          !!r &&
          r.phase === 'BETTING' &&
          s.status === 'RUNNING' &&
          p.status === 'ACTIVE' &&
          !p.sittingOut &&
          p.seat !== null &&
          mine.length < cfg.maxSpotsPerPlayer,
        minBet: cfg.minBet,
        maxBet: cfg.maxBet,
        spotsUsed: mine.length,
        maxSpots: cfg.maxSpotsPerPlayer,
        handActions:
          r && s.status === 'RUNNING'
            ? mine.map((h) => ({
                handId: h.id,
                actions: BJ.allowedActions(r, h, p.balances.available),
                insuranceMax: BJ.insuranceMax(h, p.balances.available),
              }))
            : [],
      };
    }
    players.set(p.id, {
      session: pub,
      me: { ...p, chips: chipBreakdown(p.balances.available, denominations) },
      deviceStatus: 'ACTIVE',
      poker: pk,
      blackjack: bj,
    });
  }
  return { dealer, players };
}

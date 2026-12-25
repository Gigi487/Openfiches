// Riepilogo e statistiche calcolati dal registro e dagli esiti delle mani.

import { db } from '../db.js';
import { readBalances } from '../ledger/ledger.js';
import { checkSessionIntegrity } from '../ledger/integrity.js';
import { prizeFor } from '../poker/tournament.js';

/** Totali per partecipante. Gli storni sono sottratti dal tipo originale. */
export async function playerTotals(db, sessionId) {
  const participants = await db.participants.find({ sessionId }, { order: 'joinedAt' });
  const txs = await db.transactions.find(
    {
      sessionId,
      participantId: { not: null },
      type: ['CREDIT', 'DEBIT', 'ADJUSTMENT', 'TRANSFER', 'REVERSAL'],
    },
    { order: 'seq' },
  );
  const results = await db.results.find({ sessionId });
  const balances = await readBalances(db, sessionId);
  const session = await db.sessions.one({ id: sessionId });
  const cfg = session?.config;

  return participants.map((p) => {
    let initial = 0;
    let received = 0;
    let withdrawn = 0;
    let adjustments = 0;
    let transfers = 0;
    for (const t of txs.filter((x) => x.participantId === p.id)) {
      const meta = t.metadata ?? {};
      const sign = t.type === 'REVERSAL' ? -1 : 1;
      const type = t.type === 'REVERSAL' ? meta.originalType : t.type;
      const m = (t.type === 'REVERSAL' ? meta.originalMetadata : meta) ?? {};
      if (type === 'CREDIT') {
        if (!initial && sign > 0) initial = t.amount;
        received += sign * t.amount;
      } else if (type === 'DEBIT') withdrawn += sign * t.amount;
      else if (type === 'ADJUSTMENT') adjustments += sign * (m.direction === 'OUT' ? -t.amount : t.amount);
      else if (type === 'TRANSFER') transfers += sign * (m.direction === 'OUT' ? -t.amount : t.amount);
    }
    const mine = results.filter((r) => r.participantId === p.id);
    const b = balances.players.get(p.id) ?? { available: 0, locked: 0 };
    return {
      participantId: p.id,
      nickname: p.nickname,
      status: p.status,
      seat: p.seat,
      initial,
      received,
      withdrawn,
      adjustments,
      transfers,
      wagered: mine.reduce((a, r) => a + r.wagered, 0),
      won: mine.reduce((a, r) => a + Math.max(0, r.net), 0),
      lost: mine.reduce((a, r) => a + Math.max(0, -r.net), 0),
      net: mine.reduce((a, r) => a + r.net, 0),
      hands: mine.length,
      handsWon: mine.filter((r) => r.net > 0).length,
      final: b.available + b.locked,
      available: b.available,
      locked: b.locked,
      finishPosition: p.finishPosition,
      prize:
        session?.gameType === 'POKER' && cfg?.mode === 'TOURNAMENT' ? prizeFor(cfg, p.finishPosition) : 0,
    };
  });
}

export async function buildSummary(db, sessionId) {
  const s = await db.sessions.one({ id: sessionId });
  if (!s) throw new Error('Sessione inesistente');
  const players = await playerTotals(db, sessionId);
  const balances = await readBalances(db, sessionId);
  const rounds = await db.sql`
    SELECT status::text AS status, COUNT(*) AS n FROM rounds WHERE session_id = ${sessionId} GROUP BY status`;
  const opsCount = await db.transactions.count({ sessionId });
  const tournament = s.gameType === 'POKER' && s.config.mode === 'TOURNAMENT';
  const ranking = [...players]
    .filter((p) => p.status !== 'REJECTED' && (p.received > 0 || p.hands > 0))
    .sort((a, b) =>
      tournament
        ? (a.finishPosition ?? 999) - (b.finishPosition ?? 999) || b.final - a.final
        : b.final + b.withdrawn - b.received - (a.final + a.withdrawn - a.received),
    )
    .map((p, i) => ({
      rank: i + 1,
      participantId: p.participantId,
      nickname: p.nickname,
      final: p.final,
      result: p.final + p.withdrawn - p.received,
      position: p.finishPosition,
      prize: p.prize,
    }));
  const integrity = await checkSessionIntegrity(db, sessionId);
  return {
    generatedAt: new Date().toISOString(),
    session: {
      id: s.id,
      code: s.code,
      table: s.name,
      dealer: s.dealerName,
      gameType: s.gameType,
      status: s.status,
      config: s.config,
      createdAt: s.createdAt,
      startedAt: s.startedAt,
      closedAt: s.closedAt,
    },
    players,
    ranking,
    totals: {
      issued: players.reduce((a, p) => a + p.received, 0),
      withdrawn: players.reduce((a, p) => a + p.withdrawn, 0),
      inPlay: players.reduce((a, p) => a + p.final, 0),
      bank: balances.bank,
      rounds: Object.fromEntries(rounds.map((r) => [r.status, r.n])),
      movements: opsCount,
    },
    integrity: { ok: integrity.length === 0, issues: integrity },
  };
}

/** Esiti delle mani di un giocatore, dalla più recente. */
export function roundResults(participantId, limit) {
  return db.sql`
    SELECT x.id, x.round_id, r.number AS round_number, x.game_type::text AS game_type, x.wagered, x.returned,
           x.net, x.outcome, x.details, x.created_at
    FROM round_results x JOIN rounds r ON r.id = x.round_id
    WHERE x.participant_id = ${participantId} ORDER BY x.created_at DESC LIMIT ${limit}`;
}

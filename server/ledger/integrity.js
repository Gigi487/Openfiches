// Controlli di integrità contabile: ogni movimento deve essere contabilizzato correttamente.
import { db } from '../db.js';

import { lockedInRound } from '../blackjack/engine.js';

export async function checkSessionIntegrity(db, sessionId) {
  const issues = [];
  const add = (check, message) => issues.push({ sessionId, check, message });

  // 1. Proiezione dei saldi = somma dei posting
  const drift = await db.sql`
    SELECT a.id, a.kind::text AS kind, a.balance, COALESCE(SUM(p.delta), 0) AS sum
    FROM accounts a LEFT JOIN ledger_postings p ON p.account_id = a.id
    WHERE a.session_id = ${sessionId}
    GROUP BY a.id HAVING a.balance <> COALESCE(SUM(p.delta), 0)`;
  for (const d of drift)
    add('PROJECTION', `Conto ${d.kind} ${d.id}: saldo ${d.balance} ≠ somma movimenti ${d.sum}`);

  // 2. Ogni transazione chiude a zero
  const unbalanced = await db.sql`
    SELECT t.id, SUM(p.delta) AS sum FROM ledger_transactions t JOIN ledger_postings p ON p.transaction_id = t.id
    WHERE t.session_id = ${sessionId} GROUP BY t.id HAVING SUM(p.delta) <> 0`;
  for (const u of unbalanced) add('DOUBLE_ENTRY', `Transazione ${u.id} non bilanciata (${u.sum})`);

  // 3. Transazioni senza movimenti
  const empty = await db.sql`
    SELECT t.id FROM ledger_transactions t LEFT JOIN ledger_postings p ON p.transaction_id = t.id
    WHERE t.session_id = ${sessionId} GROUP BY t.id HAVING COUNT(p.id) = 0`;
  for (const e of empty) add('EMPTY_TX', `Transazione ${e.id} senza movimenti`);

  // 4. Sistema chiuso: la somma di tutti i conti della sessione è zero
  const total = await db.sql`SELECT SUM(balance) AS sum FROM accounts WHERE session_id = ${sessionId}`;
  if (Number(total[0]?.sum ?? 0) !== 0)
    add('CLOSED_SYSTEM', `La somma dei conti è ${total[0]?.sum} invece di 0`);

  // 5. Fiches impegnate coerenti con la mano in corso
  const accounts = await db.accounts.find({ sessionId });
  const locked = new Map();
  let pot = 0;
  for (const a of accounts) {
    if (a.kind === 'LOCKED' && a.participantId) locked.set(a.participantId, a.balance);
    if (a.kind === 'POT') pot = a.balance;
    if (a.kind !== 'BANK' && a.balance < 0) add('NEGATIVE', `Conto ${a.kind} negativo: ${a.balance}`);
  }
  if (pot !== 0) add('POT', `Il conto piatto dovrebbe essere a zero tra una mano e l’altra (${pot})`);
  const round = await db.rounds.one({ sessionId, status: 'ACTIVE' });
  const expected = new Map();
  if (round?.gameType === 'POKER') {
    for (const s of round.state.hand.seats) expected.set(s.participantId, s.totalBet);
  } else if (round?.gameType === 'BLACKJACK') {
    for (const [pid, amt] of lockedInRound(round.state)) expected.set(pid, amt);
  }
  for (const [pid, amt] of locked) {
    const exp = expected.get(pid) ?? 0;
    if (amt !== exp) add('LOCKED', `Fiches impegnate del partecipante ${pid}: ${amt}, attese ${exp}`);
  }
  for (const [pid, exp] of expected)
    if (!locked.has(pid) && exp !== 0) add('LOCKED', `Fiches impegnate mancanti per ${pid}`);

  // 6. Storni: al massimo uno per operazione e mai uno storno di uno storno
  const badRev = await db.sql`
    SELECT r.id FROM ledger_operations r JOIN ledger_operations o ON o.id = r.reverses_id
    WHERE r.session_id = ${sessionId} AND o.reverses_id IS NOT NULL`;
  for (const b of badRev) add('REVERSAL', `Storno di uno storno: ${b.id}`);
  return issues;
}

export async function checkAllIntegrity() {
  const sessions = await db.sessions.find({});
  const issues = [];
  for (const s of sessions) issues.push(...(await checkSessionIntegrity(db, s.id)));
  return { sessions: sessions.length, issues };
}

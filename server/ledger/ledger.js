// Registro centralizzato delle fiches — partita doppia, sola aggiunta.
//
// Ogni operazione (LedgerOperation) raggruppa una o più transazioni; ogni transazione è
// composta da posting la cui somma è zero. I saldi dei conti sono aggiornati esclusivamente dal
// trigger sul posting: il codice applicativo non scrive mai direttamente un saldo.
//
// Conti per sessione:
//   AVAILABLE(p) – fiches utilizzabili dal giocatore p          (mai negativo)
//   LOCKED(p)    – fiches impegnate in puntate in corso           (mai negativo)
//   BANK         – cassa del tavolo, controparte di emissioni e pagamenti del banco
//   POT          – conto di compensazione del piatto del poker    (mai negativo, zero a mano chiusa)

import { AppError, fail } from '../lib/errors.js';

export const SYSTEM_ACTOR = {
  role: 'SYSTEM',
  name: 'Sistema',
  participantId: null,
  authId: null,
  lobbyId: null,
};

/** Operazioni manuali che il dealer può stornare direttamente. Le operazioni di gioco si annullano con i comandi di gioco. */
export const MANUAL_KINDS = ['MANUAL_CREDIT', 'MANUAL_DEBIT', 'MANUAL_ADJUSTMENT', 'MANUAL_TRANSFER'];

const keyOf = (ref) =>
  ref.kind === 'BANK' || ref.kind === 'POT' ? `HOUSE:${ref.kind}` : `${ref.participantId}:${ref.kind}`;

function assertInt(n, label) {
  if (!Number.isInteger(n)) throw new AppError('VALIDATION', `${label}: le fiches sono sempre intere`);
}

export async function lockAccounts(tx, sessionId) {
  const rows = await tx.sql`
    SELECT id, participant_id, kind::text AS kind, balance FROM accounts
    WHERE session_id = ${sessionId} ORDER BY id FOR UPDATE`;
  const map = new Map();
  for (const r of rows) map.set(r.participantId ? `${r.participantId}:${r.kind}` : `HOUSE:${r.kind}`, r);
  return map;
}

/**
 * Registra un'operazione in modo atomico. Deve essere chiamata dentro una transazione che
 * detiene il lock sulla sessione. Verifica in anticipo che nessun conto vada in negativo, così
 * l'utente riceve un messaggio chiaro; i vincoli del database restano l'ultima difesa.
 */
export async function postOperation(tx, spec, nicknames) {
  const txs = spec.transactions
    .map((t) => ({ ...t, postings: t.postings.filter((p) => p.delta !== 0) }))
    .filter((t) => t.postings.length > 0);
  if (txs.length === 0) return null;

  for (const t of txs) {
    assertInt(t.amount, 'Importo');
    if (t.amount < 0) throw new AppError('VALIDATION', 'Importo negativo non ammesso');
    let sum = 0;
    for (const p of t.postings) {
      assertInt(p.delta, 'Movimento');
      sum += p.delta;
    }
    if (sum !== 0)
      throw new AppError('INTERNAL', `Transazione non bilanciata (${t.description}): somma ${sum}`);
  }

  // Ordine di registrazione: prima le transazioni che alimentano il piatto, poi quelle che lo distribuiscono.
  const potDelta = (t) => t.postings.filter((p) => p.account.kind === 'POT').reduce((s, p) => s + p.delta, 0);
  txs.sort((a, b) => potDelta(b) - potDelta(a));

  const accounts = await lockAccounts(tx, spec.sessionId);
  const running = new Map();
  for (const [k, a] of accounts) running.set(k, a.balance);

  for (const t of txs) {
    // Dentro la transazione: prima gli accrediti, poi gli addebiti
    t.postings.sort((a, b) => b.delta - a.delta);
    for (const p of t.postings) {
      const k = keyOf(p.account);
      const acc = accounts.get(k);
      if (!acc) throw new AppError('INTERNAL', `Conto mancante: ${k}`);
      const next = (running.get(k) ?? 0) + p.delta;
      if (p.account.kind !== 'BANK' && next < 0) {
        const who = p.account.participantId ? nicknames?.get(p.account.participantId) : undefined;
        if (p.account.kind === 'AVAILABLE')
          throw fail.funds(
            who ? `Saldo disponibile insufficiente per ${who}` : 'Saldo disponibile insufficiente',
          );
        if (p.account.kind === 'LOCKED')
          throw fail.state('Le fiches impegnate non coprono questa operazione');
        throw new AppError('INTERNAL', 'Il piatto non può diventare negativo');
      }
      running.set(k, next);
    }
  }

  const op = await tx.operations.insert({
    sessionId: spec.sessionId,
    kind: spec.kind,
    actorRole: spec.actor.role,
    actorName: spec.actor.name,
    actorParticipantId: spec.actor.participantId,
    roundId: spec.roundId ?? null,
    description: spec.description,
    reason: spec.reason ?? null,
    reversesId: spec.reversesId ?? null,
  });

  for (const t of txs) {
    const created = await tx.transactions.insert({
      operationId: op.id,
      sessionId: spec.sessionId,
      participantId: t.participantId ?? null,
      type: t.type,
      amount: t.amount,
      roundId: spec.roundId ?? null,
      description: t.description,
      metadata: t.metadata ?? null,
    });
    await tx.postings.insertMany(
      t.postings.map((p) => ({
        transactionId: created.id,
        accountId: accounts.get(keyOf(p.account)).id,
        delta: p.delta,
      })),
    );
  }
  return op;
}

export async function createHouseAccounts(tx, sessionId) {
  await tx.accounts.insertMany([
    { sessionId, kind: 'BANK' },
    { sessionId, kind: 'POT' },
  ]);
}

export async function ensureParticipantAccounts(tx, sessionId, participantId) {
  const existing = await tx.accounts.find({ participantId });
  const kinds = new Set(existing.map((a) => a.kind));
  const missing = ['AVAILABLE', 'LOCKED'].filter((k) => !kinds.has(k));
  if (missing.length)
    await tx.accounts.insertMany(missing.map((kind) => ({ sessionId, participantId, kind })));
}

export async function readBalances(db, sessionId) {
  const rows = await db.accounts.find({ sessionId });
  const players = new Map();
  let bank = 0;
  let pot = 0;
  for (const r of rows) {
    if (r.kind === 'BANK') bank = r.balance;
    else if (r.kind === 'POT') pot = r.balance;
    else if (r.participantId) {
      const cur = players.get(r.participantId) ?? { available: 0, locked: 0 };
      if (r.kind === 'AVAILABLE') cur.available = r.balance;
      else cur.locked = r.balance;
      players.set(r.participantId, cur);
    }
  }
  return { players, bank, pot };
}

// ───────────────────── Movimenti elementari (costruttori di TxSpec) ─────────────────────

const AV = (participantId) => ({ participantId, kind: 'AVAILABLE' });
const LK = (participantId) => ({ participantId, kind: 'LOCKED' });
const BANK = { kind: 'BANK' };
const POT = { kind: 'POT' };

export const moves = {
  /** Credito: la cassa emette fiches al giocatore */
  credit: (pid, amount, description, metadata) => ({
    type: 'CREDIT',
    participantId: pid,
    amount,
    description,
    metadata,
    postings: [
      { account: BANK, delta: -amount },
      { account: AV(pid), delta: amount },
    ],
  }),
  /** Debito: il dealer ritira fiches disponibili */
  debit: (pid, amount, description, metadata) => ({
    type: 'DEBIT',
    participantId: pid,
    amount,
    description,
    metadata,
    postings: [
      { account: AV(pid), delta: -amount },
      { account: BANK, delta: amount },
    ],
  }),
  /** Rettifica manuale (positiva o negativa) */
  adjust: (pid, delta, description) => ({
    type: 'ADJUSTMENT',
    participantId: pid,
    amount: Math.abs(delta),
    description,
    metadata: { direction: delta >= 0 ? 'IN' : 'OUT' },
    postings: [
      { account: AV(pid), delta },
      { account: BANK, delta: -delta },
    ],
  }),
  /** Trasferimento interno controllato tra due giocatori */
  transfer: (from, to, amount, description) => [
    {
      type: 'TRANSFER',
      participantId: from,
      amount,
      description,
      metadata: { direction: 'OUT', counterpart: to },
      postings: [
        { account: AV(from), delta: -amount },
        { account: BANK, delta: amount },
      ],
    },
    {
      type: 'TRANSFER',
      participantId: to,
      amount,
      description,
      metadata: { direction: 'IN', counterpart: from },
      postings: [
        { account: BANK, delta: -amount },
        { account: AV(to), delta: amount },
      ],
    },
  ],
  /** Blocco: fiches impegnate in una puntata */
  lock: (pid, amount, description, metadata) => ({
    type: 'LOCK',
    participantId: pid,
    amount,
    description,
    metadata,
    postings: [
      { account: AV(pid), delta: -amount },
      { account: LK(pid), delta: amount },
    ],
  }),
  /** Rimborso: fiches impegnate tornano disponibili */
  refund: (pid, amount, description, metadata) => ({
    type: 'REFUND',
    participantId: pid,
    amount,
    description,
    metadata,
    postings: [
      { account: LK(pid), delta: -amount },
      { account: AV(pid), delta: amount },
    ],
  }),
  /**
   * Esito contro il banco (blackjack): la puntata impegnata viene liberata, il giocatore riceve
   * `returned` (puntata restituita + vincita), la differenza va/viene dalla cassa.
   */
  bankSettle: (pid, staked, returned, description, metadata) => {
    const net = returned - staked;
    const type = net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'REFUND';
    return {
      type,
      participantId: pid,
      amount: net === 0 ? staked : Math.abs(net),
      description,
      metadata: { ...metadata, staked, returned, net },
      postings: [
        { account: LK(pid), delta: -staked },
        { account: AV(pid), delta: returned },
        { account: BANK, delta: staked - returned },
      ],
    };
  },
  /**
   * Esito del piatto (poker): il contributo impegnato `contributed` entra nel piatto e il giocatore
   * riceve `won`. Le transazioni di tutti i giocatori di una mano chiudono il conto POT a zero.
   */
  potSettle: (pid, contributed, won, description, metadata) => {
    const net = won - contributed;
    const type = net > 0 ? 'WIN' : net < 0 ? 'LOSS' : 'REFUND';
    return {
      type,
      participantId: pid,
      amount: net === 0 ? contributed : Math.abs(net),
      description,
      metadata: { ...metadata, contributed, won, net },
      postings: [
        { account: LK(pid), delta: -contributed },
        { account: AV(pid), delta: won },
        { account: POT, delta: contributed - won },
      ],
    };
  },
};

/** Operazione con le sue transazioni, i posting e i conti movimentati (null se non è di questa sessione). */
export async function loadOperation(tx, sessionId, operationId) {
  const op = await tx.operations.one({ id: operationId, sessionId });
  if (!op) return null;
  const transactions = await tx.transactions.find({ operationId: op.id }, { order: 'seq' });
  const postings = await tx.sql`
    SELECT p.transaction_id, p.delta, a.kind::text AS kind, a.participant_id
    FROM ledger_postings p
    JOIN accounts a ON a.id = p.account_id
    JOIN ledger_transactions t ON t.id = p.transaction_id
    WHERE t.operation_id = ${op.id} ORDER BY p.id`;
  for (const t of transactions) t.postings = postings.filter((p) => p.transactionId === t.id);
  return { ...op, transactions };
}

/**
 * Storno di un'operazione: nuove transazioni con posting opposti, collegate all'originale.
 * L'indice univoco su reverses_id impedisce di stornare due volte la stessa operazione.
 */
export async function reverseOperation(tx, args, nicknames) {
  const op = await loadOperation(tx, args.sessionId, args.operationId);
  if (!op) throw fail.notFound('Operazione non trovata');
  if (op.reversesId) throw fail.state('Non è possibile stornare uno storno');
  const already = await tx.operations.one({ reversesId: op.id });
  if (already) throw fail.conflict('Operazione già stornata');

  const transactions = op.transactions.map((t) => ({
    type: 'REVERSAL',
    participantId: t.participantId,
    amount: t.amount,
    description: `Storno: ${t.description}`,
    metadata: { reversedTransactionId: t.id, originalType: t.type, originalMetadata: t.metadata ?? null },
    postings: t.postings.map((p) => ({
      account: { kind: p.kind, participantId: p.participantId },
      delta: -p.delta,
    })),
  }));

  return postOperation(
    tx,
    {
      sessionId: args.sessionId,
      kind: args.kind ?? 'REVERSAL',
      actor: args.actor,
      roundId: op.roundId,
      description: `Storno di: ${op.description}`,
      reason: args.reason,
      reversesId: op.id,
      transactions,
    },
    nicknames,
  );
}

// ───────────────────────────── Denominazioni ─────────────────────────────

/** Scompone un importo nelle denominazioni configurate (dalla più alta), per la visualizzazione. */
export function chipBreakdown(amount, denominations) {
  const values = [...new Set(denominations.map((d) => d.value))].filter((v) => v > 0).sort((a, b) => b - a);
  const out = [];
  let rest = amount;
  for (const v of values) {
    const count = Math.floor(rest / v);
    if (count > 0) {
      out.push({ value: v, count });
      rest -= count * v;
    }
  }
  if (rest > 0) out.push({ value: 1, count: rest });
  return out;
}

export function sumChips(chips, denominations) {
  const allowed = new Set(denominations.map((d) => d.value));
  let total = 0;
  for (const c of chips) {
    if (!allowed.has(c.value))
      throw new AppError('VALIDATION', `Denominazione ${c.value} non configurata per questo tavolo`);
    if (!Number.isInteger(c.count) || c.count < 0)
      throw new AppError('VALIDATION', 'Quantità di fiches non valida');
    total += c.value * c.count;
  }
  return total;
}

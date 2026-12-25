// Operazioni manuali del dealer sul registro: assegnazione, ritiro, rettifica, trasferimento, storno.

import { assertDealer, assertStatus, ACTIVE_STATUSES } from '../sessions/command.js';
import { AppError, fail } from '../lib/errors.js';
import {
  loadOperation,
  MANUAL_KINDS,
  moves,
  postOperation,
  readBalances,
  reverseOperation,
  sumChips,
} from './ledger.js';
import { inActivePokerHand } from '../poker/service.js';
import { hasBjHands } from '../blackjack/service.js';
import { addOnOpen, rebuyOpen } from '../poker/tournament.js';
import { getRuntime } from '../sessions/runtime.js';

const CREDIT_LABELS = {
  BUY_IN: 'Assegnazione fiches',
  BONUS: 'Bonus di partecipazione',
  TOPUP: 'Ricarica',
  REBUY: 'Rebuy',
  ADDON: 'Add-on',
};

async function participant(ctx, id, allowEliminated = false) {
  const p = await ctx.tx.participants.one({ id });
  if (!p || p.sessionId !== ctx.session.id) throw fail.notFound('Giocatore non trovato');
  if (p.status !== 'ACTIVE' && !(allowEliminated && p.status === 'ELIMINATED'))
    throw fail.state(`${p.nickname} non è al tavolo`);
  return p;
}

async function assertNotMidHand(ctx, participantId, nickname) {
  if (
    ctx.session.gameType === 'POKER'
      ? await inActivePokerHand(ctx, participantId)
      : await hasBjHands(ctx, participantId)
  )
    throw fail.state(`${nickname} è impegnato nella mano in corso: attendi la fine della mano`);
}

export async function creditChips(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const isTournamentKind = input.kind === 'REBUY' || input.kind === 'ADDON';
  const p = await participant(ctx, input.participantId, input.kind === 'REBUY');
  const denominations = ctx.session.denominations;
  const chips = input.chips?.filter((c) => c.count > 0);
  const amount = chips?.length ? sumChips(chips, denominations) : input.amount;
  if (!amount || amount <= 0)
    throw new AppError('VALIDATION', 'Indica un importo o una combinazione di fiches');
  if (chips?.length && input.amount && input.amount !== amount)
    throw new AppError('VALIDATION', 'Importo e combinazione di fiches non coincidono');

  const cfg = ctx.session.config;
  const tournament = ctx.session.gameType === 'POKER' && cfg.mode === 'TOURNAMENT';
  const runtime = getRuntime(ctx.session.runtime);
  if (ctx.session.gameType === 'POKER' && cfg.mode === 'CASH' && input.kind === 'BUY_IN') {
    if (cfg.buyInMin > 0 && amount < cfg.buyInMin)
      throw fail.illegal(`Buy-in minimo: ${cfg.buyInMin} fiches`);
    if (cfg.buyInMax > 0 && amount > cfg.buyInMax)
      throw fail.illegal(`Buy-in massimo: ${cfg.buyInMax} fiches`);
  }
  if (isTournamentKind && !tournament) throw fail.state('Rebuy e add-on sono previsti solo nei tornei');
  if (tournament && !isTournamentKind && input.kind !== 'BONUS')
    throw fail.state('In torneo lo stack iniziale è automatico: usa rebuy, add-on o una rettifica motivata');
  const data = {};
  if (input.kind === 'REBUY') {
    if (!rebuyOpen(cfg, runtime, ctx.now)) throw fail.state('Il periodo di rebuy è chiuso');
    if (p.rebuys >= cfg.rebuy.maxPerPlayer) throw fail.state(`${p.nickname} ha già usato tutti i rebuy`);
    const b = (await readBalances(ctx.tx, ctx.session.id)).players.get(p.id);
    if ((b?.available ?? 0) + (b?.locked ?? 0) > cfg.startingStack)
      throw fail.state('Il rebuy è consentito solo con uno stack non superiore a quello iniziale');
    if (amount !== cfg.rebuy.amount) throw fail.illegal(`Il rebuy vale ${cfg.rebuy.amount} fiches`);
    data.rebuys = p.rebuys + 1;
    if (p.status === 'ELIMINATED') {
      data.status = 'ACTIVE';
      data.finishPosition = null;
    }
  }
  if (input.kind === 'ADDON') {
    if (!addOnOpen(cfg, runtime, ctx.now))
      throw fail.state(`L’add-on è disponibile al livello ${cfg.addOn.atLevel}`);
    if (p.addOns >= 1) throw fail.state(`${p.nickname} ha già fatto l’add-on`);
    if (amount !== cfg.addOn.amount) throw fail.illegal(`L’add-on vale ${cfg.addOn.amount} fiches`);
    data.addOns = p.addOns + 1;
  }
  const label = CREDIT_LABELS[input.kind];
  const description = input.reason ? `${label} — ${input.reason}` : label;
  const op = await postOperation(ctx.tx, {
    sessionId: ctx.session.id,
    kind: 'MANUAL_CREDIT',
    actor: ctx.actor,
    description,
    reason: input.reason ?? null,
    transactions: [moves.credit(p.id, amount, description, { kind: input.kind, chips: chips ?? null })],
  });
  if (Object.keys(data).length) await ctx.tx.participants.update({ id: p.id }, data);
  if (data.status === 'ACTIVE' && p.seat === null) {
    const seats = new Set(
      (await ctx.tx.participants.find({ sessionId: ctx.session.id, status: 'ACTIVE' })).map((x) => x.seat),
    );
    for (let i = 1; i <= cfg.maxPlayers; i++)
      if (!seats.has(i)) {
        await ctx.tx.participants.update({ id: p.id }, { seat: i });
        break;
      }
  }
  await ctx.audit('CHIPS_CREDIT', { nickname: p.nickname, amount, kind: input.kind });
  ctx.notify(
    { participantId: p.id },
    { kind: 'CHIPS_ASSIGNED', title: `Ricevi ${amount} fiches`, message: label, tone: 'positive' },
  );
  return { operationId: op.id, amount };
}

/**
 * Stesse fiches a tutti i giocatori al tavolo, con un solo comando: o le ricevono tutti o nessuno.
 * Ogni giocatore ha la sua operazione nel registro, così un'assegnazione sbagliata si storna da sola.
 */
export async function creditAll(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const players = await ctx.tx.participants.find(
    { sessionId: ctx.session.id, status: 'ACTIVE' },
    { order: ['seat', 'joinedAt'] },
  );
  if (!players.length) throw fail.state('Non c’è ancora nessun giocatore al tavolo');
  let amount;
  for (const p of players) ({ amount } = await creditChips(ctx, { ...input, participantId: p.id }));
  return { players: players.length, amount };
}

export async function debitChips(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const p = await participant(ctx, input.participantId);
  await assertNotMidHand(ctx, p.id, p.nickname);
  const nick = await ctx.nicknames();
  const op = await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'MANUAL_DEBIT',
      actor: ctx.actor,
      description: `Ritiro fiches — ${input.reason}`,
      reason: input.reason,
      transactions: [moves.debit(p.id, input.amount, `Ritiro fiches — ${input.reason}`)],
    },
    nick,
  );
  await ctx.audit('CHIPS_DEBIT', { nickname: p.nickname, amount: input.amount, reason: input.reason });
  ctx.notify(
    { participantId: p.id },
    {
      kind: 'BALANCE_CHANGED',
      title: `Il dealer ha ritirato ${input.amount} fiches`,
      message: input.reason,
      tone: 'warning',
    },
  );
  return { operationId: op.id };
}

export async function adjustBalance(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  if (!Number.isInteger(input.delta) || input.delta === 0)
    throw new AppError('VALIDATION', 'La rettifica deve essere un numero intero diverso da zero');
  const p = await participant(ctx, input.participantId);
  if (input.delta < 0) await assertNotMidHand(ctx, p.id, p.nickname);
  const nick = await ctx.nicknames();
  const op = await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'MANUAL_ADJUSTMENT',
      actor: ctx.actor,
      description: `Rettifica ${input.delta > 0 ? '+' : ''}${input.delta} — ${input.reason}`,
      reason: input.reason,
      transactions: [moves.adjust(p.id, input.delta, `Rettifica — ${input.reason}`)],
    },
    nick,
  );
  await ctx.audit('CHIPS_ADJUST', { nickname: p.nickname, delta: input.delta, reason: input.reason });
  ctx.notify(
    { participantId: p.id },
    {
      kind: 'BALANCE_CHANGED',
      title: `Saldo rettificato: ${input.delta > 0 ? '+' : ''}${input.delta}`,
      message: input.reason,
      tone: 'warning',
    },
  );
  return { operationId: op.id };
}

export async function transferChips(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  if (input.fromId === input.toId) throw new AppError('VALIDATION', 'Scegli due giocatori diversi');
  const from = await participant(ctx, input.fromId);
  const to = await participant(ctx, input.toId);
  await assertNotMidHand(ctx, from.id, from.nickname);
  const nick = await ctx.nicknames();
  const op = await postOperation(
    ctx.tx,
    {
      sessionId: ctx.session.id,
      kind: 'MANUAL_TRANSFER',
      actor: ctx.actor,
      description: `Trasferimento ${from.nickname} → ${to.nickname} — ${input.reason}`,
      reason: input.reason,
      transactions: moves.transfer(
        from.id,
        to.id,
        input.amount,
        `Trasferimento ${from.nickname} → ${to.nickname} — ${input.reason}`,
      ),
    },
    nick,
  );
  await ctx.audit('CHIPS_TRANSFER', {
    from: from.nickname,
    to: to.nickname,
    amount: input.amount,
    reason: input.reason,
  });
  ctx.notify(
    { participantId: from.id },
    {
      kind: 'BALANCE_CHANGED',
      title: `Trasferite ${input.amount} fiches a ${to.nickname}`,
      message: input.reason,
      tone: 'warning',
    },
  );
  ctx.notify(
    { participantId: to.id },
    {
      kind: 'CHIPS_ASSIGNED',
      title: `Ricevi ${input.amount} fiches da ${from.nickname}`,
      message: input.reason,
      tone: 'positive',
    },
  );
  return { operationId: op.id };
}

/** Storno di un'operazione manuale. Le operazioni di gioco si correggono con i comandi di gioco. */
export async function reverseManual(ctx, input) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const op = await loadOperation(ctx.tx, ctx.session.id, input.operationId);
  if (!op) throw fail.notFound('Operazione non trovata');
  if (!MANUAL_KINDS.includes(op.kind))
    throw fail.state(
      'Questa operazione di gioco si annulla dal pannello della mano (annulla azione, annulla mano o annulla esito)',
    );
  for (const t of op.transactions) {
    if (!t.participantId) continue;
    const p = await ctx.tx.participants.one({ id: t.participantId });
    if (
      p &&
      (await (ctx.session.gameType === 'POKER' ? inActivePokerHand(ctx, p.id) : hasBjHands(ctx, p.id))) &&
      t.type !== 'DEBIT'
    )
      throw fail.state(`${p.nickname} è impegnato nella mano in corso: attendi la fine della mano`);
  }
  const nick = await ctx.nicknames();
  const rev = await reverseOperation(
    ctx.tx,
    { sessionId: ctx.session.id, operationId: op.id, actor: ctx.actor, reason: input.reason },
    nick,
  );
  // Un rebuy stornato non conta più nel limite
  const meta = op.transactions[0]?.metadata;
  if (meta?.kind === 'REBUY' && op.transactions[0].participantId)
    await ctx.tx.participants.update({ id: op.transactions[0].participantId }, { rebuys: { inc: -1 } });
  if (meta?.kind === 'ADDON' && op.transactions[0].participantId)
    await ctx.tx.participants.update({ id: op.transactions[0].participantId }, { addOns: { inc: -1 } });
  for (const t of op.transactions)
    if (t.participantId)
      ctx.notify(
        { participantId: t.participantId },
        {
          kind: 'BALANCE_CHANGED',
          title: 'Operazione stornata dal dealer',
          message: `${t.description} · ${input.reason}`,
          tone: 'warning',
        },
      );
  await ctx.audit('LEDGER_REVERSE', { operationId: op.id, reason: input.reason });
  return { operationId: rev.id };
}

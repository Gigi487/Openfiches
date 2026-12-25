// Ciclo di vita delle sessioni, accesso dei giocatori e gestione dei partecipanti.

import { db } from '../db.js';
import { fail, mapDbError, violatedConstraint, AppError } from '../lib/errors.js';
import { sessionCode } from '../lib/crypto.js';
import {
  createHouseAccounts,
  ensureParticipantAccounts,
  moves,
  postOperation,
  readBalances,
} from '../ledger/ledger.js';
import { assertDealer, assertStatus, ACTIVE_STATUSES, runCommand } from './command.js';
import { DEFAULT_DENOMINATIONS, validateConfig, denominationsSchema } from './configs.js';
import { getRuntime, startClock, stopClock } from './runtime.js';
import { newDeviceToken } from '../auth/auth.js';
import { pokerParticipantLeaving, voidPokerRound } from '../poker/service.js';
import { assignFinalPositions } from '../poker/tournament.js';
import {
  bjParticipantLeaving,
  discardEmptyRound,
  ensureBettingOpen,
  hasBjHands,
  voidBjRound,
} from '../blackjack/service.js';

import { parse } from '../lib/validation.js';
import { realtimeHooks } from '../realtime/hooks.js';
import { buildSummary } from '../stats/summary.js';

export const nicknameKey = (n) => n.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Crea una lobby: tavolo, regole e fiches in un colpo solo. Il codice è unico (vincolo del database).
 * Il dispositivo che la crea ne diventa l'unico dealer (vedi routes/lobby.js).
 */
export async function createSession(input) {
  const cfg = validateConfig(input.gameType, input.config);
  const denominations =
    input.denominations !== undefined
      ? parse(denominationsSchema, input.denominations)
      : DEFAULT_DENOMINATIONS;
  const isPrivate = input.isPrivate ?? false;
  const open = input.open ?? true;
  const attempts = input.code ? 1 : 5;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const s = await tx.sessions.insert({
          code: input.code ?? sessionCode(),
          name: input.name.trim(),
          dealerName: input.dealerName?.trim() || 'Dealer',
          gameType: input.gameType,
          status: open ? 'WAITING' : 'DRAFT',
          config: cfg,
          denominations: denominations,
          isPrivate,
          requireApproval: isPrivate ? true : (input.requireApproval ?? false),
        });
        await createHouseAccounts(tx, s.id);
        await tx.audit.insert({
          sessionId: s.id,
          actorName: s.dealerName,
          action: 'SESSION_CREATE',
          details: { name: s.name, gameType: s.gameType, open },
        });
        return s;
      });
    } catch (e) {
      if (violatedConstraint(e) === 'game_sessions_code_key') {
        if (input.code)
          throw fail.conflict(`Il codice ${input.code} è già usato da un’altra lobby: scegline un altro`);
        continue; // codice generato già esistente: riprova
      }
      const mapped = mapDbError(e);
      throw mapped ?? e;
    }
  }
  throw new AppError('INTERNAL', 'Impossibile generare un codice di lobby univoco');
}

/** Codice libero da proporre nel modulo di creazione. */
export async function suggestCode() {
  for (let i = 0; i < 10; i++) {
    const code = sessionCode();
    if (!(await db.sessions.one({ code }))) return code;
  }
  throw new AppError('INTERNAL', 'Impossibile generare un codice di lobby univoco');
}

export async function updateSettings(ctx, input) {
  assertDealer(ctx);
  const s = ctx.session;
  assertStatus(s, ACTIVE_STATUSES);
  if (input.config !== undefined || input.denominations !== undefined) {
    const active = await ctx.tx.rounds.one({ sessionId: s.id, status: 'ACTIVE' });
    if (!(s.status === 'DRAFT' || s.status === 'WAITING' || (s.status === 'PAUSED' && !active)))
      throw fail.state(
        'Le regole si modificano prima dell’avvio, oppure a tavolo sospeso e senza mani in corso',
      );
  }
  const data = {};
  if (input.name !== undefined) data.name = input.name.trim();
  if (input.dealerName !== undefined) data.dealerName = input.dealerName.trim() || 'Dealer';
  if (input.config !== undefined) {
    const merged = { ...s.config, ...input.config };
    const cfg = validateConfig(s.gameType, merged);
    if (s.status !== 'DRAFT' && s.status !== 'WAITING' && cfg.mode !== s.config.mode)
      throw fail.state('La modalità cash/torneo non può cambiare dopo l’avvio');
    data.config = cfg;
  }
  if (input.denominations !== undefined) data.denominations = parse(denominationsSchema, input.denominations);
  if (input.isPrivate !== undefined) data.isPrivate = input.isPrivate;
  if (input.requireApproval !== undefined) data.requireApproval = input.requireApproval;
  if (data.isPrivate === true || (data.isPrivate === undefined && s.isPrivate)) data.requireApproval = true;
  await ctx.tx.sessions.update({ id: s.id }, data);
  await ctx.audit('SESSION_SETTINGS', { changed: Object.keys(data) });
  if (data.config)
    ctx.notify('all', {
      kind: 'INFO',
      title: 'Il dealer ha aggiornato le regole del tavolo',
      tone: 'neutral',
    });
}

export async function transition(ctx, action) {
  assertDealer(ctx);
  const s = ctx.session;
  const rt = getRuntime(s.runtime);
  const cfg = s.config;
  const tournament = s.gameType === 'POKER' && cfg.mode === 'TOURNAMENT';
  const data = {};
  switch (action) {
    case 'open':
      assertStatus(s, ['DRAFT'], 'Il tavolo è già aperto');
      data.status = 'WAITING';
      ctx.notify('all', { kind: 'INFO', title: 'Tavolo aperto', tone: 'neutral' });
      break;
    case 'start':
      assertStatus(s, ['DRAFT', 'WAITING'], 'La sessione è già iniziata');
      data.status = 'RUNNING';
      data.startedAt = ctx.now;
      if (tournament) rt.clock = startClock(rt.clock, ctx.now);
      data.runtime = rt;
      ctx.notify('all', {
        kind: 'INFO',
        title: 'Si gioca!',
        message: 'La sessione è iniziata',
        tone: 'positive',
      });
      break;
    case 'pause': {
      assertStatus(s, ['RUNNING'], 'Il tavolo non è in gioco');
      data.status = 'PAUSED';
      data.pausedAt = ctx.now;
      if (tournament) rt.clock = stopClock(rt.clock, cfg.blindLevels, ctx.now);
      data.runtime = rt;
      ctx.notify('all', {
        kind: 'TABLE_PAUSED',
        title: 'Tavolo sospeso',
        message: 'Le operazioni riprenderanno appena il dealer riapre il tavolo',
        tone: 'warning',
      });
      break;
    }
    case 'resume': {
      assertStatus(s, ['PAUSED'], 'Il tavolo non è sospeso');
      data.status = 'RUNNING';
      data.pausedAt = null;
      if (tournament && !rt.clock?.finished) rt.clock = startClock(rt.clock, ctx.now);
      data.runtime = rt;
      // Il tempo per agire riparte dal momento della ripresa
      const round = await ctx.tx.rounds.one({ sessionId: s.id, status: 'ACTIVE' });
      if (round?.gameType === 'POKER') {
        const st = round.state;
        if (st.hand.toAct !== null && st.hand.moveTimeSeconds > 0) {
          st.hand.turnDeadline = new Date(ctx.now.getTime() + st.hand.moveTimeSeconds * 1000).toISOString();
          await ctx.tx.rounds.update({ id: round.id }, { state: st });
        }
      }
      ctx.notify('all', { kind: 'TABLE_RESUMED', title: 'Il gioco riprende', tone: 'positive' });
      ctx.touchTimers();
      break;
    }
    case 'archive':
      assertStatus(s, ['CLOSED'], 'Solo una sessione conclusa può essere archiviata');
      data.status = 'ARCHIVED';
      data.archivedAt = ctx.now;
      break;
  }
  await ctx.tx.sessions.update({ id: s.id }, data);
  await ctx.audit(`SESSION_${action.toUpperCase()}`);
  if (s.gameType === 'BLACKJACK') {
    // A tavolo in corso le puntate si aprono da sole; sospendendo, una mano senza puntate non serve più
    if (action === 'start' || action === 'resume') await ensureBettingOpen(ctx);
    if (action === 'pause') await discardEmptyRound(ctx);
  }
  if (action === 'pause') ctx.touchTimers();
  return { status: data.status };
}

/**
 * Chiusura: una mano in corso viene annullata (puntate rimborsate) solo con conferma esplicita;
 * i saldi finali vengono fotografati nel riepilogo e da quel momento nessuno può più operare.
 */
export async function closeSession(ctx, opts) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES, 'La sessione è già conclusa');
  if (ctx.session.gameType === 'BLACKJACK') await discardEmptyRound(ctx);
  const round = await ctx.tx.rounds.one({ sessionId: ctx.session.id, status: 'ACTIVE' });
  if (round) {
    if (!opts.force)
      throw new AppError(
        'CONFLICT',
        'C’è una mano in corso. Concludila, oppure conferma la chiusura: la mano verrà annullata e le puntate restituite.',
        { activeRound: round.number },
      );
    const reason = opts.reason ?? 'Chiusura della sessione durante la mano';
    if (round.gameType === 'POKER') await voidPokerRound(ctx, round, round.state, reason);
    else await voidBjRound(ctx, round, round.state, reason);
  }
  // Richieste in sospeso: non più valide
  await ctx.tx.participants.update({ sessionId: ctx.session.id, status: 'PENDING' }, { status: 'REJECTED' });
  await ctx.tx.sql`
    UPDATE auth_sessions SET status = 'REVOKED', revoked_at = ${ctx.now}, revoke_reason = 'Sessione conclusa'
    WHERE status = 'PENDING' AND participant_id IN (SELECT id FROM participants WHERE session_id = ${ctx.session.id})`;
  const rt = getRuntime(ctx.session.runtime);
  if (rt.clock) rt.clock = stopClock(rt.clock, ctx.session.config.blindLevels ?? [], ctx.now);
  await ctx.tx.sessions.update({ id: ctx.session.id }, { status: 'CLOSED', closedAt: ctx.now, runtime: rt });
  await assignFinalPositions(ctx);
  const summary = await buildSummary(ctx.tx, ctx.session.id);
  await ctx.tx.sessions.update({ id: ctx.session.id }, { summary: summary });
  await ctx.audit('SESSION_CLOSE', { forced: !!round });
  ctx.notify('all', {
    kind: 'SESSION_CLOSED',
    title: 'Sessione conclusa',
    message: 'Puoi consultare il riepilogo finale',
    tone: 'neutral',
  });
  ctx.touchTimers();
  return { summary };
}

// ───────────────────────────── Partecipanti ─────────────────────────────

async function nextFreeSeat(ctx) {
  const max = ctx.session.config.maxPlayers;
  const taken = new Set(
    (
      await ctx.tx.participants.find({
        sessionId: ctx.session.id,
        status: ['ACTIVE', 'PENDING'],
        seat: { not: null },
      })
    ).map((p) => p.seat),
  );
  for (let i = 1; i <= max; i++) if (!taken.has(i)) return i;
  return null;
}

async function activeCount(ctx) {
  return ctx.tx.participants.count({ sessionId: ctx.session.id, status: 'ACTIVE' });
}

/** Attiva un partecipante: posto, conti e (in torneo) stack iniziale, una sola volta. */
async function activate(ctx, p) {
  const max = ctx.session.config.maxPlayers;
  if ((await activeCount(ctx)) >= max) throw fail.state(`Tavolo al completo (${max} posti)`);
  const seat = p.seat ?? (await nextFreeSeat(ctx));
  await ctx.tx.participants.update(
    { id: p.id },
    { status: 'ACTIVE', seat, approvedAt: ctx.now, leftAt: null },
  );
  await ensureParticipantAccounts(ctx.tx, ctx.session.id, p.id);
  const cfg = ctx.session.config;
  if (ctx.session.gameType === 'POKER' && cfg.mode === 'TOURNAMENT') {
    const already = await ctx.tx.transactions.count({ participantId: p.id, type: 'CREDIT' });
    if (!already) {
      await postOperation(ctx.tx, {
        sessionId: ctx.session.id,
        kind: 'MANUAL_CREDIT',
        actor: ctx.actor,
        description: 'Stack iniziale del torneo',
        transactions: [
          moves.credit(p.id, cfg.startingStack, 'Stack iniziale del torneo', { kind: 'STARTING' }),
        ],
      });
      ctx.notify(
        { participantId: p.id },
        {
          kind: 'CHIPS_ASSIGNED',
          title: `Ricevi ${cfg.startingStack} fiches`,
          message: 'Stack iniziale del torneo',
          tone: 'positive',
        },
      );
    }
  }
}

export async function joinSession(input) {
  const session = await db.sessions.one({ code: input.code.trim().toUpperCase() });
  if (!session) throw fail.notFound('Nessuna lobby con questo codice');
  if (session.status === 'DRAFT') throw fail.state('La lobby non è ancora aperta: attendi il dealer');
  if (session.status === 'CLOSED' || session.status === 'ARCHIVED')
    throw fail.state('Questa lobby è conclusa');
  const device = newDeviceToken();
  const actor = {
    role: 'PLAYER',
    name: input.nickname.trim(),
    participantId: null,
    authId: null,
    lobbyId: null,
  };

  return runCommand({ sessionId: session.id, actor, route: 'join', ip: input.ip }, async (ctx) => {
    const key = nicknameKey(input.nickname);
    let p = await ctx.tx.participants.one({ sessionId: session.id, nicknameKey: key });
    let deviceStatus = 'ACTIVE';
    let message = '';
    const needsApproval = ctx.session.isPrivate || ctx.session.requireApproval;

    if (p) {
      if (p.status === 'REMOVED' || p.status === 'REJECTED')
        throw fail.forbidden('Non puoi rientrare in questa sessione: rivolgiti al dealer');
      // Stesso dispositivo già associato a questo giocatore: nessun nuovo accesso, nessuna duplicazione
      if (input.currentDevice && input.currentDevice.participantId === p.id && p.status !== 'LEFT') {
        return {
          token: null,
          participantId: p.id,
          sessionId: session.id,
          participantStatus: p.status,
          deviceStatus: input.currentDevice.status,
          message: 'Sei già collegato a questo tavolo da questo dispositivo.',
        };
      }
      const otherDevices = await ctx.tx.authSessions.count({
        participantId: p.id,
        status: ['ACTIVE', 'PENDING'],
        ...(input.currentDevice ? { id: { not: input.currentDevice.authSessionId } } : {}),
      });
      if (p.status === 'LEFT' && otherDevices === 0) {
        // Rientro di chi era uscito: nessun dispositivo attivo da proteggere
        if (needsApproval) {
          await ctx.tx.participants.update({ id: p.id }, { status: 'PENDING', leftAt: null });
          message = 'Bentornato! Il dealer deve approvare il tuo rientro.';
          ctx.notify('dealer', { kind: 'INFO', title: `${p.nickname} chiede di rientrare`, tone: 'warning' });
        } else {
          await activate(ctx, p);
          message = 'Bentornato al tavolo.';
        }
      } else {
        // Il nickname è già al tavolo con un altro dispositivo: senza account non c'è modo
        // di provare chi sia, quindi decide il dealer (che vede chi ha il telefono in mano).
        deviceStatus = 'PENDING';
        message = 'Questo nome è già al tavolo. Il dealer deve autorizzare il nuovo dispositivo.';
        ctx.notify('dealer', {
          kind: 'INFO',
          title: `Richiesta di accesso per ${p.nickname}`,
          message: 'Nuovo dispositivo da autorizzare',
          tone: 'warning',
        });
      }
    } else {
      const max = ctx.session.config.maxPlayers;
      const occupying = await ctx.tx.participants.count({
        sessionId: session.id,
        status: ['ACTIVE', 'PENDING'],
      });
      if (occupying >= max) throw fail.state(`Tavolo al completo (${max} posti)`);
      p = await ctx.tx.participants.insert({
        sessionId: session.id,
        nickname: input.nickname.trim(),
        nicknameKey: key,
        status: 'PENDING',
        seat: null,
      });
      await ensureParticipantAccounts(ctx.tx, session.id, p.id);
      if (needsApproval) {
        message = 'Richiesta inviata: il dealer deve approvare il tuo ingresso.';
        ctx.notify('dealer', { kind: 'INFO', title: `${p.nickname} chiede di entrare`, tone: 'warning' });
      } else {
        await activate(ctx, p);
        message = 'Sei al tavolo!';
      }
    }
    await ctx.tx.authSessions.insert({
      tokenHash: device.tokenHash,
      kind: 'DEVICE',
      status: deviceStatus,
      participantId: p.id,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      expiresAt: device.expiresAt,
    });
    await ctx.audit('PLAYER_JOIN', { nickname: p.nickname, deviceStatus });
    const fresh = await ctx.tx.participants.one({ id: p.id });
    return {
      token: device.token,
      participantId: p.id,
      sessionId: session.id,
      participantStatus: fresh.status,
      deviceStatus,
      message,
    };
  });
}

function revokeSockets(ids, reason) {
  if (ids.length) realtimeHooks.revoke(ids, reason);
}

async function loadParticipant(ctx, id) {
  const p = await ctx.tx.participants.one({ id });
  if (!p || p.sessionId !== ctx.session.id) throw fail.notFound('Giocatore non trovato');
  return p;
}

export async function approveParticipant(ctx, participantId) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const p = await loadParticipant(ctx, participantId);
  if (p.status !== 'PENDING') throw fail.state('Il giocatore non è in attesa di approvazione');
  await activate(ctx, p);
  await ctx.audit('PLAYER_APPROVE', { nickname: p.nickname });
  ctx.notify(
    { participantId },
    {
      kind: 'APPROVED',
      title: 'Sei al tavolo!',
      message: 'Il dealer ha approvato il tuo ingresso',
      tone: 'positive',
    },
  );
}

export async function rejectParticipant(ctx, participantId) {
  assertDealer(ctx);
  const p = await loadParticipant(ctx, participantId);
  if (p.status !== 'PENDING') throw fail.state('Il giocatore non è in attesa di approvazione');
  const bal = (await readBalances(ctx.tx, ctx.session.id)).players.get(p.id);
  if ((bal?.available ?? 0) + (bal?.locked ?? 0) > 0)
    throw fail.state('Il giocatore ha ancora fiches: usa “Rimuovi”');
  await ctx.tx.participants.update({ id: p.id }, { status: 'REJECTED', seat: null });
  const devices = await ctx.tx.authSessions.find({ participantId: p.id, status: { not: 'REVOKED' } });
  await ctx.tx.authSessions.update(
    { participantId: p.id, status: { not: 'REVOKED' } },
    { status: 'REVOKED', revokedAt: ctx.now, revokeReason: 'Ingresso rifiutato' },
  );
  ctx.notify({ participantId }, { kind: 'REJECTED', title: 'Ingresso non approvato', tone: 'negative' });
  ctx.after(() =>
    revokeSockets(
      devices.map((d) => d.id),
      'Il dealer non ha approvato l’ingresso',
    ),
  );
  await ctx.audit('PLAYER_REJECT', { nickname: p.nickname });
}

export async function decideDevice(ctx, authSessionId, approve) {
  assertDealer(ctx);
  const dev = await ctx.tx.authSessions.one({ id: authSessionId });
  const p = dev?.participantId ? await ctx.tx.participants.one({ id: dev.participantId }) : null;
  if (!p || p.sessionId !== ctx.session.id || dev.status !== 'PENDING')
    throw fail.notFound('Richiesta non trovata');
  if (approve) {
    const others = await ctx.tx.authSessions.find({ participantId: dev.participantId, status: 'ACTIVE' });
    await ctx.tx.authSessions.update(
      { participantId: dev.participantId, status: 'ACTIVE' },
      { status: 'REVOKED', revokedAt: ctx.now, revokeReason: 'Sostituito da un nuovo dispositivo' },
    );
    await ctx.tx.authSessions.update({ id: dev.id }, { status: 'ACTIVE' });
    if (p.status === 'LEFT') await activate(ctx, p);
    ctx.after(() =>
      revokeSockets(
        others.map((o) => o.id),
        'Il tuo account è stato collegato a un altro dispositivo',
      ),
    );
    ctx.after(() => realtimeHooks.refresh([dev.id]));
    ctx.notify(
      { participantId: p.id },
      { kind: 'APPROVED', title: 'Dispositivo autorizzato', tone: 'positive' },
    );
  } else {
    await ctx.tx.authSessions.update(
      { id: dev.id },
      { status: 'REVOKED', revokedAt: ctx.now, revokeReason: 'Rifiutato dal dealer' },
    );
    ctx.after(() => revokeSockets([dev.id], 'Il dealer non ha autorizzato questo dispositivo'));
  }
  await ctx.audit(approve ? 'DEVICE_APPROVE' : 'DEVICE_REJECT', { participant: p.nickname });
}

async function detach(ctx, p, status, reason) {
  if (ctx.session.gameType === 'POKER') await pokerParticipantLeaving(ctx, p.id);
  else await bjParticipantLeaving(ctx, p.id);
  await ctx.tx.participants.update({ id: p.id }, { status, seat: null, leftAt: ctx.now });
  const devices = await ctx.tx.authSessions.find({ participantId: p.id, status: { not: 'REVOKED' } });
  if (status === 'REMOVED') {
    await ctx.tx.authSessions.update(
      { participantId: p.id, status: { not: 'REVOKED' } },
      { status: 'REVOKED', revokedAt: ctx.now, revokeReason: reason },
    );
    ctx.after(() =>
      revokeSockets(
        devices.map((d) => d.id),
        'Sei stato rimosso dal tavolo',
      ),
    );
  }
}

export async function removeParticipant(ctx, participantId, reason) {
  assertDealer(ctx);
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const p = await loadParticipant(ctx, participantId);
  if (!['ACTIVE', 'PENDING', 'ELIMINATED', 'LEFT'].includes(p.status))
    throw fail.state('Il giocatore non è al tavolo');
  ctx.notify(
    { participantId },
    { kind: 'REMOVED', title: 'Sei stato rimosso dal tavolo', message: reason, tone: 'negative' },
  );
  await detach(ctx, p, 'REMOVED', reason);
  await ctx.audit('PLAYER_REMOVE', { nickname: p.nickname, reason });
}

export async function leaveSession(ctx, participantId) {
  assertStatus(ctx.session, ACTIVE_STATUSES);
  const p = await loadParticipant(ctx, participantId);
  if (p.status === 'LEFT') return;
  await detach(ctx, p, 'LEFT', 'Uscito dal tavolo');
  ctx.notify('dealer', { kind: 'INFO', title: `${p.nickname} ha lasciato il tavolo`, tone: 'neutral' });
  await ctx.audit('PLAYER_LEAVE', { nickname: p.nickname });
}

export async function setSittingOut(ctx, participantId, value) {
  const p = await loadParticipant(ctx, participantId);
  if (p.status !== 'ACTIVE') throw fail.state('Il giocatore non è al tavolo');
  await ctx.tx.participants.update({ id: p.id }, { sittingOut: value });
  await ctx.audit(value ? 'PLAYER_SIT_OUT' : 'PLAYER_SIT_IN', { nickname: p.nickname });
}

export async function setSeat(ctx, participantId, seat) {
  assertDealer(ctx);
  const p = await loadParticipant(ctx, participantId);
  if (p.status !== 'ACTIVE') throw fail.state('Il giocatore non è al tavolo');
  const max = ctx.session.config.maxPlayers;
  if (!Number.isInteger(seat) || seat < 1 || seat > max)
    throw new AppError('VALIDATION', `Posto da 1 a ${max}`);
  // Nel blackjack c'è sempre una mano aperta: conta solo se il giocatore ha già puntato
  const busy =
    ctx.session.gameType === 'BLACKJACK'
      ? await hasBjHands(ctx, p.id)
      : await ctx.tx.rounds.one({ sessionId: ctx.session.id, status: 'ACTIVE' });
  if (busy) throw fail.state('Cambia posto tra una mano e l’altra');
  await ctx.tx.participants.update({ id: p.id }, { seat });
  await ctx.audit('PLAYER_SEAT', { nickname: p.nickname, seat });
}

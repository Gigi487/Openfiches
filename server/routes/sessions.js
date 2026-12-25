// API del dealer di una lobby: partecipanti, registro fiches, poker e blackjack.
// Ogni rotta richiede che sia il dispositivo che ha creato la lobby.
// Nota: qui non c'è nessun modo di giocare al posto di un giocatore. Le sue scelte stanno solo in play.js.
import { requireLobbyDealer } from '../auth/auth.js';
import * as BJ from '../blackjack/service.js';
import { db } from '../db.js';
import { checkSessionIntegrity } from '../ledger/integrity.js';
import * as L from '../ledger/operations.js';
import { fail } from '../lib/errors.js';
import { createRouter } from '../lib/http.js';
import {
  amount,
  any,
  bool,
  def,
  dict,
  int,
  list,
  lobbyName,
  nullable,
  num,
  obj,
  oneOf,
  opt,
  parse,
  queryInt,
  reason,
  str,
  uuid,
} from '../lib/validation.js';
import * as PK from '../poker/service.js';
import { connectedSet } from '../realtime/hub.js';
import { buildViews, ledgerEntries } from '../realtime/views.js';
import * as S from '../sessions/service.js';
import { buildSummary, playerTotals, roundResults } from '../stats/summary.js';
import { dealerCmd, dealerSession, TX_TYPES } from './helpers.js';

export const sessionsRouter = createRouter(requireLobbyDealer);

/**
 * Comando del dealer: POST /:id/<path>. Il corpo viene validato prima di eseguirlo.
 * `run(ctx, corpo, parametri)` restituisce la risposta (niente = { ok: true }).
 */
function command(path, name, schema, run) {
  sessionsRouter.post(`/:id/${path}`, async (req) => {
    const body = schema ? parse(schema, req.body) : {};
    return dealerCmd(req, name, (ctx) => run(ctx, body, req.params));
  });
}
const silent = (fn) => async (ctx, body, params) => void (await fn(ctx, body, params));
const withReason = obj({ reason });

// ───────────────────────────── Lobby ─────────────────────────────

sessionsRouter.get('/:id', async (req) => {
  const s = await dealerSession(req, req.params.id);
  return (await buildViews(s.id, connectedSet(s.id))).dealer;
});

const settings = obj({
  name: opt(lobbyName),
  dealerName: opt(str({ max: 30 })),
  config: opt(dict()),
  denominations: opt(list(any)),
  isPrivate: opt(bool),
  requireApproval: opt(bool),
});
sessionsRouter.patch('/:id/settings', async (req) => {
  const body = parse(settings, req.body);
  await dealerCmd(req, 'session.settings', (ctx) => S.updateSettings(ctx, body));
});

for (const action of ['open', 'start', 'pause', 'resume', 'archive'])
  command(action, `session.${action}`, null, (ctx) => S.transition(ctx, action));
command(
  'close',
  'session.close',
  obj({ force: opt(bool), reason: opt(str({ max: 300 })) }),
  silent((ctx, b) => S.closeSession(ctx, b)),
);

sessionsRouter.get('/:id/summary', async (req) => {
  const s = await dealerSession(req, req.params.id);
  return s.summary ?? buildSummary(db, s.id);
});

sessionsRouter.get('/:id/integrity', async (req) => {
  const s = await dealerSession(req, req.params.id);
  const issues = await checkSessionIntegrity(db, s.id);
  return { ok: issues.length === 0, issues };
});

// ───────────────────────────── Partecipanti ─────────────────────────────

sessionsRouter.get('/:id/participants/:pid', async (req) => {
  const s = await dealerSession(req, req.params.id);
  const participantId = parse(uuid, req.params.pid);
  const totals = (await playerTotals(db, s.id)).find((p) => p.participantId === participantId);
  if (!totals) throw fail.notFound('Giocatore non trovato');
  const [history, results, devices] = await Promise.all([
    ledgerEntries(s.id, { participantId, limit: 100 }),
    roundResults(participantId, 50),
    db.authSessions.find({ participantId, status: { not: 'REVOKED' } }),
  ]);
  return {
    totals,
    history,
    results,
    devices: devices.map(({ id, status, userAgent, lastSeenAt }) => ({ id, status, userAgent, lastSeenAt })),
  };
});

function participantCommand(name, schema, run) {
  command(`participants/:pid/${name}`, `participant.${name}`, schema, (ctx, body, params) =>
    run(ctx, parse(uuid, params.pid), body),
  );
}
participantCommand('approve', null, (ctx, pid) => S.approveParticipant(ctx, pid));
participantCommand('reject', null, (ctx, pid) => S.rejectParticipant(ctx, pid));
participantCommand('remove', withReason, (ctx, pid, b) => S.removeParticipant(ctx, pid, b.reason));
participantCommand('sit-out', obj({ value: bool }), (ctx, pid, b) => S.setSittingOut(ctx, pid, b.value));
participantCommand('seat', obj({ seat: int(1, 10) }), (ctx, pid, b) => S.setSeat(ctx, pid, b.seat));

for (const decision of ['approve', 'reject'])
  command(`devices/:authId/${decision}`, `device.${decision}`, null, (ctx, _body, params) =>
    S.decideDevice(ctx, parse(uuid, params.authId), decision === 'approve'),
  );

// ───────────────────────────── Registro fiches ─────────────────────────────

const ledgerQuery = obj({
  participantId: opt(uuid),
  type: opt(oneOf(TX_TYPES)),
  limit: def(queryInt(1, 500), 100),
  before: opt(queryInt(0, Number.MAX_SAFE_INTEGER)),
});
sessionsRouter.get('/:id/ledger', async (req) => {
  const s = await dealerSession(req, req.params.id);
  const { before, ...q } = parse(ledgerQuery, req.query);
  return ledgerEntries(s.id, { ...q, beforeSeq: before });
});

// Importo libero oppure combinazione di fiches
const creditFields = {
  amount: opt(amount),
  chips: opt(list(obj({ value: int(1, 10_000_000), count: int(0, 10_000) }), { max: 20 })),
  reason: opt(str({ max: 300 })),
};
command(
  'ledger/credit',
  'ledger.credit',
  obj({
    participantId: uuid,
    kind: def(oneOf(['BUY_IN', 'BONUS', 'TOPUP', 'REBUY', 'ADDON']), 'BUY_IN'),
    ...creditFields,
  }),
  (ctx, b) => L.creditChips(ctx, b),
);
/** Le stesse fiches a tutti i giocatori al tavolo. */
command(
  'ledger/credit-all',
  'ledger.creditAll',
  obj({ kind: def(oneOf(['BUY_IN', 'BONUS', 'TOPUP']), 'BUY_IN'), ...creditFields }),
  (ctx, b) => L.creditAll(ctx, b),
);
command('ledger/debit', 'ledger.debit', obj({ participantId: uuid, amount, reason }), (ctx, b) =>
  L.debitChips(ctx, b),
);
command(
  'ledger/adjust',
  'ledger.adjust',
  obj({ participantId: uuid, delta: int(-100_000_000, 100_000_000), reason }),
  (ctx, b) => L.adjustBalance(ctx, b),
);
command('ledger/transfer', 'ledger.transfer', obj({ fromId: uuid, toId: uuid, amount, reason }), (ctx, b) =>
  L.transferChips(ctx, b),
);
command('ledger/reverse', 'ledger.reverse', obj({ operationId: uuid, reason }), (ctx, b) =>
  L.reverseManual(ctx, b),
);

// ───────────────────────────── Poker ─────────────────────────────

command('poker/hands', 'poker.start', null, (ctx) => PK.startPokerHand(ctx));
command('poker/advance', 'poker.advance', obj({ toShowdown: opt(bool) }), (ctx, b) =>
  PK.pokerAdvance(ctx, b),
);
command(
  'poker/settle',
  'poker.settle',
  obj({
    pots: list(
      obj({
        winners: list(uuid, { min: 1, max: 10 }),
        shares: opt(list(num({ above: 0, max: 100 }), { max: 10 })),
      }),
      { max: 10 },
    ),
  }),
  (ctx, b) => PK.pokerSettle(ctx, b.pots),
);
command(
  'poker/undo-action',
  'poker.undo',
  withReason,
  silent((ctx, b) => PK.pokerUndoAction(ctx, b.reason)),
);
command(
  'poker/void',
  'poker.void',
  withReason,
  silent((ctx, b) => PK.pokerVoid(ctx, b.reason)),
);
command(
  'poker/undo-settlement',
  'poker.unsettle',
  withReason,
  silent((ctx, b) => PK.pokerUndoSettlement(ctx, b.reason)),
);

// ───────────────────────────── Blackjack ─────────────────────────────

const handId = str({ min: 1, max: 20 });
const bj = (path, name, schema, run) => command(`bj/${path}`, `bj.${name}`, schema, silent(run));

command('bj/open', 'bj.open', null, (ctx) => BJ.bjOpenBetting(ctx));
bj('close-betting', 'close', null, (ctx) => BJ.bjCloseBetting(ctx));
bj('offer-insurance', 'offerInsurance', obj({ offer: bool }), (ctx, b) => BJ.bjOfferInsurance(ctx, b.offer));
bj('close-insurance', 'closeInsurance', null, (ctx) => BJ.bjCloseInsurance(ctx));
bj('dealer-blackjack', 'dealerBlackjack', obj({ hasBlackjack: bool }), (ctx, b) =>
  BJ.bjDeclareDealer(ctx, b.hasBlackjack),
);
bj('close-playing', 'closePlaying', null, (ctx) => BJ.bjClosePlaying(ctx));
bj(
  'outcome',
  'outcome',
  // null toglie l'esito già segnato
  obj({ handId, outcome: nullable(oneOf(['WIN', 'BLACKJACK', 'PUSH', 'LOSS', 'SURRENDER'])) }),
  (ctx, b) => BJ.bjSetOutcome(ctx, b.handId, b.outcome),
);
bj('outcome-all', 'outcomeAll', obj({ outcome: oneOf(['WIN', 'LOSS']) }), (ctx, b) =>
  BJ.bjSetAllOutcomes(ctx, b.outcome),
);
bj('settle', 'settle', null, (ctx) => BJ.bjSettle(ctx));
bj('void', 'void', withReason, (ctx, b) => BJ.bjVoid(ctx, b.reason));
bj('undo-action', 'undo', withReason, (ctx, b) => BJ.bjUndoAction(ctx, b.reason));
bj('undo-settlement', 'unsettle', withReason, (ctx, b) => BJ.bjUndoSettlement(ctx, b.reason));

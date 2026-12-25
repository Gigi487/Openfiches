// API del giocatore (autenticato dal cookie del dispositivo).
import { requireDevice, revokeAuthSession, setDeviceCookie } from '../auth/auth.js';
import { bjAction, bjCancelBet, bjPlaceBet } from '../blackjack/service.js';
import { COOKIE_DEVICE } from '../config.js';
import { db } from '../db.js';
import { fail } from '../lib/errors.js';
import { createRouter, rateLimit } from '../lib/http.js';
import { amount, bool, def, nickname, obj, oneOf, opt, parse, queryInt, str } from '../lib/validation.js';
import { pokerAction } from '../poker/service.js';
import { connectedSet } from '../realtime/hub.js';
import { buildViews, ledgerEntries } from '../realtime/views.js';
import { ACTIVE_STATUSES } from '../sessions/command.js';
import { joinSession, leaveSession, setSittingOut } from '../sessions/service.js';
import { roundResults } from '../stats/summary.js';
import { BJ_ACTIONS, playerCmd, POKER_ACTIONS } from './helpers.js';

export const playRouter = createRouter();

const joinLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  message: 'Troppi tentativi di accesso: riprova tra un minuto',
});
const actionLimiter = rateLimit({ windowMs: 10_000, limit: 40, message: 'Troppe richieste ravvicinate' });

playRouter.get('/lookup/:code', joinLimiter, async (req) => {
  const s = await db.sessions.one({ code: req.params.code.trim().toUpperCase() });
  if (!s || s.status === 'ARCHIVED') throw fail.notFound('Nessuna lobby con questo codice');
  return {
    code: s.code,
    tableName: s.name,
    gameType: s.gameType,
    status: s.status,
    isPrivate: s.isPrivate,
    requireApproval: s.requireApproval || s.isPrivate,
    dealerName: s.dealerName,
  };
});

playRouter.post('/join', joinLimiter, async (req, res) => {
  const body = parse(obj({ code: str({ min: 4, max: 12 }), nickname }), req.body);
  const { token, ...result } = await joinSession({
    ...body,
    userAgent: req.header('user-agent'),
    currentDevice: req.auth.device,
    ip: req.ip,
  });
  if (token) setDeviceCookie(res, token);
  return result;
});

playRouter.get('/state', requireDevice({ allowPending: true }), async (req) => {
  const d = req.auth.device;
  if (d.status === 'PENDING') {
    const s = await db.sessions.one({ id: d.sessionId });
    return { pending: true, nickname: d.nickname, tableName: s?.name, sessionStatus: s?.status };
  }
  const views = await buildViews(d.sessionId, connectedSet(d.sessionId));
  const view = views?.players.get(d.participantId);
  if (!view) throw fail.notFound('Non risulti più al tavolo');
  return view;
});

const historyQuery = obj({
  limit: def(queryInt(1, 200), 50),
  before: opt(queryInt(0, Number.MAX_SAFE_INTEGER)),
});

playRouter.get('/history', requireDevice(), async (req) => {
  const { sessionId, participantId } = req.auth.device;
  const q = parse(historyQuery, req.query);
  return ledgerEntries(sessionId, { participantId, limit: q.limit, beforeSeq: q.before });
});

playRouter.get('/results', requireDevice(), (req) => roundResults(req.auth.device.participantId, 100));

playRouter.get('/summary', requireDevice(), async (req) => {
  const d = req.auth.device;
  const s = await db.sessions.one({ id: d.sessionId });
  if (!s?.summary) throw fail.state('Il riepilogo sarà disponibile alla chiusura della sessione');
  const { session, ranking, players } = s.summary;
  return { session, ranking, me: players.find((p) => p.participantId === d.participantId) ?? null };
});

playRouter.post('/poker/action', requireDevice(), actionLimiter, async (req) => {
  const body = parse(obj({ type: oneOf(POKER_ACTIONS), amount: opt(amount) }), req.body);
  return playerCmd(req, 'play.poker.action', (ctx, pid) => pokerAction(ctx, pid, body));
});

playRouter.post('/bj/bet', requireDevice(), actionLimiter, async (req) => {
  const body = parse(obj({ amount }), req.body);
  return playerCmd(req, 'play.bj.bet', (ctx, pid) => bjPlaceBet(ctx, pid, body.amount));
});

const handId = str({ min: 1, max: 20 });

/** Il giocatore ritira la propria puntata: possibile finché il dealer non chiude le puntate. */
playRouter.post('/bj/cancel-bet', requireDevice(), actionLimiter, async (req) => {
  const body = parse(obj({ handId }), req.body);
  await playerCmd(req, 'play.bj.cancelBet', (ctx, pid) => bjCancelBet(ctx, pid, body.handId));
});

playRouter.post('/bj/action', requireDevice(), actionLimiter, async (req) => {
  // `amount` serve solo per l'assicurazione
  const body = parse(obj({ handId, type: oneOf(BJ_ACTIONS), amount: opt(amount) }), req.body);
  await playerCmd(req, 'play.bj.action', (ctx, pid) => bjAction(ctx, pid, body));
});

playRouter.post('/sit-out', requireDevice(), async (req) => {
  const body = parse(obj({ value: bool }), req.body);
  await playerCmd(req, 'play.sitout', (ctx, pid) => setSittingOut(ctx, pid, body.value));
});

playRouter.post('/leave', requireDevice({ allowPending: true }), async (req, res) => {
  const d = req.auth.device;
  const s = await db.sessions.one({ id: d.sessionId });
  if (d.status === 'ACTIVE' && ACTIVE_STATUSES.includes(s?.status))
    await playerCmd(req, 'play.leave', (ctx, pid) => leaveSession(ctx, pid));
  await revokeAuthSession(d.authSessionId, 'Uscita dal tavolo');
  res.clearCookie(COOKIE_DEVICE);
});

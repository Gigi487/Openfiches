// Lobby: creazione. Non esistono account né password: il dispositivo che crea una lobby ne è l'unico dealer.
import { ensureDealerSession, grantLobby } from '../auth/auth.js';
import { createRouter, rateLimit } from '../lib/http.js';
import { any, bool, dict, list, lobbyCode, lobbyName, obj, oneOf, opt, parse, str } from '../lib/validation.js';
import { createSession, suggestCode } from '../sessions/service.js';

export const lobbyRouter = createRouter();

const createLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  message: 'Troppe lobby create in poco tempo: riprova tra un minuto',
});

lobbyRouter.get('/suggest-code', async () => ({ code: await suggestCode() }));

const newLobby = obj({
  name: lobbyName,
  dealerName: opt(str({ max: 30 })),
  code: opt(lobbyCode),
  gameType: oneOf(['POKER', 'BLACKJACK']),
  config: opt(dict()),
  denominations: opt(list(any)),
  isPrivate: opt(bool),
  requireApproval: opt(bool),
  open: opt(bool),
});

lobbyRouter.post('/', createLimiter, async (req, res) => {
  const { id, code, name, status } = await createSession(parse(newLobby, req.body));
  await grantLobby(await ensureDealerSession(req, res), id);
  res.status(201);
  return { id, code, name, status };
});

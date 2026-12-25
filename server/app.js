// Applicazione HTTP: sicurezza comune, API, file dell'interfaccia, errori.
import { createServer } from 'node:http';
import { authenticate } from './auth/auth.js';
import { db } from './db.js';
import { AppError, mapDbError } from './lib/errors.js';
import { rateLimit, readJson, Request, Response } from './lib/http.js';
import { serveStatic } from './lib/static.js';
import { authRouter } from './routes/auth.js';
import { exportRouter } from './routes/export.js';
import { lobbyRouter } from './routes/lobby.js';
import { playRouter } from './routes/play.js';
import { sessionsRouter } from './routes/sessions.js';

const ROUTERS = {
  auth: authRouter,
  lobby: lobbyRouter,
  play: playRouter,
  sessions: sessionsRouter,
  export: exportRouter,
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  message: 'Troppe richieste: rallenta un attimo',
});

async function handleApi(req, res, pathname) {
  if (pathname === '/api/health') {
    await db.sql`SELECT 1`;
    return res.json({ ok: true, time: new Date().toISOString() });
  }
  // Protezione CSRF: le modifiche devono arrivare dal nostro client (un altro sito non può inviare questo
  // header senza il permesso del server), oltre ai cookie SameSite=Strict.
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.header('x-requested-with') !== 'fiches')
    throw new AppError('FORBIDDEN', 'Richiesta non valida');
  apiLimiter(req, res);
  await authenticate(req);

  const [, , area, ...rest] = pathname.split('/');
  const router = Object.hasOwn(ROUTERS, area) ? ROUTERS[area] : null;
  const route = router?.match(req.method, `/${rest.join('/')}`.replace(/(.)\/$/, '$1'));
  if (!route) {
    // Anche su un indirizzo inesistente, chi non è dealer non scopre nulla dell'area dealer
    for (const guard of router?.commonGuards ?? []) await guard(req, res);
    throw new AppError('NOT_FOUND', 'Endpoint inesistente');
  }
  req.params = route.params;
  for (const guard of route.guards) await guard(req, res);
  req.body = await readJson(req);
  const result = await route.handler(req, res);
  if (!res.writableEnded) res.json(result ?? { ok: true });
}

function sendError(res, err) {
  let e = err instanceof AppError ? err : mapDbError(err);
  if (!e) {
    e = new AppError('INTERNAL', 'Errore interno: l’operazione non è stata registrata');
    console.error(err);
  }
  if (res.headersSent) return void res.destroy();
  const details = e.code === 'VALIDATION' || e.code === 'CONFLICT' ? e.details : undefined;
  res.status(e.status).json({ error: { code: e.code, message: e.message, details } });
}

export function createAppServer() {
  return createServer({ IncomingMessage: Request, ServerResponse: Response }, async (req, res) => {
    try {
      for (const name in SECURITY_HEADERS) res.setHeader(name, SECURITY_HEADERS[name]);
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      req.query = Object.fromEntries(searchParams);
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        await handleApi(req, res, pathname);
      } else if (!(await serveStatic(req, res, pathname))) {
        res.status(404).send('Pagina non trovata', 'text/plain; charset=utf-8');
      }
    } catch (e) {
      sendError(res, e);
    }
  });
}

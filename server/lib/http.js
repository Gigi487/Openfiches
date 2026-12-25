// Il minimo necessario sopra node:http: percorsi con parametri, guardie, JSON, cookie, limiti di frequenza.
import { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../config.js';
import { AppError } from './errors.js';

const MAX_BODY = 200 * 1024;

export class Request extends IncomingMessage {
  params = {};
  query = {};
  body = undefined;
  auth = { dealer: null, device: null };

  header(name) {
    return this.headers[name.toLowerCase()];
  }

  /** Indirizzo del client. X-Forwarded-For vale solo se la connessione arriva da un proxy sulla stessa macchina. */
  get ip() {
    const direct = (this.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (direct !== '127.0.0.1' && direct !== '::1') return direct;
    const forwarded = this.header('x-forwarded-for')?.split(',').at(-1)?.trim();
    return forwarded || direct;
  }
}

export class Response extends ServerResponse {
  status(code) {
    this.statusCode = code;
    return this;
  }

  json(value) {
    this.send(JSON.stringify(value) ?? 'null', 'application/json; charset=utf-8');
  }

  send(body, type) {
    if (type) this.setHeader('Content-Type', type);
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
    this.setHeader('Content-Length', data.length);
    this.end(this.req.method === 'HEAD' ? undefined : data);
  }

  cookie(name, value, maxAgeSeconds) {
    const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`];
    if (config.cookieSecure) parts.push('Secure');
    this.appendHeader('Set-Cookie', parts.join('; '));
  }

  clearCookie(name) {
    this.cookie(name, '', 0);
  }
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] ??= part.slice(i + 1).trim();
  }
  return out;
}

export async function readJson(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return undefined;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AppError('BAD_REQUEST', 'Richiesta troppo grande');
    chunks.push(chunk);
  }
  if (!size) return {};
  if (!/^application\/json\b/i.test(req.header('content-type') ?? ''))
    throw new AppError('BAD_REQUEST', 'Il corpo della richiesta deve essere JSON');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError('BAD_REQUEST', 'JSON non valido');
  }
}

/**
 * Raccolta di rotte. `router.post('/:id/open', guardia…, gestore)`: le guardie girano nell'ordine, prima di
 * leggere il corpo della richiesta. Il valore restituito dal gestore è la risposta JSON.
 */
export function createRouter(...commonGuards) {
  const routes = [];
  const add =
    (method) =>
    (path, ...handlers) => {
      const names = [];
      const source = path
        .replace(/[.]/g, '\\.')
        .replace(/:([a-zA-Z]+)/g, (_, n) => (names.push(n), '([^/]+)'));
      routes.push({
        method,
        names,
        re: new RegExp(`^${source}$`),
        guards: [...commonGuards, ...handlers.slice(0, -1)],
        handler: handlers.at(-1),
      });
    };
  return {
    get: add('GET'),
    post: add('POST'),
    patch: add('PATCH'),
    commonGuards,
    match(method, path) {
      for (const r of routes) {
        const m = r.method === method && r.re.exec(path);
        if (!m) continue;
        const params = {};
        try {
          r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
        } catch {
          throw new AppError('BAD_REQUEST', 'Indirizzo non valido');
        }
        return { ...r, params };
      }
      return null;
    },
  };
}

/** Limite di frequenza per indirizzo IP, a finestra fissa. */
export function rateLimit({ windowMs, limit, message }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, h] of hits) if (h.resetAt <= now) hits.delete(k);
  }, windowMs).unref();
  return (req, res) => {
    if (config.isTest) return;
    const now = Date.now();
    let h = hits.get(req.ip);
    if (!h || h.resetAt <= now) hits.set(req.ip, (h = { count: 0, resetAt: now + windowMs }));
    if (++h.count > limit) {
      res.setHeader('Retry-After', Math.ceil((h.resetAt - now) / 1000));
      throw new AppError('RATE_LIMITED', message);
    }
  };
}

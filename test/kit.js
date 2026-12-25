// Attrezzi dei test sopra node:test e node:assert: `expect` con i confronti usati dalla suite,
// un agente HTTP con i propri cookie (un "dispositivo") e un client WebSocket.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { isDeepStrictEqual, inspect } from 'node:util';

export { after as afterAll, before as beforeAll, beforeEach, describe, it };

const show = (v) => inspect(v, { depth: 6, breakLength: 100 });
const isMatcher = (v) => typeof v?.asymmetricMatch === 'function';
/** Come `toEqual`: le proprietà undefined equivalgono a quelle assenti. */
function clean(v) {
  if (Array.isArray(v)) return v.map(clean);
  if (v && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => [k, clean(x)]),
    );
  return v;
}
const equal = (a, b) => (isMatcher(b) ? b.asymmetricMatch(a) : isDeepStrictEqual(clean(a), clean(b)));

function matches(actual, expected) {
  if (isMatcher(expected)) return expected.asymmetricMatch(actual);
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((e, i) => matches(actual[i], e))
    );
  if (expected && Object.getPrototypeOf(expected) === Object.prototype)
    return !!actual && Object.keys(expected).every((k) => matches(actual[k], expected[k]));
  return isDeepStrictEqual(actual, expected);
}

function errorMatches(err, expected) {
  if (expected === undefined) return true;
  const message = String(err?.message ?? err);
  return expected instanceof RegExp ? expected.test(message) : message.includes(expected);
}

export function expect(actual, note) {
  const build = (negate) => {
    const check = (pass, text) => {
      if (pass === negate)
        assert.fail(
          `${note ? `${note}\n` : ''}atteso ${negate ? 'NON ' : ''}${text}, ottenuto ${show(actual)}`,
        );
    };
    return {
      toBe: (e) => check(Object.is(actual, e), show(e)),
      toEqual: (e) => check(equal(actual, e), `uguale a ${show(e)}`),
      toMatchObject: (e) => check(matches(actual, e), `con ${show(e)}`),
      toBeNull: () => check(actual === null, 'null'),
      toBeTruthy: () => check(!!actual, 'un valore vero'),
      toHaveLength: (n) => check(actual?.length === n, `di lunghezza ${n}`),
      toContain: (e) => check(actual.includes(e), `contenente ${show(e)}`),
      toBeGreaterThanOrEqual: (n) => check(actual >= n, `≥ ${n}`),
      toThrow: (e) => {
        let err = null;
        try {
          actual();
        } catch (x) {
          err = x;
        }
        check(
          err !== null && errorMatches(err, e),
          `un errore ${e ?? ''} (errore: ${err?.message ?? 'nessuno'})`,
        );
      },
    };
  };
  return {
    ...build(false),
    not: build(true),
    rejects: {
      toThrow: async (e) => {
        const err = await Promise.resolve(actual).then(
          () => null,
          (x) => x ?? new Error('errore vuoto'),
        );
        assert.ok(
          err !== null && errorMatches(err, e),
          `${note ?? ''} attesa una promessa respinta ${e ?? ''}`,
        );
      },
    },
  };
}
expect.arrayContaining = (items) => ({
  asymmetricMatch: (v) => Array.isArray(v) && items.every((e) => v.some((x) => equal(x, e))),
});

/**
 * Un dispositivo: conserva i propri cookie e invia l'header anti-CSRF.
 *   await agent.post('/api/…').send({ … })   →  { status, body, headers, text }
 * La richiesta parte quando viene attesa.
 */
export function createAgent(getBaseUrl, defaultHeaders = {}) {
  const cookies = new Map();
  const agent = {
    cookies,
    get cookie() {
      return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set(name, value) {
      defaultHeaders = { ...defaultHeaders, [name.toLowerCase()]: value };
      return agent;
    },
  };
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) {
    agent[method] = (path) => {
      const headers = { ...defaultHeaders };
      let body;
      let sent;
      const run = async () => {
        const r = await fetch((await getBaseUrl()) + path, {
          method: method.toUpperCase(),
          headers: { ...headers, ...(cookies.size && !headers.cookie ? { cookie: agent.cookie } : {}) },
          body,
        });
        for (const c of r.headers.getSetCookie()) {
          const [, name, value] = /^([^=]+)=([^;]*)/.exec(c);
          if (value) cookies.set(name, value);
          else cookies.delete(name);
        }
        const buffer = Buffer.from(await r.arrayBuffer());
        const text = buffer.toString('utf8');
        const type = r.headers.get('content-type') ?? '';
        const json = type.includes('application/json');
        return {
          status: r.status,
          headers: { ...Object.fromEntries(r.headers), 'set-cookie': r.headers.getSetCookie() },
          text,
          body: json ? JSON.parse(text) : buffer,
        };
      };
      const req = {
        set(name, value) {
          headers[name.toLowerCase()] = value;
          return req;
        },
        send(value) {
          headers['content-type'] ??= 'application/json';
          body = typeof value === 'string' ? value : JSON.stringify(value);
          return req;
        },
        then: (a, b) => (sent ??= run()).then(a, b),
      };
      return req;
    };
  }
  return agent;
}

/** Client WebSocket con lo stesso protocollo dell'interfaccia. */
export async function openSocket(baseUrl, cookie, headers = {}) {
  const ws = new WebSocket(baseUrl.replace(/^http/, 'ws') + '/ws', { headers: { cookie, ...headers } });
  const handlers = new Map();
  const acks = new Map();
  let nextId = 1;
  const socket = {
    ws,
    closed: new Promise((resolve) => ws.addEventListener('close', (e) => resolve(e.code))),
    on: (event, fn) => void handlers.set(event, fn),
    request: (event, data) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        acks.set(id, resolve);
        setTimeout(() => reject(new Error(`Nessuna risposta a ${event}`)), 5000).unref();
        ws.send(JSON.stringify({ id, event, data }));
      }),
    disconnect: () => ws.close(),
  };
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.ack) acks.get(msg.ack)?.(msg.data);
    else handlers.get(msg.event)?.(msg.data);
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('Connessione WebSocket rifiutata')), { once: true });
  });
  return socket;
}

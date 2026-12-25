// End-to-end: server HTTP e WebSocket reali, più giocatori connessi contemporaneamente.
import { connect } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, openSocket } from '../kit.js';
import { createAppServer } from '../../server/app.js';
import { attachRealtime, closeRealtime } from '../../server/realtime/hub.js';
import { clearAllTimers, restoreTimers } from '../../server/realtime/timers.js';
import { db } from '../../server/db.js';
import { resetDb } from '../helpers.js';

let server;
let baseUrl;
const sockets = [];

/** Un dispositivo reale: cookie propri, fetch HTTP e socket. */
class Device {
  cookies = new Map();
  socket = null;
  lastView = null;
  notices = [];
  revoked = false;

  get cookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async req(method, path, body) {
    const r = await fetch(baseUrl + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fiches', cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (v) this.cookies.set(kv.slice(0, i), v);
      else this.cookies.delete(kv.slice(0, i));
    }
    const json = await r.json().catch(() => null);
    if (!r.ok)
      throw Object.assign(new Error(`${method} ${path} → ${r.status} ${JSON.stringify(json)}`), {
        body: json,
      });
    return json;
  }

  async subscribe(sessionId, as) {
    const s = await openSocket(baseUrl, this.cookie);
    sockets.push(s);
    this.socket = s;
    s.on(as === 'dealer' ? 'dealer:view' : 'player:view', (v) => (this.lastView = v));
    s.on('notice', (n) => this.notices.push(n));
    s.on('auth:revoked', () => (this.revoked = true));
    const ack = await s.request('subscribe', { sessionId, as });
    expect(ack.ok, JSON.stringify(ack)).toBe(true);
  }

  disconnect() {
    this.socket?.disconnect();
    this.socket = null;
  }
}

async function until(fn, label, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error(`Timeout in attesa di: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Dispositivo del dealer: crea la lobby (già aperta) e ne diventa il dealer. */
async function createLobby(gameType, extra = {}) {
  const dealer = new Device();
  const s = await dealer.req('POST', '/api/lobby', {
    name: 'Lobby e2e',
    gameType,
    requireApproval: false,
    ...extra,
  });
  return { dealer, s };
}

beforeAll(async () => {
  server = createAppServer();
  attachRealtime(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r()));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  for (const s of sockets) s.disconnect();
  clearAllTimers();
  closeRealtime();
  await new Promise((r) => server.close(() => r(null)));
});

beforeEach(async () => {
  for (const s of sockets.splice(0)) s.disconnect();
  clearAllTimers();
  await resetDb();
});

describe('sincronizzazione in tempo reale', () => {
  it('sei giocatori connessi: assegnazioni, puntate simultanee, disconnessioni e riconnessione senza duplicati', async () => {
    const { dealer, s } = await createLobby('BLACKJACK', { config: { minBet: 10, maxBet: 500 } });
    await dealer.req('POST', `/api/sessions/${s.id}/start`);
    await dealer.subscribe(s.id, 'dealer');

    const players = await Promise.all(
      ['Anna', 'Bruno', 'Carla', 'Dario', 'Elena', 'Fabio'].map(async (nickname) => {
        const d = new Device();
        const j = await d.req('POST', '/api/play/join', { code: s.code, nickname });
        await d.subscribe(s.id, 'player');
        return Object.assign(d, { pid: j.participantId, nickname });
      }),
    );

    // Il dealer vede tutti i giocatori connessi
    await until(
      () => dealer.lastView?.participants.filter((p) => p.connected).length === 6,
      'sei giocatori connessi',
    );

    // Assegnazioni in parallelo: ogni telefono si aggiorna da solo, senza ricaricare
    await Promise.all(
      players.map((p) =>
        dealer.req('POST', `/api/sessions/${s.id}/ledger/credit`, {
          participantId: p.pid,
          amount: 1000,
          kind: 'BUY_IN',
        }),
      ),
    );
    for (const p of players) {
      await until(() => p.lastView?.me.balances.available === 1000, `saldo di ${p.nickname}`);
      await until(
        () => p.notices.some((n) => n.kind === 'CHIPS_ASSIGNED'),
        `notifica fiches a ${p.nickname}`,
      );
    }

    // Alla ripresa del tavolo le puntate si riaprono da sole e tutti lo sanno
    await dealer.req('POST', `/api/sessions/${s.id}/pause`);
    await dealer.req('POST', `/api/sessions/${s.id}/resume`);
    for (const p of players)
      await until(() => p.notices.some((n) => n.kind === 'BETTING_OPEN'), `puntate aperte per ${p.nickname}`);

    // Tutti puntano nello stesso istante
    await Promise.all(players.map((p, i) => p.req('POST', '/api/play/bj/bet', { amount: 100 + i * 10 })));
    await until(() => dealer.lastView?.blackjack?.hands.length === 6, 'sei puntate sul tavolo del dealer');
    for (const [i, p] of players.entries())
      await until(() => p.lastView?.me.balances.locked === 100 + i * 10, `puntata di ${p.nickname}`);

    // Tre giocatori perdono la connessione contemporaneamente
    const txBefore = await db.transactions.count({ sessionId: s.id });
    players.slice(0, 3).forEach((p) => p.disconnect());
    await until(
      () => dealer.lastView?.participants.filter((p) => !p.connected).length === 3,
      'tre giocatori disconnessi',
    );

    // Rientrano: stesso posto, stesso saldo, nessun movimento duplicato
    for (const p of players.slice(0, 3)) {
      p.lastView = null;
      const again = await p.req('POST', '/api/play/join', { code: s.code, nickname: p.nickname });
      expect(again.participantId).toBe(p.pid);
      await p.subscribe(s.id, 'player');
      await until(() => p.lastView?.me.balances.total === 1000, `stato ripristinato per ${p.nickname}`);
    }
    await until(() => dealer.lastView?.participants.every((p) => p.connected), 'tutti di nuovo connessi');
    expect(await db.transactions.count({ sessionId: s.id })).toBe(txBefore);
    expect(await db.participants.count({ sessionId: s.id })).toBe(6);

    // Chiusura della sessione con giocatori connessi: tutti ricevono lo stato conclusivo, la puntata in corso è rimborsata
    await dealer.req('POST', `/api/sessions/${s.id}/close`, { force: true, reason: 'Fine serata' });
    for (const p of players) {
      await until(
        () => p.notices.some((n) => n.kind === 'SESSION_CLOSED'),
        `chiusura notificata a ${p.nickname}`,
      );
      await until(
        () => p.lastView?.session.status === 'CLOSED' && p.lastView.me.balances.available === 1000,
        `saldo finale di ${p.nickname}`,
      );
    }
    const integrity = await dealer.req('GET', `/api/sessions/${s.id}/integrity`);
    expect(integrity.issues).toEqual([]);
  });

  it('tempo scaduto: il server agisce da solo (check/fold) anche dopo un riavvio dei timer', async () => {
    const { dealer, s } = await createLobby('POKER', {
      config: { moveTimeSeconds: 1, buyInMin: 0, buyInMax: 0 },
    });
    await dealer.subscribe(s.id, 'dealer');
    const pids = [];
    for (const nickname of ['Anna', 'Bruno']) {
      const d = new Device();
      const j = await d.req('POST', '/api/play/join', { code: s.code, nickname });
      pids.push(j.participantId);
      await dealer.req('POST', `/api/sessions/${s.id}/ledger/credit`, {
        participantId: j.participantId,
        amount: 500,
        kind: 'BONUS',
      });
    }
    await dealer.req('POST', `/api/sessions/${s.id}/start`);
    await dealer.req('POST', `/api/sessions/${s.id}/poker/hands`);
    // Simula un riavvio del server: i timer in memoria si perdono e vengono ricostruiti dal database
    clearAllTimers();
    await restoreTimers();
    await until(() => dealer.lastView?.poker?.status === 'SETTLED', 'mano chiusa per tempo scaduto', 6000);
    const total = dealer.lastView.participants.reduce((a, p) => a + p.balances.total, 0);
    expect(total).toBe(1000);
    expect(dealer.lastView.participants.map((p) => p.balances.locked)).toEqual([0, 0]);
  });

  it('giocatore rimosso dal dealer: il suo dispositivo viene disconnesso subito', async () => {
    const { dealer, s } = await createLobby('BLACKJACK');
    const p = new Device();
    const j = await p.req('POST', '/api/play/join', { code: s.code, nickname: 'Anna' });
    await p.subscribe(s.id, 'player');
    await dealer.req('POST', `/api/sessions/${s.id}/participants/${j.participantId}/remove`, {
      reason: 'Comportamento scorretto',
    });
    await until(() => p.revoked, 'revoca ricevuta');
    expect(await p.socket.closed).toBe(4403);
    await expect(p.req('GET', '/api/play/state')).rejects.toThrow(/401/);
  });

  it('una connessione senza credenziali o verso una sessione altrui viene rifiutata', async () => {
    const anon = await openSocket(baseUrl, '');
    expect(await anon.closed).toBe(4401);

    const { s } = await createLobby('BLACKJACK');
    // Un dispositivo che gestisce un'altra lobby non riceve gli aggiornamenti dealer di questa
    const { dealer: other } = await createLobby('POKER');
    const sock = await openSocket(baseUrl, other.cookie);
    sockets.push(sock);
    const denied = await sock.request('subscribe', { sessionId: s.id, as: 'dealer' });
    expect(denied.ok).toBe(false);
  });

  it('protocollo WebSocket: origine estranea, messaggi frammentati, troppo grandi o non validi', async () => {
    // Una pagina di un altro sito non può aprire il canale con i cookie della vittima
    await expect(openSocket(baseUrl, '', { origin: 'https://altro-sito.example' })).rejects.toThrow(
      'rifiutata',
    );

    const { dealer, s } = await createLobby('POKER');
    const address = new URL(baseUrl);
    /** Client TCP: serve a inviare frame che un browser non produrrebbe. */
    const raw = async () => {
      const tcp = connect(Number(address.port), address.hostname);
      const chunks = [];
      tcp.on('data', (d) => chunks.push(d));
      const closed = new Promise((r) => tcp.on('close', r));
      tcp.write(
        `GET /ws HTTP/1.1\r\nHost: ${address.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${dealer.cookie}\r\n\r\n`,
      );
      const received = () => Buffer.concat(chunks).toString('latin1');
      await until(() => received().includes('\r\n\r\n'), 'handshake');
      return { tcp, closed, received };
    };
    const frame = (first, payload) => {
      const mask = Buffer.from([1, 2, 3, 4]);
      const body = Buffer.from(payload).map((b, i) => b ^ mask[i % 4]);
      const size =
        body.length < 126
          ? Buffer.from([0x80 | body.length])
          : Buffer.from([0x80 | 126, body.length >> 8, body.length & 255]);
      return Buffer.concat([Buffer.from([first]), size, mask, body]);
    };

    // Esempio della specifica RFC 6455 per la chiave di risposta
    const a = await raw();
    expect(a.received()).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
    // Un messaggio diviso in due frame, con un ping in mezzo e spezzato a metà nella rete
    const text = JSON.stringify({ id: 7, event: 'subscribe', data: { sessionId: s.id, as: 'dealer' } });
    const bytes = Buffer.concat([
      frame(0x01, text.slice(0, 20)),
      frame(0x89, 'eco'),
      frame(0x80, text.slice(20)),
    ]);
    a.tcp.write(bytes.subarray(0, 11));
    await new Promise((r) => setTimeout(r, 30));
    a.tcp.write(bytes.subarray(11));
    await until(() => a.received().includes('{"ack":7,"data":{"ok":true}}'), 'risposta alla sottoscrizione');
    expect(a.received()).toContain('\x8a\x03eco');
    a.tcp.destroy();

    for (const [bad, code] of [
      [frame(0x81, 'x'.repeat(17_000)), 1009],
      [frame(0x81, 'non è json'), 1007],
      [Buffer.from([0x81, 0x01, 0x41]), 1002], // frame del client senza maschera
    ]) {
      const b = await raw();
      b.tcp.write(bad);
      await b.closed;
      const sent = b.received();
      const at = sent.lastIndexOf('\x88');
      expect(sent.charCodeAt(at + 2) * 256 + sent.charCodeAt(at + 3)).toBe(code);
    }
  });
});

// Server WebSocket (RFC 6455) scritto sopra l'evento `upgrade` di node:http.
// Copre ciò che serve all'app: messaggi di testo JSON, frammentazione, ping/pong, chiusura ordinata,
// limiti di dimensione e chiusura dei client che non rispondono o non leggono.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 };
const MAX_MESSAGE = 16 * 1024; // i client inviano solo piccole richieste
const MAX_BACKLOG = 8 * 1024 * 1024;
const PING_EVERY = 10_000;
const PONG_WITHIN = 18_000;

function frame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

/** Eventi: 'message' (testo), 'close'. */
export class WebSocketConnection extends EventEmitter {
  #socket;
  #buffer = Buffer.alloc(0);
  #fragments = null;
  #fragmentSize = 0;
  #lastSeen = Date.now();
  #timer;
  open = true;

  constructor(socket, head) {
    super();
    this.#socket = socket;
    socket.setNoDelay(true);
    socket.setTimeout(0);
    socket.on('data', (d) => this.#onData(d));
    socket.on('error', () => socket.destroy());
    socket.on('end', () => socket.end());
    socket.on('close', () => this.#closed());
    this.#timer = setInterval(() => {
      if (Date.now() - this.#lastSeen > PONG_WITHIN) socket.destroy();
      else this.#write(OP.PING, Buffer.alloc(0));
    }, PING_EVERY);
    if (head?.length) queueMicrotask(() => this.#onData(head));
  }

  send(text) {
    this.#write(OP.TEXT, Buffer.from(text));
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const body = Buffer.concat([Buffer.alloc(2), Buffer.from(reason).subarray(0, 120)]);
    body.writeUInt16BE(code, 0);
    this.#write(OP.CLOSE, body);
    this.#socket.end();
    setTimeout(() => this.#socket.destroy(), 1000).unref();
    this.#closed();
  }

  #write(op, payload) {
    if (!this.open || this.#socket.destroyed) return;
    // Un client che non legge non deve accumulare memoria: riceverà lo stato completo alla riconnessione
    if (this.#socket.writableLength > MAX_BACKLOG) return void this.#socket.destroy();
    this.#socket.write(frame(op, payload));
  }

  #closed() {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.#timer);
    this.emit('close');
  }

  #onData(chunk) {
    if (!this.open) return;
    this.#lastSeen = Date.now();
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    while (this.open && this.#readFrame());
  }

  #readFrame() {
    const b = this.#buffer;
    if (b.length < 2) return false;
    const fin = (b[0] & 0x80) !== 0;
    const op = b[0] & 0x0f;
    let len = b[1] & 0x7f;
    let at = 2;
    // I frame del client sono sempre mascherati; nessuna estensione è stata negoziata
    if (!(b[1] & 0x80) || b[0] & 0x70) return this.#fail(1002, 'frame non valido');
    if (op >= 8 && (len > 125 || !fin)) return this.#fail(1002, 'frame di controllo non valido');
    if (len === 126) {
      if (b.length < 4) return false;
      len = b.readUInt16BE(2);
      at = 4;
    } else if (len === 127) return this.#fail(1009, 'messaggio troppo grande');
    if (len > MAX_MESSAGE) return this.#fail(1009, 'messaggio troppo grande');
    if (b.length < at + 4 + len) return false;
    const mask = b.subarray(at, at + 4);
    const payload = Buffer.from(b.subarray(at + 4, at + 4 + len));
    for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
    this.#buffer = b.subarray(at + 4 + len);
    this.#onFrame(op, fin, payload);
    return true;
  }

  #onFrame(op, fin, payload) {
    if (op === OP.PING) return this.#write(OP.PONG, payload);
    if (op === OP.PONG) return;
    if (op === OP.CLOSE) return this.close(1000);
    if (op === OP.TEXT && !this.#fragments) this.#fragments = [];
    else if (op !== OP.CONT || !this.#fragments)
      return void this.#fail(1003, 'tipo di messaggio non supportato');
    this.#fragments.push(payload);
    this.#fragmentSize += payload.length;
    if (this.#fragmentSize > MAX_MESSAGE) return void this.#fail(1009, 'messaggio troppo grande');
    if (!fin) return;
    const text = Buffer.concat(this.#fragments).toString('utf8');
    this.#fragments = null;
    this.#fragmentSize = 0;
    this.emit('message', text);
  }

  #fail(code, reason) {
    this.close(code, reason);
    return false;
  }
}

function refuse(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Accetta le connessioni sul percorso indicato. `allowOrigin(origin, req)` protegge da pagine di altri siti. */
export function acceptWebSockets(server, { path, allowOrigin, onConnection }) {
  const onUpgrade = (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const key = req.headers['sec-websocket-key'];
    if (req.url.split('?')[0] !== path) return refuse(socket, '404 Not Found');
    if (req.method !== 'GET' || !/websocket/i.test(req.headers.upgrade ?? '') || !key)
      return refuse(socket, '400 Bad Request');
    if (req.headers['sec-websocket-version'] !== '13') return refuse(socket, '426 Upgrade Required');
    if (!allowOrigin(req.headers.origin, req)) return refuse(socket, '403 Forbidden');
    const accept = createHash('sha1')
      .update(key + GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    onConnection(new WebSocketConnection(socket, head), req);
  };
  server.on('upgrade', onUpgrade);
  return () => server.off('upgrade', onUpgrade);
}

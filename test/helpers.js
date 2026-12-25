// Utilità per i test d'integrazione: database di test reale (PostgreSQL), API HTTP reali.
import { createAppServer } from '../server/app.js';
import { config } from '../server/config.js';
import { db } from '../server/db.js';
import { BACKUP_TABLES } from '../server/stats/backup.js';
import { afterAll, createAgent, expect } from './kit.js';

/** Server dell'API su una porta libera, avviato alla prima richiesta e fermato alla fine del file. */
let server = null;
export function apiUrl() {
  server ??= new Promise((resolve) => {
    const s = createAppServer().listen(0, '127.0.0.1', () => resolve(s));
  });
  return server.then((s) => `http://127.0.0.1:${s.address().port}`);
}
afterAll(async () => {
  if (server) {
    const s = await server;
    s.closeAllConnections();
    s.close();
  }
  await db.close();
});

/** Svuota il database di test. Non esistono più utenti né tavoli: tutto nasce dalla lobby. */
export async function resetDb() {
  if (!config.isTest || !config.databaseUrl.includes('fiches_test'))
    throw new Error('I test devono usare il database fiches_test');
  await db.transaction(async (tx) => {
    await tx.raw(`SET LOCAL session_replication_role = replica`);
    await tx.raw(`TRUNCATE ${BACKUP_TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  });
}

/** Un "dispositivo": agente HTTP con i propri cookie e l'header anti-CSRF. */
export function device() {
  return createAgent(apiUrl, { 'x-requested-with': 'fiches' });
}

/** Il dispositivo del dealer: diventa dealer della lobby che crea. */
export const dealerDevice = device;

export function ok(r) {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}

export function expectError(r, code) {
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(400);
  expect(r.body?.error?.code, JSON.stringify(r.body)).toBe(code);
}

/** Crea una lobby già aperta ai giocatori, con ingresso libero (salvo diversa indicazione in opts). */
export async function createSession(dealer, gameType, config = {}, opts = {}) {
  return ok(
    await dealer.post('/api/lobby').send({
      name: 'Lobby di test',
      gameType,
      config,
      requireApproval: false,
      ...opts,
    }),
  );
}

export async function start(dealer, sessionId) {
  ok(await dealer.post(`/api/sessions/${sessionId}/start`));
}

export async function join(code, nickname, extra = {}, agent = device()) {
  const r = ok(await agent.post('/api/play/join').send({ code, nickname, ...extra }));
  return { agent, ...r };
}

export async function credit(dealer, sessionId, participantId, amount, kind = 'BONUS') {
  return ok(
    await dealer.post(`/api/sessions/${sessionId}/ledger/credit`).send({ participantId, amount, kind }),
  );
}

export const dealerView = async (dealer, sessionId) => ok(await dealer.get(`/api/sessions/${sessionId}`));
export const playerView = async (player) => ok(await player.get('/api/play/state'));

export async function balances(dealer, sessionId) {
  const v = await dealerView(dealer, sessionId);
  return Object.fromEntries(v.participants.map((p) => [p.id, p.balances]));
}

export async function assertIntegrity(dealer, sessionId) {
  const r = ok(await dealer.get(`/api/sessions/${sessionId}/integrity`));
  expect(r.issues).toEqual([]);
  expect(r.ok).toBe(true);
}

export const sum = (xs) => xs.reduce((a, b) => a + b, 0);

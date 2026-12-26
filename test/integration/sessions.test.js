// Ciclo di vita della sessione, ingresso, approvazione, riconnessione, cambio dispositivo e chiusura.
import { beforeEach, describe, expect, it } from '../kit.js';

import { db } from '../../server/db.js';
import { closeIdleLobbies, deleteOldKeys } from '../../server/sessions/maintenance.js';
import {
  assertIntegrity,
  balances,
  createSession,
  credit,
  dealerDevice,
  dealerView,
  device,
  expectError,
  join,
  ok,
  resetDb,
  start,
} from '../helpers.js';

let dealer;

beforeEach(async () => {
  await resetDb();
  dealer = dealerDevice();
});

describe('ingresso al tavolo', () => {
  it('con approvazione: il giocatore resta in attesa finché il dealer non lo accetta', async () => {
    const { id, code } = await createSession(dealer, 'POKER', {}, { requireApproval: true });
    const p = await join(code, 'Anna');
    expect(p.participantStatus).toBe('PENDING');
    const pending = ok(await p.agent.get('/api/play/state'));
    expect(pending.me.status).toBe('PENDING');
    await start(dealer, id);
    expect(
      (await p.agent.post('/api/play/poker/action').send({ type: 'FOLD' })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (
        await dealer
          .post(`/api/sessions/${id}/ledger/credit`)
          .send({ participantId: p.participantId, amount: 10 })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    ok(await dealer.post(`/api/sessions/${id}/participants/${p.participantId}/approve`));
    const view = ok(await p.agent.get('/api/play/state'));
    expect(view.me.status).toBe('ACTIVE');
  });

  it('una sessione privata richiede sempre l’autorizzazione del dealer', async () => {
    const { id, code } = await createSession(
      dealer,
      'POKER',
      {},
      { isPrivate: true, requireApproval: false },
    );
    const info = ok(await device().get(`/api/play/lookup/${code}`));
    expect(info).toMatchObject({ requireApproval: true, isPrivate: true });
    const p = await join(code, 'Intruso');
    expect(p.participantStatus).toBe('PENDING');
    ok(await dealer.post(`/api/sessions/${id}/participants/${p.participantId}/reject`));
    expectError(await p.agent.get('/api/play/state'), 'UNAUTHENTICATED');
  });

  it('codice inesistente e nickname non validi vengono rifiutati', async () => {
    const { code } = await createSession(dealer, 'POKER');
    expectError(
      await device().post('/api/play/join').send({ code: 'ZZZZZZ', nickname: 'Anna' }),
      'NOT_FOUND',
    );
    expectError(await device().post('/api/play/join').send({ code, nickname: '<script>' }), 'VALIDATION');
  });

  it('una lobby creata senza apertura immediata non accetta ancora giocatori', async () => {
    const { id, code } = await createSession(dealer, 'POKER', {}, { open: false });
    expectError(await device().post('/api/play/join').send({ code, nickname: 'Anna' }), 'INVALID_STATE');
    ok(await dealer.post(`/api/sessions/${id}/open`));
    expect((await join(code, 'Anna')).participantStatus).toBe('ACTIVE');
  });
});

describe('riconnessione e dispositivi', () => {
  it('rientrare dallo stesso dispositivo non duplica giocatore, saldo o movimenti', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 700);
    const again = await join(code, 'anna', {}, p.agent);
    expect(again.participantId).toBe(p.participantId);
    expect(again.deviceStatus).toBe('ACTIVE');
    ok(await p.agent.get('/api/play/history'));
    expect(await db.authSessions.count({ participantId: p.participantId, status: { not: 'REVOKED' } })).toBe(
      1,
    );
    expect(await db.participants.count({ sessionId: id })).toBe(1);
    expect(await db.transactions.count({ sessionId: id, participantId: p.participantId })).toBe(1);
    expect((await balances(dealer, id))[p.participantId].total).toBe(700);
  });

  it('cambio dispositivo: il dealer autorizza il nuovo telefono, il vecchio viene disconnesso e il saldo resta', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 300);
    const phone2 = await join(code, 'Anna');
    expect(phone2.participantId).toBe(p.participantId);
    expect(phone2.deviceStatus).toBe('PENDING');
    const v = await dealerView(dealer, id);
    ok(await dealer.post(`/api/sessions/${id}/devices/${v.pendingDevices[0].authSessionId}/approve`));
    expectError(await p.agent.get('/api/play/state'), 'UNAUTHENTICATED');
    const after = ok(await phone2.agent.get('/api/play/state'));
    expect(after.me.balances.total).toBe(300);
    expect(await db.participants.count({ sessionId: id })).toBe(1);
  });

  it('secondo dispositivo con lo stesso nome: resta in attesa finché il dealer non lo approva', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    const other = await join(code, 'Anna');
    expect(other.participantId).toBe(p.participantId);
    expect(other.deviceStatus).toBe('PENDING');
    expectError(await other.agent.get('/api/play/history'), 'FORBIDDEN');
    const v = await dealerView(dealer, id);
    expect(v.pendingDevices).toHaveLength(1);
    ok(await dealer.post(`/api/sessions/${id}/devices/${v.pendingDevices[0].authSessionId}/approve`));
    ok(await other.agent.get('/api/play/history'));
    expectError(await p.agent.get('/api/play/state'), 'UNAUTHENTICATED');
  });

  it('il nome di chi è uscito non basta per prenderne il posto: chi rientra vede e fa qualcosa solo dopo il sì del dealer', async () => {
    // Vale allo stesso modo nelle lobby aperte e in quelle con approvazione
    for (const options of [{}, { requireApproval: true }]) {
      const { id, code } = await createSession(dealer, 'POKER', {}, options);
      const p = await join(code, 'Anna');
      if (options.requireApproval)
        ok(await dealer.post(`/api/sessions/${id}/participants/${p.participantId}/approve`));
      await credit(dealer, id, p.participantId, 250);
      ok(await p.agent.post('/api/play/leave'));

      const stranger = await join(code, ' ANNA ');
      expect(stranger.deviceStatus).toBe('PENDING');
      expect(stranger.participantStatus).toBe('LEFT');
      const state = ok(await stranger.agent.get('/api/play/state'));
      expect(Object.keys(state).sort()).toEqual(['nickname', 'pending', 'sessionStatus', 'tableName']);
      for (const path of ['history', 'results', 'summary'])
        expectError(await stranger.agent.get(`/api/play/${path}`), 'FORBIDDEN');
      expectError(await stranger.agent.post('/api/play/sit-out').send({ value: true }), 'FORBIDDEN');

      // Il dealer rifiuta: lo sconosciuto resta fuori, il posto e il saldo restano di Anna
      const [request] = (await dealerView(dealer, id)).pendingDevices;
      ok(await dealer.post(`/api/sessions/${id}/devices/${request.authSessionId}/reject`));
      expectError(await stranger.agent.get('/api/play/state'), 'UNAUTHENTICATED');
      const v = await dealerView(dealer, id);
      expect(v.participants[0]).toMatchObject({ status: 'LEFT', balances: { total: 250 } });
      expect(v.pendingDevices).toHaveLength(0);
    }
  });

  it('chi è uscito rientra con il sì del dealer e ritrova il saldo, senza duplicazioni', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 250);
    ok(await p.agent.post('/api/play/leave'));
    const back = await join(code, 'Anna');
    expect(back.participantId).toBe(p.participantId);
    const [request] = (await dealerView(dealer, id)).pendingDevices;
    ok(await dealer.post(`/api/sessions/${id}/devices/${request.authSessionId}/approve`));
    const state = ok(await back.agent.get('/api/play/state'));
    expect(state.me).toMatchObject({ status: 'ACTIVE', balances: { total: 250 } });
    expect((await balances(dealer, id))[p.participantId].total).toBe(250);
    expect(await db.participants.count({ sessionId: id })).toBe(1);
  });

  it('il dispositivo del dealer può sedersi al tavolo come giocatore della propria lobby', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Giulia', {}, dealer);
    expect(p.participantStatus).toBe('ACTIVE');
    await credit(dealer, id, p.participantId, 100);
    const view = ok(await dealer.get('/api/play/state'));
    expect(view.me.nickname).toBe('Giulia');
  });
});

describe('lobby dimenticate', () => {
  /** Il controllo periodico, come se fossero passati questi minuti. */
  const minutesLater = (n) => new Date(Date.now() + n * 60_000);

  it('partita abbandonata: dopo 30 minuti si chiude e le puntate tornano ai giocatori', async () => {
    const { id, code } = await createSession(dealer, 'BLACKJACK');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 100);
    await start(dealer, id);
    ok(await p.agent.post('/api/play/bj/bet').send({ amount: 40 }));
    await closeIdleLobbies(minutesLater(29));
    expect((await dealerView(dealer, id)).status).toBe('RUNNING');
    await closeIdleLobbies(minutesLater(31));
    expect((await dealerView(dealer, id)).status).toBe('CLOSED');
    expect((await balances(dealer, id))[p.participantId]).toEqual({ available: 100, locked: 0, total: 100 });
    await assertIntegrity(dealer, id);
  });

  it('tavolo sospeso dal dealer: si aspettano 3 ore', async () => {
    const { id } = await createSession(dealer, 'POKER');
    await start(dealer, id);
    ok(await dealer.post(`/api/sessions/${id}/pause`));
    await closeIdleLobbies(minutesLater(170));
    expect((await dealerView(dealer, id)).status).toBe('PAUSED');
    await closeIdleLobbies(minutesLater(181));
    expect((await dealerView(dealer, id)).status).toBe('CLOSED');
  });

  it('le chiavi contro i doppi invii si cancellano dopo 2 giorni, il registro resta', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    ok(
      await dealer
        .post(`/api/sessions/${id}/ledger/credit`)
        .set('Idempotency-Key', 'chiave-di-prova-0001')
        .send({ participantId: p.participantId, amount: 50, kind: 'BONUS' }),
    );
    await deleteOldKeys(minutesLater(47 * 60));
    expect(await db.idempotency.count()).toBe(1);
    await deleteOldKeys(minutesLater(49 * 60));
    expect(await db.idempotency.count()).toBe(0);
    expect((await balances(dealer, id))[p.participantId].total).toBe(50);
    await assertIntegrity(dealer, id);
  });
});

describe('ciclo di vita', () => {
  it('sospensione: nessuna operazione di gioco finché il tavolo non riprende', async () => {
    const { id, code } = await createSession(dealer, 'BLACKJACK');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 100);
    await start(dealer, id);
    ok(await dealer.post(`/api/sessions/${id}/pause`));
    expectError(await p.agent.post('/api/play/bj/bet').send({ amount: 10 }), 'INVALID_STATE');
    ok(await dealer.post(`/api/sessions/${id}/resume`));
    ok(await p.agent.post('/api/play/bj/bet').send({ amount: 10 }));
  });

  it('chiusura durante una mano: serve conferma, la mano viene annullata e le puntate rimborsate', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const a = await join(code, 'Anna');
    const b = await join(code, 'Bruno');
    await credit(dealer, id, a.participantId, 1000);
    await credit(dealer, id, b.participantId, 1000);
    await start(dealer, id);
    ok(await dealer.post(`/api/sessions/${id}/poker/hands`));
    expectError(await dealer.post(`/api/sessions/${id}/close`).send({}), 'CONFLICT');
    ok(await dealer.post(`/api/sessions/${id}/close`).send({ force: true, reason: 'Fine serata' }));
    const bal = await balances(dealer, id);
    expect(bal[a.participantId]).toEqual({ available: 1000, locked: 0, total: 1000 });
    expect(bal[b.participantId]).toEqual({ available: 1000, locked: 0, total: 1000 });
    // Nessuno può più operare
    expectError(await a.agent.post('/api/play/poker/action').send({ type: 'FOLD' }), 'INVALID_STATE');
    expectError(
      await dealer
        .post(`/api/sessions/${id}/ledger/credit`)
        .send({ participantId: a.participantId, amount: 10 }),
      'INVALID_STATE',
    );
    // Riepilogo disponibile a giocatori e dealer
    const mine = ok(await a.agent.get('/api/play/summary'));
    expect(mine.me.final).toBe(1000);
    const summary = ok(await dealer.get(`/api/sessions/${id}/summary`));
    expect(summary.players).toHaveLength(2);
    expect(summary.integrity.ok).toBe(true);
    await assertIntegrity(dealer, id);
  });

  it('archiviazione: la lobby resta consultabile in sola lettura dal suo dealer', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    expectError(await dealer.post(`/api/sessions/${id}/archive`), 'INVALID_STATE');
    ok(await dealer.post(`/api/sessions/${id}/close`).send({}));
    ok(await dealer.post(`/api/sessions/${id}/archive`));
    const v = await dealerView(dealer, id);
    expect(v.status).toBe('ARCHIVED');
    expectError(await dealer.post(`/api/sessions/${id}/resume`), 'INVALID_STATE');
    // Nessuno entra più
    expectError(await device().post('/api/play/join').send({ code, nickname: 'Anna' }), 'INVALID_STATE');
  });

  it('il giocatore che lascia il tavolo conserva lo storico e non può più puntare', async () => {
    const { id, code } = await createSession(dealer, 'BLACKJACK');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 100);
    ok(await p.agent.post('/api/play/leave'));
    expectError(await p.agent.get('/api/play/state'), 'UNAUTHENTICATED');
    const v = await dealerView(dealer, id);
    expect(v.participants[0]).toMatchObject({ status: 'LEFT', balances: { total: 100 } });
  });

  it('blackjack: il posto si cambia tra una mano e l’altra, anche a puntate aperte', async () => {
    const { id, code } = await createSession(dealer, 'BLACKJACK');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 100);
    await start(dealer, id);
    const seat = (n) =>
      dealer.post(`/api/sessions/${id}/participants/${p.participantId}/seat`).send({ seat: n });
    ok(await seat(4));
    ok(await p.agent.post('/api/play/bj/bet').send({ amount: 10 }));
    expectError(await seat(2), 'INVALID_STATE');
  });

  it('esportazioni: CSV dei movimenti e PDF di riepilogo', async () => {
    const { id, code } = await createSession(dealer, 'POKER');
    const p = await join(code, 'Anna');
    await credit(dealer, id, p.participantId, 100);
    ok(
      await dealer
        .post(`/api/sessions/${id}/ledger/debit`)
        .send({ participantId: p.participantId, amount: 10, reason: '=1+1 prova formula' }),
    );
    const csv = await dealer.get(`/api/export/${id}/ledger.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain("'=1+1 prova formula");
    const pdf = await dealer.get(`/api/export/${id}/summary.pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
  });
});

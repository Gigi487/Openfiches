// Registro fiches: assegnazioni, prelievi, rettifiche, storni, duplicati, concorrenza e protezioni del database.
import { beforeEach, describe, expect, it } from '../kit.js';

import { db } from '../../server/db.js';
import { checkAllIntegrity } from '../../server/ledger/integrity.js';
import {
  assertIntegrity,
  balances,
  createSession,
  credit,
  dealerDevice,
  device,
  expectError,
  join,
  ok,
  resetDb,
  start,
} from '../helpers.js';

let dealer;
let sid;
let code;

beforeEach(async () => {
  await resetDb();
  dealer = dealerDevice();
  ({ id: sid, code } = await createSession(dealer, 'BLACKJACK', { maxSpotsPerPlayer: 2 }));
});

describe('assegnazione e prelievo', () => {
  it('assegna per combinazione di denominazioni: 10×100 + 4×50 + 10×10 = 1300', async () => {
    const p = await join(code, 'Anna');
    const r = ok(
      await dealer.post(`/api/sessions/${sid}/ledger/credit`).send({
        participantId: p.participantId,
        kind: 'BUY_IN',
        chips: [
          { value: 100, count: 10 },
          { value: 50, count: 4 },
          { value: 10, count: 10 },
        ],
      }),
    );
    expect(r).toBeTruthy();
    const b = await balances(dealer, sid);
    expect(b[p.participantId]).toEqual({ available: 1300, locked: 0, total: 1300 });
    const view = ok(await p.agent.get('/api/play/state'));
    expect(view.me.chips.reduce((s, c) => s + c.value * c.count, 0)).toBe(1300);
    const ledger = ok(await dealer.get(`/api/sessions/${sid}/ledger?participantId=${p.participantId}`));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ type: 'CREDIT', amount: 1300, availableDelta: 1300 });
    await assertIntegrity(dealer, sid);
  });

  it('rifiuta denominazioni inesistenti e importi non coerenti', async () => {
    const p = await join(code, 'Anna');
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: p.participantId, chips: [{ value: 7, count: 1 }] }),
      'VALIDATION',
    );
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: p.participantId, amount: 99, chips: [{ value: 100, count: 1 }] }),
      'VALIDATION',
    );
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: p.participantId, amount: -5 }),
      'VALIDATION',
    );
  });

  it('il prelievo non può superare il saldo disponibile', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 500);
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/debit`)
        .send({ participantId: p.participantId, amount: 501, reason: 'Prova' }),
      'INSUFFICIENT_FUNDS',
    );
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/debit`)
        .send({ participantId: p.participantId, amount: 200, reason: 'Ritiro fiches' }),
    );
    expect((await balances(dealer, sid))[p.participantId].available).toBe(300);
    await assertIntegrity(dealer, sid);
  });

  it('la rettifica richiede un motivo e non porta mai il saldo sotto zero', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/adjust`)
        .send({ participantId: p.participantId, delta: -10 }),
      'VALIDATION',
    );
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/adjust`)
        .send({ participantId: p.participantId, delta: -101, reason: 'Errore di conteggio' }),
      'INSUFFICIENT_FUNDS',
    );
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/adjust`)
        .send({ participantId: p.participantId, delta: -40, reason: 'Errore di conteggio' }),
    );
    expect((await balances(dealer, sid))[p.participantId].available).toBe(60);
    await assertIntegrity(dealer, sid);
  });

  it('trasferimento controllato tra giocatori', async () => {
    const a = await join(code, 'Anna');
    const b = await join(code, 'Bruno');
    await credit(dealer, sid, a.participantId, 300);
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/transfer`)
        .send({ fromId: a.participantId, toId: b.participantId, amount: 301, reason: 'Cambio posto' }),
      'INSUFFICIENT_FUNDS',
    );
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/transfer`)
        .send({ fromId: a.participantId, toId: b.participantId, amount: 120, reason: 'Cambio posto' }),
    );
    const bal = await balances(dealer, sid);
    expect(bal[a.participantId].available).toBe(180);
    expect(bal[b.participantId].available).toBe(120);
    await assertIntegrity(dealer, sid);
  });
});

describe('storni', () => {
  it('storna un’assegnazione errata con una nuova operazione, una sola volta', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 1000);
    const [entry] = ok(await dealer.get(`/api/sessions/${sid}/ledger?participantId=${p.participantId}`));
    expect(entry.reversible).toBe(true);
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/reverse`)
        .send({ operationId: entry.operationId, reason: 'Importo sbagliato' }),
    );
    expect((await balances(dealer, sid))[p.participantId].total).toBe(0);
    const again = await dealer
      .post(`/api/sessions/${sid}/ledger/reverse`)
      .send({ operationId: entry.operationId, reason: 'Di nuovo' });
    expect(again.status).toBeGreaterThanOrEqual(400);
    const ledger = ok(await dealer.get(`/api/sessions/${sid}/ledger?participantId=${p.participantId}`));
    expect(ledger.map((e) => e.type).sort()).toEqual(['CREDIT', 'REVERSAL']);
    expect(ledger.find((e) => e.type === 'CREDIT').status).toBe('REVERSED');
    await assertIntegrity(dealer, sid);
  });

  it('non permette di stornare fiches già spese o impegnate in una mano', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    const entry = ok(
      await dealer.get(`/api/sessions/${sid}/ledger?participantId=${p.participantId}&type=CREDIT`),
    )[0];
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/debit`)
        .send({ participantId: p.participantId, amount: 60, reason: 'Ritiro fiches' }),
    );
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/reverse`)
        .send({ operationId: entry.operationId, reason: 'Errore' }),
      'INSUFFICIENT_FUNDS',
    );
    await start(dealer, sid);
    ok(await p.agent.post('/api/play/bj/bet').send({ amount: 40 }));
    // A mano in corso le fiches del giocatore non possono essere ridotte
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/reverse`)
        .send({ operationId: entry.operationId, reason: 'Errore' }),
      'INVALID_STATE',
    );
    await assertIntegrity(dealer, sid);
  });
});

describe('stesse fiches a tutti', () => {
  const creditAll = (body) => dealer.post(`/api/sessions/${sid}/ledger/credit-all`).send(body);

  it('tutti i giocatori al tavolo ricevono lo stesso importo, ognuno con il proprio movimento', async () => {
    const [a, b, gone] = [await join(code, 'Anna'), await join(code, 'Bruno'), await join(code, 'Carla')];
    ok(await gone.agent.post('/api/play/leave'));
    expect(ok(await creditAll({ kind: 'BONUS', amount: 200 }))).toEqual({ players: 2, amount: 200 });
    ok(await creditAll({ kind: 'TOPUP', chips: [{ value: 25, count: 4 }] }));
    const bal = await balances(dealer, sid);
    expect([a, b, gone].map((p) => bal[p.participantId].total)).toEqual([300, 300, 0]);
    expect(await db.operations.count({ sessionId: sid })).toBe(4);
    await assertIntegrity(dealer, sid);
  });

  it('senza giocatori o senza importo viene rifiutata', async () => {
    expectError(await creditAll({ amount: 100 }), 'INVALID_STATE');
    await join(code, 'Anna');
    expectError(await creditAll({}), 'VALIDATION');
  });
});

describe('duplicati e concorrenza', () => {
  it('la stessa richiesta inviata due volte (doppio clic) produce un solo movimento', async () => {
    const p = await join(code, 'Anna');
    const send = () =>
      dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .set('Idempotency-Key', 'conferma-assegnazione-0001')
        .send({ participantId: p.participantId, amount: 250, kind: 'BONUS' });
    const [r1, r2] = await Promise.all([send(), send()]);
    const r3 = await send();
    for (const r of [r1, r2, r3]) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r2.body).toEqual(r1.body);
    expect((await balances(dealer, sid))[p.participantId].available).toBe(250);
    expect(await db.transactions.count({ participantId: p.participantId })).toBe(1);
  });

  it('due puntate simultanee non possono spendere le stesse fiches', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    await start(dealer, sid);
    const results = await Promise.all([
      p.agent.post('/api/play/bj/bet').send({ amount: 100 }),
      p.agent.post('/api/play/bj/bet').send({ amount: 100 }),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expectError(
      results.find((r) => r.status !== 200),
      'INSUFFICIENT_FUNDS',
    );
    expect((await balances(dealer, sid))[p.participantId]).toEqual({ available: 0, locked: 100, total: 100 });
    await assertIntegrity(dealer, sid);
  });

  it('prelievi concorrenti: esattamente quelli coperti dal saldo vanno a buon fine', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 1300);
    const rs = await Promise.all(
      Array.from({ length: 10 }, () =>
        dealer
          .post(`/api/sessions/${sid}/ledger/debit`)
          .send({ participantId: p.participantId, amount: 200, reason: 'Ritiro' }),
      ),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(6);
    expect(rs.filter((r) => r.body?.error?.code === 'INSUFFICIENT_FUNDS')).toHaveLength(4);
    expect((await balances(dealer, sid))[p.participantId].available).toBe(100);
    await assertIntegrity(dealer, sid);
  });

  it('più assegnazioni nello stesso istante non corrompono i saldi', async () => {
    const p = await join(code, 'Anna');
    await Promise.all(
      Array.from({ length: 8 }, () => credit(dealer, sid, p.participantId, 10)),
    );
    expect((await balances(dealer, sid))[p.participantId].available).toBe(80);
    await assertIntegrity(dealer, sid);
  });
});

describe('protezioni a livello di database', () => {
  it('il registro è in sola aggiunta: modifiche e cancellazioni vengono rifiutate', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    await expect(db.raw(`UPDATE ledger_transactions SET amount = 1`)).rejects.toThrow();
    await expect(db.raw(`DELETE FROM ledger_postings`)).rejects.toThrow();
    await expect(db.raw(`DELETE FROM ledger_operations`)).rejects.toThrow();
  });

  it('un saldo non può diventare negativo nemmeno con scritture dirette', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    await expect(
      db.raw(`UPDATE accounts SET balance = -1 WHERE participant_id = $1`, p.participantId),
    ).rejects.toThrow();
  });

  it('una transazione sbilanciata viene rifiutata al commit', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 100);
    const acc = await db.accounts.one({ participantId: p.participantId, kind: 'AVAILABLE' });
    const tx = await db.transactions.one({ participantId: p.participantId });
    await expect(
      db.transaction(async (t) => {
        await t.postings.insert({ transactionId: tx.id, accountId: acc.id, delta: 5 });
      }),
    ).rejects.toThrow();
    expect((await balances(dealer, sid))[p.participantId].available).toBe(100);
  });

  it('il controllo d’integrità di tutto il sistema (script di manutenzione) è pulito dopo molte operazioni', async () => {
    const p = await join(code, 'Anna');
    await credit(dealer, sid, p.participantId, 500);
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/debit`)
        .send({ participantId: p.participantId, amount: 50, reason: 'Ritiro' }),
    );
    const r = await checkAllIntegrity();
    expect(r.issues).toEqual([]);
  });
});

describe('dispositivi', () => {
  it('un giocatore non può assegnarsi fiches da solo', async () => {
    const p = await join(code, 'Anna');
    expectError(
      await p.agent
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: p.participantId, amount: 100 }),
      'UNAUTHENTICATED',
    );
    const anon = device();
    expectError(
      await anon
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: p.participantId, amount: 100 }),
      'UNAUTHENTICATED',
    );
  });
});

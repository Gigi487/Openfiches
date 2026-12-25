// Poker end-to-end sulle API: puntate, all-in, side pot, piatti divisi, annullamenti, torneo.
import { beforeEach, describe, expect, it } from '../kit.js';
import {
  assertIntegrity,
  balances,
  createSession,
  credit,
  dealerView,
  expectError,
  join,
  dealerDevice,
  ok,
  resetDb,
  start,
  sum,
} from '../helpers.js';

let dealer;
let sid;
let code;
const agents = {};
const ids = {};

async function seatPlayers(stacks) {
  for (const [name, amount] of Object.entries(stacks)) {
    const p = await join(code, `Player ${name}`);
    agents[p.participantId] = p.agent;
    ids[name] = p.participantId;
    if (amount > 0) await credit(dealer, sid, p.participantId, amount);
  }
}

async function toAct() {
  const v = await dealerView(dealer, sid);
  return v.poker.toActParticipantId;
}

/** L'azione viene inviata dal telefono del giocatore di turno. */
async function act(type, amount) {
  const pid = await toAct();
  expect(pid, 'nessun giocatore di turno').toBeTruthy();
  return agents[pid].post('/api/play/poker/action').send(amount === undefined ? { type } : { type, amount });
}

beforeEach(async () => {
  await resetDb();
  dealer = dealerDevice();
  ({ id: sid, code } = await createSession(dealer, 'POKER', {
    smallBlind: 5,
    bigBlind: 10,
    minBet: 10,
    buyInMin: 0,
    buyInMax: 0,
  }));
  for (const k of Object.keys(agents)) delete agents[k];
});

describe('side pot', () => {
  it('A 100, B 250, C 500 tutti all-in: principale 300, laterale 300, 250 restituiti a C', async () => {
    // Ordine di ingresso: C siede al posto 1 (bottone, primo a parlare in tre), poi A e B
    await seatPlayers({ C: 500, A: 100, B: 250 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    expect(await toAct()).toBe(ids.C);
    ok(await act('ALL_IN')); // C punta 500
    ok(await act('ALL_IN')); // A: all-in per 100, inferiore alla puntata richiesta
    ok(await act('ALL_IN')); // B: all-in per 250
    expect(await toAct()).toBeNull();
    ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({ toShowdown: true }));
    const v = await dealerView(dealer, sid);
    expect(v.poker.street).toBe('SHOWDOWN');
    expect(v.poker.pots.map((p) => p.amount)).toEqual([300, 300]);
    expect(new Set(v.poker.pots[0].eligible)).toEqual(new Set([ids.A, ids.B, ids.C]));
    expect(new Set(v.poker.pots[1].eligible)).toEqual(new Set([ids.B, ids.C]));
    expect(v.poker.refunds).toEqual([{ participantId: ids.C, amount: 250 }]);

    // A non può vincere il piatto laterale
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: [{ winners: [ids.A] }, { winners: [ids.A] }] }),
      'ILLEGAL_ACTION',
    );
    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: [{ winners: [ids.A] }, { winners: [ids.B] }] }),
    );
    let b = await balances(dealer, sid);
    expect([b[ids.A].total, b[ids.B].total, b[ids.C].total]).toEqual([300, 300, 250]);
    expect(sum(Object.values(b).map((x) => x.locked))).toBe(0);
    await assertIntegrity(dealer, sid);

    // Risultato confermato per errore: si annulla e si registra quello corretto
    ok(
      await dealer.post(`/api/sessions/${sid}/poker/undo-settlement`).send({ reason: 'Vincitore sbagliato' }),
    );
    b = await balances(dealer, sid);
    expect([b[ids.A].locked, b[ids.B].locked, b[ids.C].locked]).toEqual([100, 250, 500]);
    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: [{ winners: [ids.C] }, { winners: [ids.C] }] }),
    );
    b = await balances(dealer, sid);
    expect([b[ids.A].total, b[ids.B].total, b[ids.C].total]).toEqual([0, 0, 850]);
    await assertIntegrity(dealer, sid);
  });

  it('piatto diviso con resto indivisibile e divisione percentuale', async () => {
    await seatPlayers({ A: 101, B: 101, C: 101 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    for (let i = 0; i < 3; i++) ok(await act('ALL_IN'));
    ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({ toShowdown: true }));
    const v = await dealerView(dealer, sid);
    expect(v.poker.pots).toHaveLength(1);
    expect(v.poker.pots[0].amount).toBe(303);
    ok(await dealer.post(`/api/sessions/${sid}/poker/settle`).send({ pots: [{ winners: [ids.A, ids.B] }] }));
    const b = await balances(dealer, sid);
    expect(b[ids.A].total + b[ids.B].total).toBe(303);
    expect(Math.abs(b[ids.A].total - b[ids.B].total)).toBe(1);
    expect(b[ids.C].total).toBe(0);
    await assertIntegrity(dealer, sid);

    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/undo-settlement`)
        .send({ reason: 'Divisione concordata diversa' }),
    );
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: [{ winners: [ids.A, ids.B], shares: [70, 20] }] }),
      'VALIDATION',
    );
    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: [{ winners: [ids.A, ids.B], shares: [70, 30] }] }),
    );
    const b2 = await balances(dealer, sid);
    expect(b2[ids.A].total + b2[ids.B].total).toBe(303);
    expect(b2[ids.A].total).toBeGreaterThanOrEqual(212);
    await assertIntegrity(dealer, sid);
  });
});

describe('svolgimento della mano', () => {
  it('fold di tutti: il big blind vince i bui senza showdown e la puntata non contestata torna indietro', async () => {
    await seatPlayers({ A: 1000, B: 1000, C: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    ok(await act('FOLD'));
    ok(await act('FOLD'));
    const v = await dealerView(dealer, sid);
    expect(v.poker.status).toBe('SETTLED');
    const b = await balances(dealer, sid);
    expect(sum(Object.values(b).map((x) => x.total))).toBe(3000);
    expect(sum(Object.values(b).map((x) => x.locked))).toBe(0);
    expect(
      Object.values(b)
        .map((x) => x.total)
        .sort(),
    ).toEqual([1000, 1005, 995].sort());
    await assertIntegrity(dealer, sid);
  });

  it('validazioni: fuori turno, check non consentito, puntata oltre lo stack, rilancio troppo piccolo', async () => {
    await seatPlayers({ A: 1000, B: 1000, C: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const current = await toAct();
    const other = Object.keys(agents).find((p) => p !== current);
    expectError(await agents[other].post('/api/play/poker/action').send({ type: 'CALL' }), 'NOT_YOUR_TURN');
    expectError(await act('CHECK'), 'ILLEGAL_ACTION');
    expect((await act('RAISE', 5000)).status).toBeGreaterThanOrEqual(400);
    expectError(await act('RAISE', 15), 'ILLEGAL_ACTION');
    ok(await act('RAISE', 30));
    const v = await dealerView(dealer, sid);
    expect(v.poker.currentBet).toBe(30);
    await assertIntegrity(dealer, sid);
  });

  it('il giocatore vede solo le azioni consentite e l’importo per vedere', async () => {
    await seatPlayers({ A: 1000, B: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const pid = await toAct();
    const pv = ok(await agents[pid].get('/api/play/state'));
    expect(pv.poker.isMyTurn).toBe(true);
    expect(pv.poker.toCall).toBe(5);
    expect(pv.poker.allowed.map((a) => a.type)).toEqual(
      expect.arrayContaining(['FOLD', 'CALL', 'RAISE', 'ALL_IN']),
    );
    expect(pv.poker.allowed.map((a) => a.type)).not.toContain('CHECK');
  });

  it('heads-up fino allo showdown con avanzamento delle strade', async () => {
    await seatPlayers({ A: 500, B: 500 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    ok(await act('CALL'));
    ok(await act('CHECK'));
    for (const street of ['FLOP', 'TURN', 'RIVER']) {
      expect(ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({})).street).toBe(street);
      ok(await act('BET', 20));
      ok(await act('CALL'));
    }
    ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({}));
    const v = await dealerView(dealer, sid);
    expect(v.poker.street).toBe('SHOWDOWN');
    expect(v.poker.potTotal).toBe(140);
    ok(await dealer.post(`/api/sessions/${sid}/poker/settle`).send({ pots: [{ winners: [ids.B] }] }));
    const b = await balances(dealer, sid);
    expect([b[ids.A].total, b[ids.B].total]).toEqual([430, 570]);
    await assertIntegrity(dealer, sid);
  });

  it('il dealer annulla l’ultima azione e poi l’intera mano: le fiches tornano esattamente', async () => {
    await seatPlayers({ A: 1000, B: 1000, C: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const raiser = await toAct();
    ok(await act('RAISE', 100));
    expect((await balances(dealer, sid))[raiser].locked).toBe(100);
    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/undo-action`)
        .send({ reason: 'Rilancio inserito per errore' }),
    );
    expect((await balances(dealer, sid))[raiser].locked).toBe(0);
    expect(await toAct()).toBe(raiser);
    ok(await act('CALL'));
    ok(await dealer.post(`/api/sessions/${sid}/poker/void`).send({ reason: 'Mazzo da rifare' }));
    const b = await balances(dealer, sid);
    for (const x of Object.values(b)) expect(x).toEqual({ available: 1000, locked: 0, total: 1000 });
    await assertIntegrity(dealer, sid);
  });

  it('doppio clic sull’azione: una sola registrazione', async () => {
    await seatPlayers({ A: 1000, B: 1000, C: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const pid = await toAct();
    const send = () =>
      agents[pid]
        .post('/api/play/poker/action')
        .set('Idempotency-Key', 'azione-raise-0001')
        .send({ type: 'RAISE', amount: 40 });
    const [r1, r2] = await Promise.all([send(), send()]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect((await balances(dealer, sid))[pid].locked).toBe(40);
    const v = await dealerView(dealer, sid);
    expect(v.poker.log.filter((l) => l.participantId === pid && l.type === 'RAISE')).toHaveLength(1);
  });

  it('giocatore che abbandona durante la mano: le sue puntate restano nel piatto, il turno passa', async () => {
    await seatPlayers({ A: 1000, B: 1000, C: 1000 });
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const first = await toAct();
    ok(await act('RAISE', 50));
    ok(await agents[first].post('/api/play/leave'));
    const v = await dealerView(dealer, sid);
    const seat = v.poker.seats.find((s) => s.participantId === first);
    expect(seat.totalBet).toBe(50);
    expect(v.poker.toActParticipantId).not.toBe(first);
    expect(seat.folded).toBe(true);
    const sb = v.poker.toActParticipantId;
    ok(await act('FOLD'));
    const b = await balances(dealer, sid);
    expect(b[first].total).toBe(950);
    expect(b[sb].total).toBe(995);
    expect(sum(Object.values(b).map((x) => x.locked))).toBe(0);
    expect(sum(Object.values(b).map((x) => x.total))).toBe(3000);
    await assertIntegrity(dealer, sid);
  });
});

describe('torneo', () => {
  it('stack automatici, eliminazione, classifica finale e premi virtuali', async () => {
    ok(await dealer.post(`/api/sessions/${sid}/close`).send({}));
    ({ id: sid, code } = await createSession(dealer, 'POKER', {
      mode: 'TOURNAMENT',
      startingStack: 1000,
      smallBlind: 10,
      bigBlind: 20,
      blindLevels: [{ smallBlind: 10, bigBlind: 20, ante: 0, minutes: 10 }],
      prizes: { pool: 100, percentages: [70, 30] },
      rebuy: { enabled: false, amount: 1000, maxPerPlayer: 1, untilLevel: 1 },
    }));
    await seatPlayers({ A: 0, B: 0, C: 0 });
    let b = await balances(dealer, sid);
    expect(Object.values(b).map((x) => x.total)).toEqual([1000, 1000, 1000]);
    expectError(
      await dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: ids.A, amount: 100, kind: 'BUY_IN' }),
      'INVALID_STATE',
    );
    await start(dealer, sid);
    // Mano 1: A e B all-in, C fold → A vince tutto, B eliminato
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    while (await toAct()) {
      const pid = await toAct();
      ok(await agents[pid].post('/api/play/poker/action').send({ type: pid === ids.C ? 'FOLD' : 'ALL_IN' }));
    }
    ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({ toShowdown: true }));
    ok(await dealer.post(`/api/sessions/${sid}/poker/settle`).send({ pots: [{ winners: [ids.A] }] }));
    let v = await dealerView(dealer, sid);
    expect(v.participants.find((p) => p.id === ids.B).status).toBe('ELIMINATED');
    expect(v.participants.find((p) => p.id === ids.B).finishPosition).toBe(3);
    // Mano 2: A e C all-in → C eliminato, A vince il torneo
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    while (await toAct()) ok(await act('ALL_IN'));
    ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({ toShowdown: true }));
    v = await dealerView(dealer, sid);
    ok(
      await dealer
        .post(`/api/sessions/${sid}/poker/settle`)
        .send({ pots: v.poker.pots.map(() => ({ winners: [ids.A] })) }),
    );
    v = await dealerView(dealer, sid);
    expect(v.participants.find((p) => p.id === ids.C).finishPosition).toBe(2);
    expect(v.participants.find((p) => p.id === ids.A).finishPosition).toBe(1);
    expect(v.tournament).toBeTruthy();
    b = await balances(dealer, sid);
    expect(b[ids.A].total).toBe(3000);
    expectError(await dealer.post(`/api/sessions/${sid}/poker/hands`), 'INVALID_STATE');
    await assertIntegrity(dealer, sid);
  });

  it('chiusura con rebuy ancora aperti: vince chi ha le fiches e conta l’ordine di uscita', async () => {
    ok(await dealer.post(`/api/sessions/${sid}/close`).send({}));
    ({ id: sid, code } = await createSession(dealer, 'POKER', {
      mode: 'TOURNAMENT',
      startingStack: 1000,
      smallBlind: 10,
      bigBlind: 20,
      blindLevels: [{ smallBlind: 10, bigBlind: 20, ante: 0, minutes: 10 }],
      prizes: { pool: 100, percentages: [70, 30] },
      rebuy: { enabled: true, amount: 1000, maxPerPlayer: 1, untilLevel: 1 },
    }));
    await seatPlayers({ A: 0, B: 0, C: 0 });
    await start(dealer, sid);
    const allInWonByA = async () => {
      ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
      while (await toAct()) {
        const { poker } = await dealerView(dealer, sid);
        const pid = await toAct();
        const can = poker.legal?.actions?.map((x) => x.type ?? x) ?? ['ALL_IN'];
        ok(
          await agents[pid]
            .post('/api/play/poker/action')
            .send({ type: can.includes('ALL_IN') ? 'ALL_IN' : 'CALL' }),
        );
      }
      ok(await dealer.post(`/api/sessions/${sid}/poker/advance`).send({ toShowdown: true }));
      const v = await dealerView(dealer, sid);
      ok(
        await dealer
          .post(`/api/sessions/${sid}/poker/settle`)
          .send({ pots: v.poker.pots.map(() => ({ winners: [ids.A] })) }),
      );
    };
    await allInWonByA(); // B e C restano senza fiches, entrambi con un rebuy disponibile
    ok(
      await dealer
        .post(`/api/sessions/${sid}/ledger/credit`)
        .send({ participantId: ids.B, amount: 1000, kind: 'REBUY' }),
    );
    await allInWonByA(); // B esaurisce il rebuy; C non è mai rientrato
    ok(await dealer.post(`/api/sessions/${sid}/close`).send({}));
    const { ranking } = ok(await dealer.get(`/api/sessions/${sid}/summary`));
    expect(ranking.map((r) => [r.participantId, r.position, r.prize])).toEqual([
      [ids.A, 1, 70],
      [ids.B, 2, 30],
      [ids.C, 3, 0],
    ]);
  });
});

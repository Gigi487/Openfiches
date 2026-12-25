// Blackjack end-to-end sulle API: puntate e scelte dal telefono, esiti del dealer, pagamenti, correzioni.
import { db } from '../../server/db.js';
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
  playerView,
  resetDb,
  start,
} from '../helpers.js';

let dealer;
let sid;
let code;
const ids = {};
const phones = {};

/** Tavolo già avviato: le puntate sono aperte. Senza assicurazione, salvo diversa indicazione. */
async function setup(config, players) {
  ({ id: sid, code } = await createSession(dealer, 'BLACKJACK', {
    minBet: 10,
    maxBet: 500,
    insurance: false,
    ...config,
  }));
  for (const [name, amount] of Object.entries(players)) {
    const p = await join(code, name);
    ids[name] = p.participantId;
    phones[name] = p.agent;
    await credit(dealer, sid, p.participantId, amount);
  }
  await start(dealer, sid);
}

const round = async () => (await dealerView(dealer, sid)).blackjack;
const handOf = async (name, i = 0) => (await round()).hands.filter((h) => h.participantId === ids[name])[i];
const total = async (name) => (await balances(dealer, sid))[ids[name]];
const dealerPost = (path, body = {}) => dealer.post(`/api/sessions/${sid}/bj/${path}`).send(body);
const bet = (name, amount) => phones[name].post('/api/play/bj/bet').send({ amount });
const action = async (name, type, extra = {}, i = 0) =>
  phones[name].post('/api/play/bj/action').send({ handId: (await handOf(name, i)).id, type, ...extra });
const outcome = async (name, value, i = 0) =>
  dealerPost('outcome', { handId: (await handOf(name, i)).id, outcome: value });

beforeEach(async () => {
  await resetDb();
  dealer = dealerDevice();
});

describe('puntate', () => {
  it('avviando il tavolo le puntate sono già aperte; limiti, saldo e fase chiusa', async () => {
    await setup({}, { Anna: 300 });
    expect(await round()).toMatchObject({ phase: 'BETTING', roundNumber: 1 });
    expectError(await bet('Anna', 5), 'ILLEGAL_ACTION');
    expectError(await bet('Anna', 600), 'ILLEGAL_ACTION');
    expectError(await bet('Anna', 400), 'INSUFFICIENT_FUNDS');
    ok(await bet('Anna', 100));
    expect(await total('Anna')).toEqual({ available: 200, locked: 100, total: 300 });
    expectError(await bet('Anna', 50), 'ILLEGAL_ACTION');
    expect((await playerView(phones.Anna)).blackjack).toMatchObject({ canBet: false, minBet: 10, maxBet: 500 });
    ok(await dealerPost('close-betting'));
    expectError(await bet('Anna', 50), 'INVALID_STATE');
  });

  it('il giocatore ritira la propria puntata finché il dealer non chiude', async () => {
    await setup({}, { Anna: 300, Bruno: 300 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 100));
    const { id: handId } = await handOf('Anna');
    expectError(await phones.Bruno.post('/api/play/bj/cancel-bet').send({ handId }), 'FORBIDDEN');
    ok(await phones.Anna.post('/api/play/bj/cancel-bet').send({ handId }));
    expect(await total('Anna')).toEqual({ available: 300, locked: 0, total: 300 });
    ok(await bet('Anna', 50));
    ok(await dealerPost('close-betting'));
    const again = { handId: (await handOf('Anna')).id };
    expectError(await phones.Anna.post('/api/play/bj/cancel-bet').send(again), 'INVALID_STATE');
    await assertIntegrity(dealer, sid);
  });

  it('sospendere un tavolo senza puntate non lascia mani vuote; alla ripresa si riaprono', async () => {
    await setup({}, { Anna: 300 });
    ok(await dealer.post(`/api/sessions/${sid}/pause`));
    expect(await round()).toBe(null);
    expect(await db.rounds.count({ sessionId: sid })).toBe(0);
    ok(await dealer.post(`/api/sessions/${sid}/resume`));
    expect(await round()).toMatchObject({ phase: 'BETTING', roundNumber: 1 });
  });
});

describe('scelte dei giocatori', () => {
  it('sceglie solo il giocatore, sulla propria mano: il dealer non ha comandi per farlo', async () => {
    await setup({}, { Anna: 500, Bruno: 500 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    const { id: handId } = await handOf('Anna');
    expectError(await phones.Bruno.post('/api/play/bj/action').send({ handId, type: 'DOUBLE' }), 'FORBIDDEN');
    expect((await dealerPost('action', { handId, type: 'DOUBLE' })).status).toBe(404);
    // Carta e stai si dicono al tavolo: il server non le accetta
    for (const type of ['HIT', 'STAND']) expectError(await action('Anna', type), 'VALIDATION');
    // Nessun turno: Bruno può raddoppiare prima di Anna
    ok(await action('Bruno', 'DOUBLE'));
    expect((await round()).phase).toBe('PLAYING');
    ok(await action('Anna', 'DOUBLE'));
    expect((await round()).phase).toBe('SETTLEMENT'); // nessuno ha più scelte: tocca al banco da solo
  });

  it('split e raddoppio impegnano altre fiches; senza saldo vengono rifiutati', async () => {
    await setup({}, { Anna: 1000, Bruno: 100 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    expectError(await action('Bruno', 'SPLIT'), 'INSUFFICIENT_FUNDS');
    expectError(await action('Bruno', 'DOUBLE'), 'INSUFFICIENT_FUNDS');
    ok(await action('Anna', 'SPLIT'));
    expect(await total('Anna')).toMatchObject({ locked: 200 });
    ok(await action('Anna', 'DOUBLE'));
    expect(await total('Anna')).toMatchObject({ locked: 300 });
    ok(await dealerPost('close-playing'));
    expectError(await action('Anna', 'DOUBLE', {}, 1), 'INVALID_STATE'); // tocca al banco: troppo tardi
    ok(await dealerPost('outcome-all', { outcome: 'WIN' }));
    expect((await total('Anna')).total).toBe(1300);
    expect((await total('Bruno')).total).toBe(200);
    await assertIntegrity(dealer, sid);
  });

  it('il dealer annulla l’ultima azione: le fiches impegnate tornano come prima', async () => {
    await setup({}, { Anna: 1000, Bruno: 1000 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    ok(await action('Anna', 'DOUBLE'));
    ok(await dealerPost('undo-action', { reason: 'Raddoppio non richiesto' }));
    expect(await total('Anna')).toMatchObject({ locked: 100, available: 900 });
    expect((await handOf('Anna')).status).toBe('ACTIVE');
    await assertIntegrity(dealer, sid);
  });

  it('la resa dell’unico giocatore chiude la mano da sola', async () => {
    await setup({ surrender: 'LATE' }, { Anna: 1000 });
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    ok(await action('Anna', 'SURRENDER'));
    expect(await round()).toMatchObject({ phase: 'BETTING', roundNumber: 2 });
    expect((await total('Anna')).total).toBe(950);
    await assertIntegrity(dealer, sid);
  });

  it('chi lascia durante le puntate viene rimborsato; a mano iniziata non la blocca', async () => {
    await setup({}, { Anna: 500, Bruno: 500 });
    ok(await bet('Anna', 100));
    ok(await phones.Anna.post('/api/play/leave'));
    expect(await total('Anna')).toEqual({ available: 500, locked: 0, total: 500 });
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    ok(await phones.Bruno.post('/api/play/leave'));
    expect((await round()).phase).toBe('SETTLEMENT');
    ok(await outcome('Bruno', 'LOSS'));
    expect((await total('Bruno')).total).toBe(400);
    await assertIntegrity(dealer, sid);
  });
});

describe('esiti e pagamenti', () => {
  it('Blackjack 3:2 pagato subito, poi «Paga tutti» agli altri: le puntate si riaprono da sole', async () => {
    await setup({}, { Anna: 1000, Bruno: 1000, Carla: 1000 });
    for (const n of ['Anna', 'Bruno', 'Carla']) ok(await bet(n, 100));
    ok(await dealerPost('close-betting'));
    ok(await outcome('Anna', 'BLACKJACK'));
    expect((await handOf('Anna')).payout).toEqual({ returned: 250, profit: 150 });
    expectError(await action('Anna', 'DOUBLE'), 'INVALID_STATE');
    ok(await outcome('Carla', 'LOSS')); // ha sballato
    expectError(await dealerPost('outcome-all', { outcome: 'WIN' }), 'INVALID_STATE'); // non tocca ancora al banco
    ok(await dealerPost('close-playing'));
    expect((await round()).phase).toBe('SETTLEMENT');
    ok(await dealerPost('outcome-all', { outcome: 'WIN' }));
    expect((await total('Anna')).total).toBe(1150);
    expect((await total('Bruno')).total).toBe(1100);
    expect((await total('Carla')).total).toBe(900);
    const v = await dealerView(dealer, sid);
    expect(v.blackjack).toMatchObject({ phase: 'BETTING', roundNumber: 2, hands: [] });
    expect(v.lastBlackjack.roundNumber).toBe(1);
    expect(v.lastBlackjack.players.map((p) => [p.nickname, p.net])).toEqual([
      ['Anna', 150],
      ['Bruno', 100],
      ['Carla', -100],
    ]);
    expect(ok(await phones.Anna.get('/api/play/results'))[0]).toMatchObject({ net: 150 });
    await assertIntegrity(dealer, sid);
  });

  it('esito corretto prima dell’ultimo, push, e pagamento 6:5 arrotondato per difetto', async () => {
    await setup({ blackjackPayout: '6:5' }, { Anna: 1000, Bruno: 1000 });
    ok(await bet('Anna', 55));
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    ok(await outcome('Anna', 'LOSS'));
    ok(await outcome('Anna', 'BLACKJACK'));
    ok(await outcome('Bruno', 'PUSH'));
    expect((await total('Anna')).total).toBe(1066); // 55 × 6/5 = 66
    expect((await total('Bruno')).total).toBe(1000);
  });

  it('due «Paga tutti» insieme pagano una volta sola', async () => {
    await setup({}, { Anna: 1000 });
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    ok(await dealerPost('close-playing'));
    const results = await Promise.all([1, 2, 3].map(() => dealerPost('outcome-all', { outcome: 'WIN' })));
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect((await total('Anna')).total).toBe(1100);
    await assertIntegrity(dealer, sid);
  });

  it('pagamenti annullati per errore: storno registrato, correzione e conferma', async () => {
    await setup({}, { Anna: 1000, Bruno: 1000 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 200));
    ok(await dealerPost('close-betting'));
    ok(await dealerPost('close-playing'));
    ok(await dealerPost('outcome-all', { outcome: 'WIN' }));
    ok(await bet('Anna', 50)); // la mano nuova è già aperta: la puntata va restituita
    expect((await dealerView(dealer, sid)).canUndoSettlement).toBe(true);
    ok(await dealerPost('undo-settlement', { reason: 'Bruno aveva perso' }));
    expect(await total('Anna')).toEqual({ available: 900, locked: 100, total: 1000 });
    expect(await total('Bruno')).toEqual({ available: 800, locked: 200, total: 1000 });
    ok(await outcome('Bruno', 'LOSS'));
    expect(await round()).toMatchObject({ phase: 'SETTLEMENT', reopened: true, roundNumber: 1 });
    ok(await dealerPost('settle'));
    expect((await total('Anna')).total).toBe(1100);
    expect((await total('Bruno')).total).toBe(800);
    expect((await round()).phase).toBe('BETTING');
    // Le mani corrette contano una volta sola nei risultati
    expect(await db.results.count({ sessionId: sid })).toBe(2);
    await assertIntegrity(dealer, sid);
  });

  it('la mano precedente non si corregge più quando quella nuova è iniziata', async () => {
    await setup({}, { Anna: 1000 });
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    ok(await outcome('Anna', 'LOSS'));
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    expect((await dealerView(dealer, sid)).canUndoSettlement).toBe(false);
    expectError(await dealerPost('undo-settlement', { reason: 'troppo tardi' }), 'INVALID_STATE');
  });

  it('annullare la mano restituisce le puntate e riapre', async () => {
    await setup({}, { Anna: 1000 });
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    ok(await action('Anna', 'DOUBLE'));
    ok(await dealerPost('void', { reason: 'Carte scoperte' }));
    expect(await total('Anna')).toEqual({ available: 1000, locked: 0, total: 1000 });
    expect(await round()).toMatchObject({ phase: 'BETTING', roundNumber: 2 });
    await assertIntegrity(dealer, sid);
  });
});

describe('assicurazione', () => {
  it('offerta dal dealer, scelta dai giocatori, Blackjack del banco: paga 2:1', async () => {
    await setup({ insurance: true }, { Anna: 1000, Bruno: 1000 });
    ok(await bet('Anna', 100));
    ok(await bet('Bruno', 100));
    ok(await dealerPost('close-betting'));
    expect((await round()).phase).toBe('INSURANCE_ASK');
    ok(await dealerPost('offer-insurance', { offer: true }));
    expect((await playerView(phones.Anna)).blackjack.handActions[0]).toMatchObject({
      actions: ['INSURANCE', 'NO_INSURANCE'],
      insuranceMax: 50,
    });
    expectError(await action('Anna', 'INSURANCE', { amount: 60 }), 'ILLEGAL_ACTION');
    ok(await action('Anna', 'INSURANCE', { amount: 50 }));
    ok(await action('Bruno', 'NO_INSURANCE'));
    expect(await total('Anna')).toMatchObject({ locked: 150 });
    expect((await round()).phase).toBe('DEALER_CHECK');
    ok(await dealerPost('dealer-blackjack', { hasBlackjack: true }));
    expectError(await dealerPost('outcome-all', { outcome: 'WIN' }), 'ILLEGAL_ACTION');
    ok(await dealerPost('outcome-all', { outcome: 'LOSS' }));
    expect((await total('Anna')).total).toBe(1000); // in pari
    expect((await total('Bruno')).total).toBe(900);
    await assertIntegrity(dealer, sid);
  });

  it('persa quando il banco non ha Blackjack: la mano prosegue', async () => {
    await setup({ insurance: true }, { Anna: 1000 });
    ok(await bet('Anna', 100));
    ok(await dealerPost('close-betting'));
    ok(await dealerPost('offer-insurance', { offer: true }));
    ok(await action('Anna', 'INSURANCE', { amount: 50 }));
    ok(await dealerPost('dealer-blackjack', { hasBlackjack: false }));
    ok(await outcome('Anna', 'WIN'));
    expect((await total('Anna')).total).toBe(1050);
    expect((await dealerView(dealer, sid)).lastBlackjack.players[0].net).toBe(50);
    await assertIntegrity(dealer, sid);
  });
});

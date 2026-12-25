// Permessi senza account né password: il dealer è il dispositivo che crea la lobby;
// i giocatori sono dispositivi entrati con codice e nome; chi non ha né l'uno né l'altro non vede nulla.
import { beforeEach, describe, expect, it } from '../kit.js';
import {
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
  ({ id: sid, code } = await createSession(dealer, 'POKER'));
});

describe('creazione della lobby', () => {
  it('chi crea la lobby ne diventa il dealer', async () => {
    const me = ok(await dealer.get('/api/auth/me'));
    expect(me.dealer.lobbies.map((l) => l.id)).toEqual([sid]);
    ok(await dealer.get(`/api/sessions/${sid}`));
  });

  it('una seconda lobby si aggiunge alla prima, sullo stesso dispositivo', async () => {
    const other = await createSession(dealer, 'BLACKJACK');
    const me = ok(await dealer.get('/api/auth/me'));
    expect(me.dealer.lobbies.map((l) => l.id).sort()).toEqual([sid, other.id].sort());
  });

  it('il codice scelto dal dealer è unico; uno occupato viene rifiutato', async () => {
    const create = (body) => dealerDevice().post('/api/lobby').send({ gameType: 'POKER', ...body });
    expect(ok(await create({ name: 'Casa', code: 'casa22' })).code).toBe('CASA22');
    expectError(await create({ name: 'Altra', code: 'CASA22' }), 'CONFLICT');
    expectError(await create({ name: 'Altra', code: 'CA SA' }), 'VALIDATION');
    expectError(await create({}), 'VALIDATION'); // senza nome
  });
});

describe('unico dealer', () => {
  it('un altro dispositivo non gestisce la lobby, nemmeno conoscendone codice e identificativo', async () => {
    const other = dealerDevice();
    const p = await join(code, 'Anna');
    const give = { participantId: p.participantId, amount: 100 };
    expectError(await other.get(`/api/sessions/${sid}`), 'UNAUTHENTICATED');
    expectError(await other.post(`/api/sessions/${sid}/ledger/credit`).send(give), 'UNAUTHENTICATED');
    // Un dispositivo che gestisce un'altra lobby non è autorizzato su questa
    await createSession(other, 'BLACKJACK');
    expectError(await other.get(`/api/sessions/${sid}`), 'FORBIDDEN');
    expectError(await other.post(`/api/sessions/${sid}/pause`), 'FORBIDDEN');
    expect((await other.post('/api/lobby/dealer').send({ code })).status).toBe(404);
  });

  it('il dealer non aggiunge giocatori e non gioca al posto loro', async () => {
    for (const path of ['/participants', '/poker/action', '/bj/action', '/bj/cancel-bet'])
      expect((await dealer.post(`/api/sessions/${sid}${path}`).send({})).status).toBe(404);
  });

  it('lo stesso dispositivo può essere giocatore e dealer: i due accessi restano separati', async () => {
    const p = await join(code, 'Anna', {}, dealer);
    await credit(dealer, sid, p.participantId, 300);
    const me = ok(await dealer.get('/api/auth/me'));
    expect(me.device.participantId).toBe(p.participantId);
    expect(me.dealer.lobbies).toHaveLength(1);
    // Come giocatore continua a vedere solo la propria vista, con il saldo assegnato
    const view = ok(await dealer.get('/api/play/state'));
    expect(view.me.balances.available).toBe(300);
  });
});

describe('protezioni generali', () => {
  it('senza accesso non si legge nulla', async () => {
    const anon = device();
    expectError(await anon.get(`/api/sessions/${sid}`), 'UNAUTHENTICATED');
    expectError(await anon.get('/api/play/state'), 'UNAUTHENTICATED');
    expectError(await anon.get(`/api/export/${sid}/ledger.csv`), 'UNAUTHENTICATED');
  });

  it('le richieste che modificano dati senza header anti-CSRF vengono rifiutate', async () => {
    const r = await dealer.post(`/api/sessions/${sid}/pause`).set('X-Requested-With', 'altro');
    expectError(r, 'FORBIDDEN');
  });

  it('l’amministrazione globale non esiste più', async () => {
    expect((await dealer.get('/api/admin/users')).status).toBe(404);
    expect((await dealer.get('/api/stats/leaderboard')).status).toBe(404);
  });
});

describe('giocatore', () => {
  it('il dispositivo del giocatore vede solo la propria sessione e non può operare per altri', async () => {
    const a = await join(code, 'Anna');
    const b = await join(code, 'Bruno');
    await credit(dealer, sid, a.participantId, 500);
    await credit(dealer, sid, b.participantId, 500);
    const view = ok(await a.agent.get('/api/play/state'));
    expect(view.me.id).toBe(a.participantId);
    const history = ok(await a.agent.get('/api/play/history'));
    expect(history.every((h) => h.participantId === a.participantId)).toBe(true);
    // Nessun endpoint del giocatore accetta l'identità di un altro partecipante
    await start(dealer, sid);
    ok(await dealer.post(`/api/sessions/${sid}/poker/hands`));
    const v = ok(await a.agent.get('/api/play/state'));
    const notMe = v.session.poker.toActParticipantId === a.participantId ? b : a;
    expectError(await notMe.agent.post('/api/play/poker/action').send({ type: 'FOLD' }), 'NOT_YOUR_TURN');
  });

  it('un dispositivo di un’altra lobby non vede questa', async () => {
    const other = await createSession(dealer, 'POKER');
    const x = await join(other.code, 'Zeno');
    const v = ok(await x.agent.get('/api/play/state'));
    expect(v.session.id).toBe(other.id);
    expect(v.session.id).not.toBe(sid);
  });

  it('il giocatore non può modificare saldo né risultati', async () => {
    const a = await join(code, 'Anna');
    for (const path of [
      '/ledger/adjust',
      '/ledger/credit',
      '/poker/settle',
      '/poker/undo-settlement',
      '/close',
    ]) {
      expectError(await a.agent.post(`/api/sessions/${sid}${path}`).send({}), 'UNAUTHENTICATED');
    }
  });
});

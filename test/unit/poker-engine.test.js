import { describe, it, expect } from '../kit.js';
import {
  startHand,
  applyAction,
  advanceStreet,
  allowedActions,
  computePots,
  settleHand,
  splitPot,
  forceFold,
  timeoutAction,
} from '../../server/poker/engine.js';

const now = new Date('2026-12-21T20:00:00Z');

function hand(stacks, opts = {}) {
  return startHand({
    handNumber: 1,
    players: stacks.map((stack, i) => ({ participantId: `P${i}`, nickname: `G${i}`, seat: i + 1, stack })),
    previousButtonSeat: null,
    rotateButton: true,
    smallBlind: 5,
    bigBlind: 10,
    ante: 0,
    structure: 'NO_LIMIT',
    minBet: 10,
    maxBet: 0,
    moveTimeSeconds: 0,
    now,
    ...opts,
  });
}

const act = (h, type, amount) => {
  const pid = h.seats[h.toAct].participantId;
  return applyAction(h, pid, { type, amount }, now).hand;
};

describe('Poker — avvio mano e bui', () => {
  it('posta small e big blind e assegna il turno a UTG', () => {
    const { hand: h, effects } = hand([1000, 1000, 1000]);
    // bottone P0, SB P1, BB P2, primo a parlare P0
    expect(h.seats[1].roundBet).toBe(5);
    expect(h.seats[2].roundBet).toBe(10);
    expect(h.seats[h.toAct].participantId).toBe('P0');
    expect(effects.reduce((a, e) => a + e.amount, 0)).toBe(15);
  });

  it('heads-up: il bottone è small blind e parla per primo pre-flop, per secondo dopo', () => {
    let { hand: h } = hand([1000, 1000]);
    expect(h.sbIndex).toBe(h.buttonIndex);
    expect(h.seats[h.toAct].participantId).toBe('P0');
    h = act(h, 'CALL');
    h = act(h, 'CHECK');
    h = advanceStreet(h, now);
    expect(h.street).toBe('FLOP');
    expect(h.seats[h.toAct].participantId).toBe('P1');
  });

  it('ante: tutti contribuiscono senza contare nella puntata del giro', () => {
    const { hand: h, effects } = hand([1000, 1000, 1000], { ante: 2 });
    expect(h.seats[0].totalBet).toBe(2);
    expect(h.seats[0].roundBet).toBe(0);
    expect(effects.reduce((a, e) => a + e.amount, 0)).toBe(6 + 15);
  });

  it('il big blind corto va all-in per meno', () => {
    const { hand: h } = hand([1000, 1000, 6]);
    expect(h.seats[2].allIn).toBe(true);
    expect(h.seats[2].totalBet).toBe(6);
    expect(h.currentBet).toBe(10);
  });

  it('il bottone ruota al posto successivo', () => {
    const { hand: h } = hand([100, 100, 100], { previousButtonSeat: 1 });
    expect(h.seats[h.buttonIndex].seat).toBe(2);
  });
});

describe('Poker — azioni e limiti', () => {
  it('rifiuta azioni fuori turno', () => {
    const { hand: h } = hand([1000, 1000, 1000]);
    expect(() => applyAction(h, 'P1', { type: 'CALL' }, now)).toThrow(/turno/);
  });

  it('impone il rilancio minimo', () => {
    const { hand: h } = hand([1000, 1000, 1000]);
    expect(() => act(h, 'RAISE', 15)).toThrow(/minimo/i);
    const h2 = act(h, 'RAISE', 20);
    expect(h2.currentBet).toBe(20);
    expect(h2.minRaise).toBe(10);
    // ri-rilancio minimo ora 30
    expect(allowedActions(h2, h2.seats[h2.toAct].participantId).find((a) => a.type === 'RAISE').min).toBe(30);
  });

  it('non permette il check davanti a una puntata', () => {
    const { hand: h } = hand([1000, 1000, 1000]);
    expect(() => act(h, 'CHECK')).toThrow(/check/i);
  });

  it('rispetta la puntata massima configurata', () => {
    const { hand: h } = hand([1000, 1000, 1000], { maxBet: 100 });
    expect(() => act(h, 'RAISE', 150)).toThrow(/massimo/i);
  });

  it('pot limit: il rilancio massimo è il piatto dopo la chiamata', () => {
    const { hand: h } = hand([1000, 1000, 1000], { structure: 'POT_LIMIT' });
    const raise = allowedActions(h, 'P0').find((a) => a.type === 'RAISE');
    // piatto 15, chiamata 10 → piatto 25, massimo "a" 10 + 25 = 35
    expect(raise.max).toBe(35);
  });

  it('un all-in inferiore al rilancio minimo non riapre le puntate a chi ha già agito', () => {
    // bottone P0, SB P1 (35 fiches), BB P2, primo a parlare P3
    let s = hand([1000, 35, 1000, 1000], { previousButtonSeat: 4 }).hand;
    expect(s.seats[s.toAct].participantId).toBe('P3');
    s = act(s, 'RAISE', 30); // P3 rilancia a 30 (rilancio completo di 20)
    s = act(s, 'CALL'); // P0 chiama 30
    s = act(s, 'ALL_IN'); // P1 all-in a 35: rilancio incompleto (+5)
    expect(s.currentBet).toBe(35);
    s = act(s, 'CALL'); // P2 (BB) non aveva ancora agito: può chiamare
    // P3 e P0 hanno già agito e il rilancio era incompleto: solo call o fold
    const p3 = allowedActions(s, s.seats[s.toAct].participantId).map((a) => a.type);
    expect(p3).not.toContain('RAISE');
    expect(p3).toContain('CALL');
  });

  it('timeout: check se possibile, altrimenti fold', () => {
    const { hand: h } = hand([1000, 1000, 1000]);
    const r = timeoutAction(h, now);
    expect(r.hand.seats[0].folded).toBe(true);
  });

  it('se restano in mano un solo giocatore la mano termina (piatto non contestato)', () => {
    let { hand: h } = hand([1000, 1000, 1000]);
    h = act(h, 'FOLD');
    h = act(h, 'FOLD');
    expect(h.street).toBe('COMPLETE');
    const s = settleHand(h, null);
    const bb = s.perPlayer.find((p) => p.participantId === 'P2');
    expect(bb.net).toBe(5);
    // la parte non chiamata del big blind (5) è rimborsata
    expect(s.refunds).toEqual([{ participantId: 'P2', amount: 5 }]);
  });

  it('fold forzato del giocatore di turno passa la mano al successivo', () => {
    const { hand: h } = hand([1000, 1000, 1000]);
    const h2 = forceFold(h, 'P0', now);
    expect(h2.seats[h2.toAct].participantId).toBe('P1');
  });

  it('giro completo e avanzamento fino allo showdown', () => {
    let { hand: h } = hand([1000, 1000, 1000]);
    h = act(h, 'CALL');
    h = act(h, 'CALL');
    h = act(h, 'CHECK');
    expect(h.toAct).toBeNull();
    for (const street of ['FLOP', 'TURN', 'RIVER']) {
      h = advanceStreet(h, now);
      expect(h.street).toBe(street);
      h = act(h, 'CHECK');
      h = act(h, 'CHECK');
      h = act(h, 'CHECK');
    }
    h = advanceStreet(h, now);
    expect(h.street).toBe('SHOWDOWN');
    expect(() => advanceStreet(h, now)).toThrow();
  });
});

describe('Poker — piatti e side pot', () => {
  const seats = (bets) => ({
    seats: bets.map(([participantId, totalBet, folded]) => ({ participantId, totalBet, folded: !!folded })),
  });

  it('esempio A 100, B 250, C 500: piatto principale, side pot e rimborso', () => {
    const { pots, refunds } = computePots(
      seats([
        ['A', 100],
        ['B', 250],
        ['C', 500],
      ]),
    );
    expect(pots).toEqual([
      { amount: 300, eligible: ['A', 'B', 'C'] },
      { amount: 300, eligible: ['B', 'C'] },
    ]);
    expect(refunds).toEqual([{ participantId: 'C', amount: 250 }]);
  });

  it('le fiches dei giocatori che hanno passato restano nel piatto', () => {
    const { pots, refunds } = computePots(
      seats([
        ['A', 50],
        ['B', 200, true],
        ['C', 200],
        ['D', 120],
      ]),
    );
    // livelli dei giocatori vivi: 50, 120, 200
    expect(pots[0]).toEqual({ amount: 200, eligible: ['A', 'C', 'D'] });
    expect(pots[1]).toEqual({ amount: 210, eligible: ['C', 'D'] });
    expect(pots[2]).toEqual({ amount: 160, eligible: ['C'] }); // B ha versato, C lo vince senza contesa
    expect(refunds).toEqual([]);
    expect(pots.reduce((a, p) => a + p.amount, 0)).toBe(570);
  });

  it('side pot con quattro partecipanti tutti all-in', () => {
    const { pots } = computePots(
      seats([
        ['A', 40],
        ['B', 80],
        ['C', 120],
        ['D', 120],
      ]),
    );
    expect(pots.map((p) => p.amount)).toEqual([160, 120, 80]);
  });

  it('un vincitore non può vincere un piatto che non contende', () => {
    const h = {
      seats: [
        { participantId: 'A', totalBet: 100, folded: false, seat: 1 },
        { participantId: 'B', totalBet: 250, folded: false, seat: 2 },
        { participantId: 'C', totalBet: 250, folded: false, seat: 3 },
      ],
      buttonIndex: 0,
    };
    expect(() => settleHand(h, [{ winners: ['A'] }, { winners: ['A'] }])).toThrow(/diritto/);
    const s = settleHand(h, [{ winners: ['A'] }, { winners: ['C'] }]);
    expect(s.perPlayer.find((p) => p.participantId === 'A').won).toBe(300);
    expect(s.perPlayer.find((p) => p.participantId === 'C').won).toBe(300);
  });
});

describe('Poker — divisione del piatto', () => {
  it('resti indivisibili ai vincitori più vicini a sinistra del bottone', () => {
    const r = splitPot(101, ['X', 'Y'], ['Y', 'X']);
    expect(r.get('Y')).toBe(51);
    expect(r.get('X')).toBe(50);
  });

  it('tre vincitori, 100 fiches', () => {
    const r = splitPot(100, ['A', 'B', 'C'], ['A', 'B', 'C']);
    expect([...r.values()]).toEqual([34, 33, 33]);
  });

  it('percentuali con resti maggiori e somma esatta', () => {
    const r = splitPot(101, ['A', 'B'], ['A', 'B'], [70, 30]);
    expect(r.get('A') + r.get('B')).toBe(101);
    expect(r.get('A')).toBe(71); // 70.7 → 70 + resto
  });

  it('percentuali che non sommano a 100 sono rifiutate', () => {
    expect(() => splitPot(100, ['A', 'B'], ['A', 'B'], [60, 30])).toThrow(/100/);
  });

  it('la distribuzione conserva sempre le fiches', () => {
    for (let n = 1; n < 200; n += 7) {
      const r = splitPot(n, ['A', 'B', 'C'], ['C', 'A', 'B'], [33.3, 33.3, 33.4]);
      expect([...r.values()].reduce((a, b) => a + b, 0)).toBe(n);
    }
  });
});

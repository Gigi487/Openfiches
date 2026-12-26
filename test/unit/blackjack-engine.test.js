import { describe, it, expect } from '../kit.js';

import {
  act,
  allMarked,
  allowedActions,
  allowedOutcomes,
  cancelBet,
  closeBetting,
  closeInsurance,
  declareDealer,
  handPayout,
  lockedInRound,
  newRound,
  offerInsurance,
  placeBet,
  playerLeft,
  setAllOutcomes,
  setOutcome,
} from '../../server/blackjack/engine.js';
import { DEFAULT_BLACKJACK } from '../../shared/index.js';

const RICH = 10_000;
const rich = () => RICH;
const P = (n) => ({ participantId: `P${n}`, nickname: `G${n}`, seat: n });

/** Mano con una puntata per giocatore, a puntate chiuse e (se non indicato) senza assicurazione. */
function setup(bets, cfg = {}) {
  let r = newRound(1, { ...DEFAULT_BLACKJACK, minBet: 10, insurance: false, ...cfg });
  bets.forEach((b, i) => (r = placeBet(r, P(i + 1), b, RICH).round));
  return closeBetting(r);
}
const hand = (r, id) => r.hands.find((h) => h.id === id);
const play = (r, id, type, available = RICH, amount) => act(r, id, type, available, amount).round;
const payout = (r, id) => handPayout(r, hand(r, id));

describe('Blackjack — puntate', () => {
  it('controlla limiti, saldo e numero di mani', () => {
    const r = newRound(1, { ...DEFAULT_BLACKJACK, minBet: 10, maxBet: 500 });
    expect(() => placeBet(r, P(1), 5, RICH)).toThrow(/minima/);
    expect(() => placeBet(r, P(1), 501, RICH)).toThrow(/massima/);
    expect(() => placeBet(r, P(1), 100, 99)).toThrow(/insufficiente/);
    const { round, effects } = placeBet(r, P(1), 100, 100);
    expect(effects[0]).toMatchObject({ kind: 'LOCK', amount: 100, participantId: 'P1' });
    expect(() => placeBet(round, P(1), 100, RICH)).toThrow(/ritirala/);
  });

  it('le mani seguono i posti, non l’ordine di puntata', () => {
    let r = newRound(1, DEFAULT_BLACKJACK);
    r = placeBet(r, P(3), 50, RICH).round;
    r = placeBet(r, P(1), 50, RICH).round;
    expect(r.hands.map((h) => h.seat)).toEqual([1, 3]);
  });

  it('la puntata si ritira solo a puntate aperte', () => {
    let r = newRound(1, DEFAULT_BLACKJACK);
    r = placeBet(r, P(1), 50, RICH).round;
    const back = cancelBet(r, 'h1');
    expect(back.round.hands).toHaveLength(0);
    expect(back.effects[0]).toMatchObject({ kind: 'REFUND', amount: 50 });
    expect(() => cancelBet(closeBetting(r), 'h1')).toThrow(/chiuse/);
  });

  it('senza puntate non si chiude', () => {
    expect(() => closeBetting(newRound(1, DEFAULT_BLACKJACK))).toThrow(/Nessuna puntata/);
  });
});

describe('Blackjack — assicurazione', () => {
  it('se il dealer non la offre si passa subito alle scelte', () => {
    const r = setup([100], { insurance: true });
    expect(r.phase).toBe('INSURANCE_ASK');
    expect(offerInsurance(r, false, rich).phase).toBe('PLAYING');
  });

  it('quando tutti hanno scelto il dealer controlla le carte', () => {
    let r = offerInsurance(setup([100, 80], { insurance: true }), true, rich);
    expect(r.phase).toBe('INSURANCE');
    expect(() => act(r, 'h1', 'INSURANCE', RICH, 51)).toThrow(/da 1 a 50/);
    const res = act(r, 'h1', 'INSURANCE', RICH, 50);
    expect(res.effects).toEqual([
      { participantId: 'P1', amount: 50, kind: 'LOCK', label: 'Assicurazione', handId: 'h1' },
    ]);
    r = play(res.round, 'h2', 'NO_INSURANCE');
    expect(r.phase).toBe('DEALER_CHECK');
  });

  it('chi non ha fiches per assicurarsi non viene aspettato', () => {
    const r = offerInsurance(setup([100, 100], { insurance: true }), true, (p) => (p === 'P1' ? 0 : 50));
    expect(hand(r, 'h1').insuranceDecided).toBe(true);
    expect(play(r, 'h2', 'NO_INSURANCE').phase).toBe('DEALER_CHECK');
  });

  it('il dealer può non aspettare chi non sceglie', () => {
    const r = closeInsurance(offerInsurance(setup([100], { insurance: true }), true, rich));
    expect(r.phase).toBe('DEALER_CHECK');
    expect(hand(r, 'h1').insurance).toBe(0);
  });

  it('Blackjack del banco: l’assicurazione paga 2:1 e nessuno può vincere', () => {
    let r = offerInsurance(setup([100, 100], { insurance: true }), true, rich);
    r = play(play(r, 'h1', 'INSURANCE'), 'h2', 'NO_INSURANCE');
    r = declareDealer(r, true);
    expect(r.phase).toBe('SETTLEMENT');
    expect(allowedOutcomes(r, hand(r, 'h1'))).toEqual(['LOSS', 'PUSH']);
    expect(() => setAllOutcomes(r, 'WIN')).toThrow(/solo incassa/);
    r = setAllOutcomes(r, 'LOSS');
    expect(payout(r, 'h1')).toEqual({ staked: 100, returned: 0, insuranceReturned: 150 }); // in pari
    expect(payout(r, 'h2')).toEqual({ staked: 100, returned: 0, insuranceReturned: 0 });
  });

  it('nessun Blackjack del banco: assicurazione persa e si gioca', () => {
    let r = play(offerInsurance(setup([100], { insurance: true }), true, rich), 'h1', 'INSURANCE');
    r = declareDealer(r, false);
    expect(r.phase).toBe('PLAYING');
    r = setOutcome(r, 'h1', 'WIN');
    expect(payout(r, 'h1')).toEqual({ staked: 100, returned: 200, insuranceReturned: 0 });
  });

  it('senza carta coperta il banco si dichiara alla fine, solo se qualcuno è assicurato', () => {
    const cfg = { insurance: true, holeCard: 'NO_HOLE_CARD' };
    let r = play(offerInsurance(setup([100], cfg), true, rich), 'h1', 'INSURANCE');
    expect(r.phase).toBe('PLAYING');
    // Chi paga tutti ha già detto che il banco non ha Blackjack: nessuna domanda
    const paid = setAllOutcomes(r, 'WIN');
    expect(allMarked(paid)).toBe(true);
    expect(payout(paid, 'h1')).toEqual({ staked: 100, returned: 200, insuranceReturned: 0 });
    // Chi incassa tutti può averlo fatto con un Blackjack: decide le assicurazioni
    r = setAllOutcomes(r, 'LOSS');
    expect(r.phase).toBe('DEALER_CHECK');
    expect(allMarked(declareDealer(r, false))).toBe(true);
    expect(payout(declareDealer(r, true), 'h1')).toEqual({ staked: 100, returned: 0, insuranceReturned: 150 });
    const nobody = play(offerInsurance(setup([100], cfg), true, rich), 'h1', 'NO_INSURANCE');
    expect(allMarked(setAllOutcomes(nobody, 'LOSS'))).toBe(true);
  });

  it('il Blackjack del banco scoperto alla fine annulla le vincite già segnate', () => {
    let r = offerInsurance(setup([100, 100], { insurance: true, holeCard: 'NO_HOLE_CARD' }), true, rich);
    r = play(play(r, 'h1', 'NO_INSURANCE'), 'h2', 'INSURANCE');
    r = setOutcome(r, 'h1', 'BLACKJACK');
    r = declareDealer(setAllOutcomes(r, 'LOSS'), true);
    expect(hand(r, 'h1').outcome).toBe(null);
    expect(() => setOutcome(r, 'h1', 'BLACKJACK')).toThrow(/solo incassa/);
    expect(hand(setOutcome(r, 'h1', 'PUSH'), 'h1').outcome).toBe('PUSH');
  });
});

describe('Blackjack — scelte dei giocatori', () => {
  it('si registra solo ciò che muove fiches: carta e stai restano al tavolo', () => {
    const r = setup([100], { surrender: 'LATE' });
    expect(allowedActions(r, hand(r, 'h1'), RICH)).toEqual(['DOUBLE', 'SPLIT', 'SURRENDER']);
    for (const type of ['HIT', 'STAND']) expect(() => act(r, 'h1', type, RICH)).toThrow(/non consentita/);
  });

  it('chi non cambia la puntata non fa nulla: con l’esito del dealer non si raddoppia più', () => {
    let r = play(setup([100, 100]), 'h2', 'DOUBLE'); // nessun turno: il secondo può farlo prima del primo
    expect(r.phase).toBe('PLAYING');
    r = setAllOutcomes(r, 'LOSS');
    expect(r.phase).toBe('SETTLEMENT');
    expect(() => act(r, 'h1', 'DOUBLE', RICH)).toThrow(/chiuse/);
  });

  it('se le regole non prevedono raddoppi, split o rese si passa subito al banco', () => {
    const none = { doubleRule: 'NONE', splitAllowed: false, surrender: 'NONE' };
    expect(setup([100], none).phase).toBe('SETTLEMENT');
    expect(offerInsurance(setup([100], { ...none, insurance: true }), false, rich).phase).toBe('SETTLEMENT');
  });

  it('il raddoppio impegna un’altra puntata e chiude la mano', () => {
    const { round, effects } = act(setup([100]), 'h1', 'DOUBLE', 100);
    expect(effects[0]).toMatchObject({ kind: 'LOCK', amount: 100 });
    expect(hand(round, 'h1')).toMatchObject({ bet: 200, status: 'DOUBLED' });
    expect(round.phase).toBe('SETTLEMENT');
  });

  it('raddoppio e split senza fiches sufficienti vengono rifiutati', () => {
    const r = setup([100]);
    expect(() => act(r, 'h1', 'DOUBLE', 99)).toThrow(/raddoppiare/);
    expect(() => act(r, 'h1', 'SPLIT', 99)).toThrow(/dividere/);
  });

  it('lo split crea due mani con la stessa puntata, entro il massimo previsto', () => {
    let r = play(setup([100], { resplit: true, maxSplitHands: 3 }), 'h1', 'SPLIT');
    expect(r.hands.map((h) => [h.bet, h.originId])).toEqual([
      [100, 'h1'],
      [100, 'h1'],
    ]);
    r = play(r, 'h2', 'SPLIT');
    expect(r.hands).toHaveLength(3);
    expect(allowedActions(r, hand(r, 'h1'), RICH)).not.toContain('SPLIT');
    expect(lockedInRound(r).get('P1')).toBe(300);
  });

  it('senza resplit e senza raddoppio dopo lo split', () => {
    const r = play(setup([100], { resplit: false, doubleAfterSplit: false }), 'h1', 'SPLIT');
    expect(allowedActions(r, hand(r, 'h1'), RICH)).toEqual([]);
  });

  it('l’assicurazione resta sulla mano di partenza dopo lo split', () => {
    let r = play(offerInsurance(setup([100], { insurance: true }), true, rich), 'h1', 'INSURANCE');
    r = play(declareDealer(r, false), 'h1', 'SPLIT');
    expect(r.hands.map((h) => h.insurance)).toEqual([50, 0]);
  });

  it('la resa restituisce metà puntata, arrotondata per difetto', () => {
    const r = play(setup([55], { surrender: 'LATE' }), 'h1', 'SURRENDER');
    expect(payout(r, 'h1')).toMatchObject({ staked: 55, returned: 27 });
    expect(allowedOutcomes(r, hand(r, 'h1'))).toEqual(['LOSS', 'SURRENDER']);
  });

  it('resa anticipata: si può scegliere anche durante l’assicurazione', () => {
    const r = offerInsurance(setup([100], { insurance: true, surrender: 'EARLY' }), true, rich);
    expect(allowedActions(r, hand(r, 'h1'), RICH)).toEqual(['INSURANCE', 'NO_INSURANCE', 'SURRENDER']);
    expect(play(r, 'h1', 'SURRENDER').phase).toBe('DEALER_CHECK');
  });

  it('«Incassa tutti» e «Paga tutti» valgono da subito, ma non prima di chiudere le puntate', () => {
    for (const outcome of ['LOSS', 'WIN']) {
      const r = setAllOutcomes(setup([100, 100]), outcome);
      expect(allMarked(r)).toBe(true);
      expect(r.hands.every((h) => h.status === 'STOOD' && h.outcome === outcome)).toBe(true);
    }
    const open = placeBet(newRound(1, DEFAULT_BLACKJACK), P(1), 50, RICH).round;
    expect(() => setAllOutcomes(open, 'WIN')).toThrow(/dopo la chiusura/);
    expect(() => setAllOutcomes(setup([100], { insurance: true }), 'LOSS')).toThrow(/dopo la chiusura/);
  });

  it('chi lascia il tavolo non blocca la mano', () => {
    const r = playerLeft(play(setup([100, 100]), 'h1', 'DOUBLE'), 'P2');
    expect(r.phase).toBe('SETTLEMENT');
  });
});

describe('Blackjack — esiti e pagamenti', () => {
  it('il Blackjack pagato subito chiude la mano; «Paga tutti» riguarda solo le altre', () => {
    let r = setOutcome(setup([100, 100, 100]), 'h1', 'BLACKJACK');
    expect(() => act(r, 'h1', 'DOUBLE', RICH)).toThrow(/già conclusa/);
    r = setOutcome(r, 'h2', 'LOSS'); // ha sballato
    r = setAllOutcomes(r, 'WIN');
    expect(r.hands.map((h) => h.outcome)).toEqual(['BLACKJACK', 'LOSS', 'WIN']);
    expect(allMarked(r)).toBe(true);
    expect(r.hands.map((h) => handPayout(r, h).returned)).toEqual([250, 0, 200]);
  });

  it('un esito segnato per errore si toglie e il giocatore può continuare', () => {
    let r = setOutcome(setup([100, 100]), 'h1', 'LOSS');
    r = setOutcome(r, 'h1', null);
    expect(allowedActions(r, hand(r, 'h1'), RICH)).toContain('DOUBLE');
  });

  it('nessun Blackjack su mani divise o raddoppiate', () => {
    for (const action of ['SPLIT', 'DOUBLE'])
      expect(() => setOutcome(play(setup([100, 100]), 'h1', action), 'h1', 'BLACKJACK')).toThrow(/prime due/);
  });

  it('pagamenti del Blackjack: 3:2, 6:5, 1:1 con arrotondamento per difetto', () => {
    const pay = (blackjackPayout, bet) =>
      payout(setOutcome(setup([bet], { blackjackPayout }), 'h1', 'BLACKJACK'), 'h1').returned;
    expect(pay('3:2', 100)).toBe(250);
    expect(pay('3:2', 15)).toBe(37);
    expect(pay('6:5', 55)).toBe(121);
    expect(pay('1:1', 100)).toBe(200);
  });

  it('pareggio, sconfitta e vittoria raddoppiata', () => {
    let r = play(setup([100, 100, 100]), 'h1', 'DOUBLE');
    r = setOutcome(setOutcome(setOutcome(r, 'h1', 'WIN'), 'h2', 'PUSH'), 'h3', 'LOSS');
    expect(r.hands.map((h) => handPayout(r, h).returned)).toEqual([400, 100, 0]);
  });

  it('non si paga una mano senza esito', () => {
    const r = setup([100]);
    expect(allMarked(r)).toBe(false);
    expect(() => handPayout(r, r.hands[0])).toThrow(/Manca/);
  });
});

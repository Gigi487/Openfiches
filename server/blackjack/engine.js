// Motore del blackjack — funzioni pure: ricevono lo stato della mano e ne restituiscono uno nuovo.
// Le carte restano al tavolo: «carta» e «stai» si dicono a voce. Qui si registra solo ciò che muove fiches:
// puntate, assicurazioni, raddoppi, split, rese, esiti e pagamenti.
// Gli effetti (fiches da bloccare o restituire) vengono registrati dal servizio.
//
// Fasi della mano:
//   BETTING        puntate aperte
//   INSURANCE_ASK  il dealer risponde a «Offri assicurazione?»          (solo se prevista dalle regole)
//   INSURANCE      i giocatori scelgono se assicurarsi
//   DEALER_CHECK   il dealer dichiara se il banco ha Blackjack
//   PLAYING        chi vuole raddoppia, divide o si arrende dal telefono, senza ordine di turno
//   SETTLEMENT     scelte chiuse dal dealer: il dealer incassa, pareggia o paga
//   COMPLETE       mano pagata

import { AppError, fail } from '../lib/errors.js';

const clone = (v) => structuredClone(v);

export function newRound(roundNumber, config) {
  return {
    roundNumber,
    phase: 'BETTING',
    config,
    hands: [],
    handSeq: 0,
    dealer: { insuranceOffered: false, blackjack: null }, // blackjack: null = non ancora dichiarato
    reopened: false, // true dopo «Annulla pagamenti»: si paga solo con una conferma del dealer
    lastAction: null, // descrizione dell'ultima azione, mostrata accanto ad «Annulla ultima azione»
  };
}

function findHand(r, handId) {
  const h = r.hands.find((x) => x.id === handId);
  if (!h) throw fail.notFound('Mano non trovata');
  return h;
}

// ───────────────────────────── Puntate ─────────────────────────────

export function placeBet(prev, player, amount, available) {
  const r = clone(prev);
  const c = r.config;
  if (r.phase !== 'BETTING') throw fail.state('Le puntate sono chiuse');
  if (!Number.isInteger(amount) || amount <= 0)
    throw new AppError('VALIDATION', 'Importo della puntata non valido');
  if (amount < c.minBet) throw fail.illegal(`Puntata minima: ${c.minBet}`);
  if (amount > c.maxBet) throw fail.illegal(`Puntata massima: ${c.maxBet}`);
  const mine = r.hands.filter((h) => h.participantId === player.participantId);
  if (mine.length >= c.maxSpotsPerPlayer)
    throw fail.illegal(
      c.maxSpotsPerPlayer === 1
        ? 'Hai già una puntata: ritirala per cambiarla'
        : `Massimo ${c.maxSpotsPerPlayer} mani per giocatore`,
    );
  if (amount > available) throw fail.funds(`Saldo disponibile insufficiente: hai ${available} fiches`);
  r.handSeq += 1;
  const id = `h${r.handSeq}`;
  r.hands.push({
    id,
    participantId: player.participantId,
    nickname: player.nickname,
    seat: player.seat,
    bet: amount,
    baseBet: amount,
    insurance: 0,
    insuranceDecided: false,
    doubled: false,
    fromSplit: false,
    originId: id, // le mani nate da uno split ricordano quella di partenza
    status: 'ACTIVE', // ACTIVE | STOOD | DOUBLED | SURRENDERED
    outcome: null, // WIN | BLACKJACK | PUSH | LOSS | SURRENDER
  });
  r.hands.sort((a, b) => a.seat - b.seat); // a parità di posto resta l'ordine di inserimento
  r.lastAction = `${player.nickname} punta`;
  return {
    round: r,
    effects: [{ participantId: player.participantId, amount, kind: 'LOCK', label: 'Puntata', handId: id }],
    handId: id,
  };
}

/** Il giocatore ritira la puntata: possibile finché il dealer non chiude le puntate. */
export function cancelBet(prev, handId) {
  const r = clone(prev);
  if (r.phase !== 'BETTING') throw fail.state('Le puntate sono chiuse: non si possono più ritirare');
  const h = findHand(r, handId);
  r.hands = r.hands.filter((x) => x.id !== handId);
  r.lastAction = `${h.nickname} ritira la puntata`;
  return {
    round: r,
    effects: [
      { participantId: h.participantId, amount: h.bet, kind: 'REFUND', label: 'Puntata ritirata', handId },
    ],
  };
}

export function closeBetting(prev) {
  const r = clone(prev);
  if (r.phase !== 'BETTING') throw fail.state('Le puntate non sono aperte');
  if (r.hands.length === 0) throw fail.state('Nessuna puntata: attendi almeno un giocatore');
  r.phase = r.config.insurance ? 'INSURANCE_ASK' : 'PLAYING';
  r.lastAction = 'chiusura delle puntate';
  advance(r);
  return r;
}

// ───────────────────────────── Assicurazione ─────────────────────────────

export const insuranceMax = (h, available) => Math.min(Math.floor(h.baseBet / 2), available);

/** Risposta del dealer a «Offri assicurazione?». `availableOf(participantId)` = saldo disponibile. */
export function offerInsurance(prev, offer, availableOf) {
  const r = clone(prev);
  if (r.phase !== 'INSURANCE_ASK') throw fail.state('L’assicurazione si offre subito dopo le puntate');
  r.dealer.insuranceOffered = offer;
  r.lastAction = offer ? 'assicurazione offerta' : 'assicurazione non offerta';
  if (!offer) {
    r.phase = 'PLAYING';
    advance(r);
    return r;
  }
  r.phase = 'INSURANCE';
  // Chi non ha fiches per assicurarsi non deve scegliere niente
  for (const h of r.hands)
    if (insuranceMax(h, availableOf(h.participantId)) <= 0) h.insuranceDecided = true;
  advance(r);
  return r;
}

/** Il dealer non aspetta chi non ha ancora scelto: niente assicurazione per loro. */
export function closeInsurance(prev) {
  const r = clone(prev);
  if (r.phase !== 'INSURANCE') throw fail.state('Nessuna assicurazione da chiudere');
  for (const h of r.hands) h.insuranceDecided = true;
  r.lastAction = 'chiusura delle assicurazioni';
  advance(r);
  return r;
}

/** Il dealer dichiara se il banco ha Blackjack: decide le assicurazioni. */
export function declareDealer(prev, hasBlackjack) {
  const r = clone(prev);
  if (r.phase !== 'DEALER_CHECK') throw fail.state('Non è il momento di controllare le carte del banco');
  r.dealer.blackjack = hasBlackjack;
  r.lastAction = hasBlackjack ? 'Blackjack del banco' : 'nessun Blackjack del banco';
  if (hasBlackjack) {
    lockChoices(r);
    // Contro un Blackjack nessuno vince: gli esiti già segnati come vincita vanno rivisti
    for (const h of r.hands) if (h.outcome === 'WIN' || h.outcome === 'BLACKJACK') h.outcome = null;
    r.phase = 'SETTLEMENT';
  } else {
    r.phase = 'PLAYING';
    advance(r); // senza carta coperta le scelte sono già finite: si passa subito ai pagamenti
  }
  return r;
}

// ───────────────────────────── Scelte dei giocatori ─────────────────────────────

const undecided = (h) => h.status === 'ACTIVE' && !h.outcome;

const lockChoices = (r) => {
  for (const h of r.hands) if (h.status === 'ACTIVE') h.status = 'STOOD';
};

/** Con queste regole il giocatore può ancora impegnare o ritirare fiches dopo la puntata? */
const hasChoices = (c) => c.doubleRule !== 'NONE' || c.splitAllowed || c.surrender !== 'NONE';

/** Passa alla fase successiva quando non resta più niente da scegliere in quella in corso. */
function advance(r) {
  if (r.phase === 'PLAYING' && !hasChoices(r.config)) lockChoices(r);
  const open = r.hands.filter(undecided);
  if (r.phase === 'INSURANCE' && open.every((h) => h.insuranceDecided))
    r.phase = r.config.holeCard === 'PEEK' ? 'DEALER_CHECK' : 'PLAYING';
  if (r.phase === 'PLAYING' && open.length === 0) {
    // Senza carta coperta si scopre solo alla fine se il banco ha Blackjack: serve per le assicurazioni
    const mustDeclare = r.dealer.blackjack === null && r.hands.some((h) => h.insurance > 0);
    r.phase = mustDeclare ? 'DEALER_CHECK' : 'SETTLEMENT';
  }
}

/** Azioni che il giocatore può fare adesso con questa mano. */
export function allowedActions(r, h, available) {
  const c = r.config;
  const actions = [];
  if (!undecided(h)) return actions;
  if (r.phase === 'INSURANCE') {
    if (h.insuranceDecided) return actions;
    if (insuranceMax(h, available) > 0) actions.push('INSURANCE');
    actions.push('NO_INSURANCE');
    if (c.surrender === 'EARLY') actions.push('SURRENDER');
  }
  if (r.phase === 'PLAYING') {
    const canPay = available >= h.bet;
    const handsOfSpot = r.hands.filter((x) => x.originId === h.originId).length;
    if (c.doubleRule !== 'NONE' && canPay && (!h.fromSplit || c.doubleAfterSplit)) actions.push('DOUBLE');
    if (c.splitAllowed && canPay && handsOfSpot < c.maxSplitHands && (!h.fromSplit || c.resplit))
      actions.push('SPLIT');
    if (c.surrender !== 'NONE' && !h.fromSplit) actions.push('SURRENDER');
  }
  return actions;
}

const ACTION_TEXT = {
  INSURANCE: 'si assicura',
  NO_INSURANCE: 'non si assicura',
  DOUBLE: 'raddoppia',
  SPLIT: 'divide',
  SURRENDER: 'si arrende',
};

export function act(prev, handId, type, available, insuranceAmount) {
  const r = clone(prev);
  const h = findHand(r, handId);
  if (!allowedActions(r, h, available).includes(type)) {
    if (r.phase !== 'PLAYING' && r.phase !== 'INSURANCE') throw fail.state('Le scelte sono chiuse');
    if (!undecided(h)) throw fail.state('Questa mano è già conclusa');
    if ((type === 'DOUBLE' || type === 'SPLIT') && available < h.bet)
      throw fail.funds(
        `Servono altre ${h.bet} fiches disponibili per ${type === 'DOUBLE' ? 'raddoppiare' : 'dividere'}`,
      );
    throw fail.illegal('Azione non consentita in questo momento');
  }
  const effects = [];
  const lock = (amount, label) =>
    effects.push({ participantId: h.participantId, amount, kind: 'LOCK', label, handId: h.id });

  switch (type) {
    case 'INSURANCE': {
      const max = insuranceMax(h, available);
      const amount = insuranceAmount ?? max;
      if (!Number.isInteger(amount) || amount <= 0 || amount > max)
        throw fail.illegal(`Assicurazione: da 1 a ${max} fiches`);
      h.insurance = amount;
      h.insuranceDecided = true;
      lock(amount, 'Assicurazione');
      break;
    }
    case 'NO_INSURANCE':
      h.insuranceDecided = true;
      break;
    case 'DOUBLE':
      lock(h.bet, 'Raddoppio');
      h.bet *= 2;
      h.doubled = true;
      h.status = 'DOUBLED'; // riceve una sola carta: non c'è altro da scegliere
      break;
    case 'SPLIT': {
      lock(h.bet, 'Split');
      h.fromSplit = true;
      r.handSeq += 1;
      // La mano gemella ha la stessa puntata; l'assicurazione resta sulla mano di partenza
      const twin = { ...clone(h), id: `h${r.handSeq}`, baseBet: h.bet, insurance: 0 };
      r.hands.splice(r.hands.indexOf(h) + 1, 0, twin);
      break;
    }
    case 'SURRENDER':
      h.status = 'SURRENDERED';
      h.outcome = 'SURRENDER';
      break;
  }
  r.lastAction = `${h.nickname} ${ACTION_TEXT[type]}`;
  advance(r);
  return { round: r, effects };
}

/** «Tocca al banco»: da qui nessuno può più raddoppiare, dividere o arrendersi. */
export function closePlaying(prev) {
  const r = clone(prev);
  if (r.phase !== 'PLAYING') throw fail.state('Le scelte dei giocatori non sono aperte');
  lockChoices(r);
  r.lastAction = 'chiusura delle scelte';
  advance(r);
  return r;
}

/** Giocatore che lascia il tavolo a mano iniziata: le sue mani restano ferme e il dealer le chiude. */
export function playerLeft(prev, participantId) {
  const r = clone(prev);
  for (const h of r.hands)
    if (h.participantId === participantId && h.status === 'ACTIVE') {
      h.status = 'STOOD';
      h.insuranceDecided = true;
    }
  advance(r);
  return r;
}

// ───────────────────────────── Esiti e pagamenti ─────────────────────────────

/** Esiti che il dealer può assegnare a una mano. Il server è l'unico a deciderlo: le schermate lo ricevono. */
export function allowedOutcomes(r, h) {
  if (r.phase !== 'PLAYING' && r.phase !== 'SETTLEMENT') return [];
  if (h.status === 'SURRENDERED') return ['LOSS', 'SURRENDER'];
  if (r.dealer.blackjack === true) return ['LOSS', 'PUSH'];
  const natural = !h.fromSplit && !h.doubled;
  return ['LOSS', 'PUSH', 'WIN', ...(natural ? ['BLACKJACK'] : [])];
}

/** Il dealer segna l'esito di una mano; `null` lo toglie. Una mano con l'esito non può più giocare. */
export function setOutcome(prev, handId, outcome) {
  const r = clone(prev);
  const h = findHand(r, handId);
  const allowed = allowedOutcomes(r, h);
  if (!allowed.length) throw fail.state('Gli esiti si segnano dopo la chiusura delle puntate');
  if (outcome === null ? h.status === 'SURRENDERED' : !allowed.includes(outcome)) {
    if (r.dealer.blackjack === true) throw fail.illegal('Il banco ha Blackjack: solo incassa o push');
    if (outcome === 'BLACKJACK')
      throw fail.illegal('È Blackjack solo con le prime due carte: mano non divisa né raddoppiata');
    throw fail.illegal('Esito non valido per questa mano');
  }
  h.outcome = outcome;
  r.lastAction = `esito di ${h.nickname}`;
  advance(r);
  return r;
}

/** «Paga tutti» e «Incassa tutti»: valgono solo per le mani che non hanno ancora un esito. */
export function setAllOutcomes(prev, outcome) {
  const r = clone(prev);
  if (r.phase !== 'SETTLEMENT') throw fail.state('Premi prima «Tocca al banco»');
  const open = r.hands.filter((h) => !h.outcome);
  if (!open.length) throw fail.state('Tutte le mani hanno già un esito');
  if (outcome === 'WIN' && r.dealer.blackjack === true)
    throw fail.illegal('Il banco ha Blackjack: solo incassa o push');
  for (const h of open) h.outcome = outcome;
  r.lastAction = outcome === 'WIN' ? '«Paga tutti»' : '«Incassa tutti»';
  return r;
}

/** Tutte le mani hanno un esito: si può pagare. */
export const allMarked = (r) =>
  r.phase === 'SETTLEMENT' && r.hands.length > 0 && r.hands.every((h) => h.outcome);

const RATIOS = { '3:2': [3, 2], '6:5': [6, 5], '1:1': [1, 1] };

/**
 * Pagamento di una mano. Le fiches sono intere: le frazioni (es. 3:2 su puntata dispari) sono
 * arrotondate per difetto a favore del banco; la resa restituisce metà puntata arrotondata per difetto.
 */
export function handPayout(r, h) {
  const [n, d] = RATIOS[r.config.blackjackPayout];
  const returned = {
    WIN: h.bet * 2,
    BLACKJACK: h.bet + Math.floor((h.bet * n) / d),
    PUSH: h.bet,
    SURRENDER: Math.floor(h.bet / 2),
    LOSS: 0,
  }[h.outcome];
  if (returned === undefined) throw new AppError('VALIDATION', `Manca l’esito della mano di ${h.nickname}`);
  // L'assicurazione paga 2:1 (più la puntata) solo se il banco ha Blackjack
  const insuranceReturned = r.dealer.blackjack === true ? h.insurance * 3 : 0;
  return { staked: h.bet, returned, insuranceReturned };
}

/** Fiches impegnate nella mano da ogni giocatore. */
export function lockedInRound(r) {
  const m = new Map();
  for (const h of r.hands) m.set(h.participantId, (m.get(h.participantId) ?? 0) + h.bet + h.insurance);
  return m;
}

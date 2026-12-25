// Motore del poker — funzioni pure, nessun accesso al database.
// Il motore valida le azioni e restituisce gli "effetti" (fiches da impegnare) che il servizio
// traduce in movimenti del registro dentro la stessa transazione.

import { AppError, fail } from '../lib/errors.js';

const STREETS = ['PREFLOP', 'FLOP', 'TURN', 'RIVER', 'SHOWDOWN'];

const clone = (v) => structuredClone(v);

export function nonFolded(h) {
  return h.seats.filter((s) => !s.folded);
}

export function ablePlayers(h) {
  return h.seats.filter((s) => !s.folded && !s.allIn);
}

function needsAction(h, s) {
  return !s.folded && !s.allIn && (!s.hasActed || s.roundBet < h.currentBet);
}

export function isRoundComplete(h) {
  if (h.street === 'SHOWDOWN' || h.street === 'COMPLETE') return true;
  if (nonFolded(h).length <= 1) return true;
  const able = ablePlayers(h);
  if (able.length === 0) return true;
  if (able.length === 1 && able[0].roundBet >= h.currentBet) return true;
  return !h.seats.some((s) => needsAction(h, s));
}

export function potTotal(h) {
  return h.seats.reduce((s, x) => s + x.totalBet, 0);
}

function nextIndexFrom(h, from, pred) {
  const n = h.seats.length;
  for (let i = 1; i <= n; i++) {
    const idx = (from + i) % n;
    if (pred(h.seats[idx])) return idx;
  }
  return null;
}

function setTurn(h, idx, now) {
  h.toAct = idx;
  h.turnDeadline =
    idx !== null && h.moveTimeSeconds > 0
      ? new Date(now.getTime() + h.moveTimeSeconds * 1000).toISOString()
      : null;
}

function log(h, s, type, amount, now) {
  h.seq += 1;
  h.log.push({
    seq: h.seq,
    participantId: s.participantId,
    street: h.street,
    type,
    amount,
    at: now.toISOString(),
  });
}

function commit(s, add, toRound) {
  s.stack -= add;
  s.totalBet += add;
  if (toRound) s.roundBet += add;
  if (s.stack === 0) s.allIn = true;
}

export function startHand(input) {
  const players = [...input.players].filter((p) => p.stack > 0).sort((a, b) => a.seat - b.seat);
  if (players.length < 2)
    throw fail.state('Servono almeno due giocatori con fiches disponibili per iniziare una mano');
  if (input.bigBlind <= 0 || input.smallBlind < 0 || input.smallBlind > input.bigBlind)
    throw new AppError('VALIDATION', 'Configurazione dei bui non valida');

  let buttonIndex = 0;
  if (input.previousButtonSeat !== null) {
    const same = players.findIndex((p) => p.seat === input.previousButtonSeat);
    if (!input.rotateButton && same >= 0) buttonIndex = same;
    else {
      const next = players.findIndex((p) => p.seat > input.previousButtonSeat);
      buttonIndex = next >= 0 ? next : 0;
    }
  }

  const seats = players.map((p) => ({
    participantId: p.participantId,
    nickname: p.nickname,
    seat: p.seat,
    stack: p.stack,
    startStack: p.stack,
    roundBet: 0,
    totalBet: 0,
    folded: false,
    allIn: false,
    hasActed: false,
    actedAtCounter: -1,
    lastAction: null,
  }));
  const n = seats.length;
  const headsUp = n === 2;
  const sbIndex = headsUp ? buttonIndex : (buttonIndex + 1) % n;
  const bbIndex = headsUp ? (buttonIndex + 1) % n : (buttonIndex + 2) % n;

  const h = {
    handNumber: input.handNumber,
    street: 'PREFLOP',
    seats,
    buttonIndex,
    sbIndex: input.smallBlind > 0 ? sbIndex : null,
    bbIndex,
    smallBlind: input.smallBlind,
    bigBlind: input.bigBlind,
    ante: input.ante,
    structure: input.structure,
    minBet: Math.max(input.minBet, input.bigBlind),
    maxBet: input.maxBet,
    currentBet: input.bigBlind,
    minRaise: input.bigBlind,
    fullRaiseCounter: 0,
    toAct: null,
    moveTimeSeconds: input.moveTimeSeconds,
    turnDeadline: null,
    log: [],
    seq: 0,
  };
  const effects = new Map();
  const addEffect = (pid, amt) => amt > 0 && effects.set(pid, (effects.get(pid) ?? 0) + amt);

  if (input.ante > 0) {
    for (const s of seats) {
      const a = Math.min(input.ante, s.stack);
      if (a > 0) {
        commit(s, a, false);
        addEffect(s.participantId, a);
        log(h, s, 'ANTE', a, input.now);
      }
    }
  }
  if (input.smallBlind > 0) {
    const s = seats[sbIndex];
    const a = Math.min(input.smallBlind, s.stack);
    if (a > 0) {
      commit(s, a, true);
      addEffect(s.participantId, a);
      log(h, s, 'SMALL_BLIND', a, input.now);
    }
  }
  {
    const s = seats[bbIndex];
    const a = Math.min(input.bigBlind, s.stack);
    if (a > 0) {
      commit(s, a, true);
      addEffect(s.participantId, a);
      log(h, s, 'BIG_BLIND', a, input.now);
    }
  }

  const first = headsUp ? buttonIndex : (bbIndex + 1) % n;
  if (isRoundComplete(h)) setTurn(h, null, input.now);
  else
    setTurn(
      h,
      needsAction(h, seats[first]) ? first : nextIndexFrom(h, first, (s) => needsAction(h, s)),
      input.now,
    );

  return {
    hand: h,
    effects: [...effects].map(([participantId, amount]) => ({ participantId, amount, label: 'Bui e ante' })),
  };
}

function limits(h, s) {
  const toCall = Math.max(0, h.currentBet - s.roundBet);
  const othersAble = h.seats.some((o) => o !== s && !o.folded && !o.allIn);
  const canRaise = s.actedAtCounter < h.fullRaiseCounter && othersAble && s.stack > toCall;
  const allInTo = s.roundBet + s.stack;
  let maxTo = allInTo;
  if (h.structure === 'POT_LIMIT') maxTo = Math.min(maxTo, h.currentBet + potTotal(h) + toCall);
  if (h.maxBet > 0) maxTo = Math.min(maxTo, h.maxBet);
  const minTo = h.currentBet === 0 ? h.minBet : h.currentBet + h.minRaise;
  return { toCall, canRaise, allInTo, maxTo, minTo, othersAble };
}

export function allowedActions(h, participantId) {
  if (h.street === 'SHOWDOWN' || h.street === 'COMPLETE' || h.toAct === null) return [];
  const s = h.seats[h.toAct];
  if (s.participantId !== participantId) return [];
  const { toCall, canRaise, allInTo, maxTo, minTo } = limits(h, s);
  const out = [{ type: 'FOLD' }];
  if (toCall === 0) out.push({ type: 'CHECK' });
  else out.push({ type: 'CALL', amount: Math.min(toCall, s.stack) });
  if (canRaise) {
    if (maxTo >= minTo) out.push({ type: h.currentBet === 0 ? 'BET' : 'RAISE', min: minTo, max: maxTo });
    // All-in consentito se non supera i limiti (piatto/tetto); può essere un rilancio incompleto
    if (allInTo <= maxTo && allInTo > h.currentBet) out.push({ type: 'ALL_IN', amount: allInTo });
  }
  return out;
}

export function applyAction(prev, participantId, action, now, opts = {}) {
  const h = clone(prev);
  if (h.street === 'SHOWDOWN' || h.street === 'COMPLETE') throw fail.state('La fase di puntata è terminata');
  if (h.toAct === null)
    throw fail.state('Il giro di puntate è completo: il dealer deve avanzare alla fase successiva');
  const idx = h.toAct;
  const s = h.seats[idx];
  if (s.participantId !== participantId) throw fail.turn();

  const allowed = allowedActions(h, participantId);
  const find = (t) => allowed.find((a) => a.type === t);
  const { toCall, allInTo, minTo, othersAble } = limits(h, s);
  let to = s.roundBet;
  let label = action.type;

  switch (action.type) {
    case 'FOLD':
      s.folded = true;
      break;
    case 'CHECK':
      if (!find('CHECK')) throw fail.illegal(`Non puoi fare check: devi chiamare ${toCall}`);
      break;
    case 'CALL': {
      const c = find('CALL');
      if (!c) throw fail.illegal('Non c’è nessuna puntata da chiamare: puoi fare check');
      to = s.roundBet + c.amount;
      break;
    }
    case 'BET':
    case 'RAISE': {
      const a = find(action.type);
      const amt = action.amount;
      if (amt === undefined || !Number.isInteger(amt))
        throw new AppError('VALIDATION', 'Indica l’importo della puntata');
      if (!a) {
        if (amt === allInTo && find('ALL_IN')) {
          to = allInTo;
          label = 'ALL_IN';
          break;
        }
        throw fail.illegal(
          action.type === 'BET'
            ? 'Puntata non consentita in questo momento'
            : 'Rilancio non consentito in questo momento',
        );
      }
      if (amt > a.max) throw fail.illegal(`Importo massimo consentito: ${a.max}`);
      if (amt < a.min) {
        if (amt === allInTo && find('ALL_IN')) {
          to = allInTo;
          label = 'ALL_IN';
          break;
        }
        throw fail.illegal(`Importo minimo: ${a.min}`);
      }
      to = amt;
      if (to === allInTo) label = 'ALL_IN';
      break;
    }
    case 'ALL_IN': {
      if (find('ALL_IN')) to = allInTo;
      else if (s.stack <= toCall && find('CALL')) to = s.roundBet + s.stack;
      else if (!othersAble && find('CALL')) {
        // Tutti gli altri sono già all-in: le fiches in più non potrebbero essere chiamate, quindi vale come "chiama"
        to = s.roundBet + toCall;
        label = 'CALL';
      } else throw fail.illegal('All-in non consentito in questo momento');
      break;
    }
    default:
      throw fail.illegal('Azione sconosciuta');
  }

  const add = to - s.roundBet;
  if (add < 0) throw new AppError('INTERNAL', 'Importo negativo');
  if (add > s.stack) throw fail.funds('Fiches insufficienti per questa puntata');
  const before = h.currentBet;
  if (add > 0) commit(s, add, true);

  if (to > before) {
    const fullThreshold = before === 0 ? minTo : before + h.minRaise;
    if (to >= fullThreshold) {
      h.minRaise = before === 0 ? to : to - before;
      h.fullRaiseCounter += 1;
    }
    h.currentBet = to;
  }
  s.hasActed = true;
  s.actedAtCounter = h.fullRaiseCounter;
  const amount = action.type === 'FOLD' || action.type === 'CHECK' ? 0 : action.type === 'CALL' ? add : to;
  s.lastAction = { type: label, amount };
  log(h, s, opts.auto ? `TIMEOUT_${label}` : label, amount, now);

  afterAction(h, idx, now);
  return { hand: h, effects: add > 0 ? [{ participantId, amount: add, label }] : [] };
}

function afterAction(h, idx, now) {
  if (nonFolded(h).length <= 1) {
    h.street = 'COMPLETE';
    setTurn(h, null, now);
    return;
  }
  if (isRoundComplete(h)) {
    setTurn(h, null, now);
    return;
  }
  setTurn(
    h,
    nextIndexFrom(h, idx, (s) => needsAction(h, s)),
    now,
  );
}

/** Azione automatica allo scadere del tempo: check se possibile, altrimenti fold. */
export function timeoutAction(h, now) {
  if (h.toAct === null) return null;
  const s = h.seats[h.toAct];
  const canCheck = allowedActions(h, s.participantId).some((a) => a.type === 'CHECK');
  return applyAction(h, s.participantId, { type: canCheck ? 'CHECK' : 'FOLD' }, now, { auto: true });
}

/** Fold forzato (giocatore uscito o rimosso), anche fuori turno. */
export function forceFold(prev, participantId, now) {
  const h = clone(prev);
  const idx = h.seats.findIndex((s) => s.participantId === participantId);
  if (idx < 0) return h;
  const s = h.seats[idx];
  if (s.folded || h.street === 'COMPLETE') return h;
  s.folded = true;
  s.lastAction = { type: 'FOLD', amount: 0 };
  log(h, s, 'FOLD', 0, now);
  if (nonFolded(h).length <= 1) {
    h.street = 'COMPLETE';
    setTurn(h, null, now);
    return h;
  }
  if (h.street === 'SHOWDOWN') return h;
  if (h.toAct === idx) afterAction(h, idx, now);
  else if (isRoundComplete(h)) setTurn(h, null, now);
  return h;
}

export function nextStreet(h) {
  if (h.street === 'SHOWDOWN' || h.street === 'COMPLETE') return null;
  if (!isRoundComplete(h) || nonFolded(h).length <= 1) return null;
  return STREETS[STREETS.indexOf(h.street) + 1] ?? null;
}

/** Il dealer avanza alla fase successiva dopo aver distribuito le carte fisiche. */
export function advanceStreet(prev, now) {
  const next = nextStreet(prev);
  if (!next) {
    if (prev.street === 'SHOWDOWN' || prev.street === 'COMPLETE')
      throw fail.state('La mano è già allo showdown');
    throw fail.state('Il giro di puntate non è ancora completo');
  }
  const h = clone(prev);
  h.street = next;
  for (const s of h.seats) {
    s.roundBet = 0;
    s.hasActed = false;
    s.actedAtCounter = -1;
    if (!s.folded && !s.allIn) s.lastAction = null;
  }
  h.currentBet = 0;
  h.minRaise = h.bigBlind;
  h.fullRaiseCounter = 0;
  if (next === 'SHOWDOWN' || isRoundComplete(h)) setTurn(h, null, now);
  else
    setTurn(
      h,
      nextIndexFrom(h, h.buttonIndex, (s) => needsAction(h, s)),
      now,
    );
  return h;
}

// ─────────────────────────────── Piatti ───────────────────────────────

/**
 * Calcola piatto principale e side pot dai contributi totali della mano.
 * La parte di una puntata che nessuno ha coperto viene restituita (rimborso), così nessun
 * giocatore può vincere fiches che non aveva diritto di contendere.
 */
export function computePots(h) {
  const live = h.seats.filter((s) => !s.folded);
  // Livelli di contribuzione di tutti i giocatori (anche chi ha passato), così la parte di una
  // puntata che nessuno ha pareggiato viene individuata e restituita come rimborso.
  const levels = [...new Set(h.seats.map((s) => s.totalBet).filter((v) => v > 0))].sort((a, b) => a - b);
  const pots = [];
  const refunds = [];
  let carry = 0;
  let prev = 0;
  for (const level of levels) {
    const band = level - prev;
    const eligible = live.filter((s) => s.totalBet >= level).map((s) => s.participantId);
    let amount = 0;
    let fromOthers = 0;
    for (const s of h.seats) {
      const part = Math.min(Math.max(s.totalBet - prev, 0), band);
      amount += part;
      if (!eligible.includes(s.participantId)) fromOthers += part;
    }
    prev = level;
    if (eligible.length === 0) {
      // Fiches di chi ha passato oltre il massimo contendibile: confluiscono nell'ultimo piatto
      carry += amount;
      continue;
    }
    if (eligible.length === 1 && fromOthers === 0) {
      const r = refunds.find((x) => x.participantId === eligible[0]);
      if (r) r.amount += amount;
      else refunds.push({ participantId: eligible[0], amount });
      continue;
    }
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === eligible.length && last.eligible.every((p) => eligible.includes(p)))
      last.amount += amount;
    else pots.push({ amount, eligible });
  }
  if (carry > 0) {
    if (pots.length) pots[pots.length - 1].amount += carry;
    else pots.push({ amount: carry, eligible: live.map((s) => s.participantId) });
  }
  return { pots, refunds };
}

/** Ordine dei posti in senso orario a partire dal giocatore alla sinistra del bottone. */
function seatOrderFromButton(h) {
  const n = h.seats.length;
  const out = [];
  for (let i = 1; i <= n; i++) out.push(h.seats[(h.buttonIndex + i) % n].participantId);
  return out;
}

/**
 * Divide un piatto tra i vincitori. Divisione in parti uguali: le fiches indivisibili vanno, una
 * ciascuno, ai vincitori più vicini alla sinistra del bottone. Con percentuali: arrotondamento per
 * difetto e resti assegnati col metodo dei resti maggiori (a parità, ordine dal bottone).
 */
export function splitPot(amount, winners, order, shares) {
  const ordered = [...winners].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const out = new Map();
  if (!shares) {
    const base = Math.floor(amount / ordered.length);
    let rest = amount - base * ordered.length;
    for (const w of ordered) {
      out.set(w, base + (rest > 0 ? 1 : 0));
      if (rest > 0) rest -= 1;
    }
    return out;
  }
  if (shares.length !== winners.length)
    throw new AppError('VALIDATION', 'Una percentuale per ogni vincitore');
  if (shares.some((p) => !(p > 0))) throw new AppError('VALIDATION', 'Le percentuali devono essere positive');
  const totalPct = shares.reduce((a, b) => a + b, 0);
  if (Math.abs(totalPct - 100) > 1e-9)
    throw new AppError('VALIDATION', 'Le percentuali devono sommare a 100');
  const exact = winners.map((w, i) => ({ w, v: (amount * shares[i]) / 100 }));
  let assigned = 0;
  for (const e of exact) {
    const f = Math.floor(e.v + 1e-9);
    out.set(e.w, f);
    assigned += f;
  }
  let rest = amount - assigned;
  const byRemainder = [...exact].sort(
    (a, b) =>
      b.v - Math.floor(b.v + 1e-9) - (a.v - Math.floor(a.v + 1e-9)) ||
      order.indexOf(a.w) - order.indexOf(b.w),
  );
  for (const e of byRemainder) {
    if (rest <= 0) break;
    out.set(e.w, out.get(e.w) + 1);
    rest -= 1;
  }
  return out;
}

export function settleHand(h, decisions) {
  const { pots, refunds } = computePots(h);
  const order = seatOrderFromButton(h);
  const potResults = [];
  pots.forEach((pot, i) => {
    let d = decisions?.[i];
    if (pot.eligible.length === 1) d = { winners: pot.eligible };
    if (!d || d.winners.length === 0)
      throw new AppError(
        'VALIDATION',
        `Seleziona il vincitore del ${i === 0 ? 'piatto principale' : `side pot ${i}`}`,
      );
    const unique = [...new Set(d.winners)];
    if (unique.length !== d.winners.length) throw new AppError('VALIDATION', 'Vincitore ripetuto');
    for (const w of unique)
      if (!pot.eligible.includes(w))
        throw fail.illegal('Un vincitore selezionato non ha diritto a contendere questo piatto');
    const split = splitPot(pot.amount, unique, order, d.shares);
    potResults.push({
      amount: pot.amount,
      winners: [...split].map(([participantId, amount]) => ({ participantId, amount })),
    });
  });
  const perPlayer = h.seats.map((s) => {
    const refunded = refunds
      .filter((r) => r.participantId === s.participantId)
      .reduce((a, r) => a + r.amount, 0);
    const won = potResults.reduce(
      (a, p) =>
        a + p.winners.filter((w) => w.participantId === s.participantId).reduce((x, w) => x + w.amount, 0),
      0,
    );
    return {
      participantId: s.participantId,
      contributed: s.totalBet,
      refunded,
      won,
      net: won + refunded - s.totalBet,
    };
  });
  const totalIn = perPlayer.reduce((a, p) => a + p.contributed, 0);
  const totalOut = perPlayer.reduce((a, p) => a + p.won + p.refunded, 0);
  if (totalIn !== totalOut)
    throw new AppError('INTERNAL', `Distribuzione non coerente: ${totalIn} ≠ ${totalOut}`);
  return { pots: potResults, refunds, perPlayer };
}

export function streetIndex(s) {
  return STREETS.indexOf(s);
}

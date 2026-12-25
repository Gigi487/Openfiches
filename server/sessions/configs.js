// Regole del tavolo: forma, limiti e coerenza delle configurazioni.
import { DEFAULT_BLACKJACK, DEFAULT_DENOMINATIONS, DEFAULT_POKER } from '../../shared/index.js';
import { AppError } from '../lib/errors.js';
import { bool, HEX_COLOR, int, list, nullable, num, obj, oneOf, opt, parse, str } from '../lib/validation.js';

export { DEFAULT_DENOMINATIONS, DEFAULT_POKER, DEFAULT_BLACKJACK };

const CHIPS = 100_000_000;
const BLIND = 10_000_000;

const blindLevel = obj({
  smallBlind: int(0, BLIND),
  bigBlind: int(0, BLIND),
  ante: int(0, BLIND),
  minutes: int(1, 600),
  isBreak: opt(bool),
});

const pokerConfig = obj(
  {
    variant: oneOf(['TEXAS_HOLDEM', 'OMAHA']),
    bettingStructure: oneOf(['NO_LIMIT', 'POT_LIMIT']),
    mode: oneOf(['CASH', 'TOURNAMENT']),
    maxPlayers: int(2, 10),
    smallBlind: int(0, BLIND),
    bigBlind: int(1, BLIND),
    ante: int(0, BLIND),
    startingStack: int(1, CHIPS),
    minBet: int(1, BLIND),
    maxBet: int(0, CHIPS),
    buyInMin: int(0, CHIPS),
    buyInMax: int(0, CHIPS),
    moveTimeSeconds: int(1, 600),
    rotateButton: bool,
    blindLevels: list(blindLevel, { max: 60 }),
    rebuy: obj({ enabled: bool, amount: int(1, CHIPS), maxPerPlayer: int(0, 50), untilLevel: int(1, 60) }),
    addOn: obj({ enabled: bool, amount: int(1, CHIPS), atLevel: int(1, 60) }),
    prizes: obj({ pool: int(0, CHIPS), percentages: list(num({ above: 0, max: 100 }), { max: 20 }) }),
  },
  (c) => {
    if (c.smallBlind > c.bigBlind) return 'Lo small blind non può superare il big blind';
    if (c.buyInMax > 0 && c.buyInMin > c.buyInMax) return 'Buy-in minimo superiore al massimo';
    if (c.maxBet > 0 && c.maxBet < c.bigBlind)
      return 'La puntata massima deve essere almeno pari al big blind';
    if (c.mode !== 'TOURNAMENT') return null;
    const playable = c.blindLevels.filter((l) => !l.isBreak);
    if (!playable.length) return 'Il torneo richiede almeno un livello di bui';
    if (playable.some((l) => l.bigBlind <= 0 || l.smallBlind > l.bigBlind))
      return 'Livello di bui non valido';
    const pct = c.prizes.percentages.reduce((a, b) => a + b, 0);
    if (c.prizes.percentages.length && Math.abs(pct - 100) > 0.001)
      return 'Le percentuali dei premi devono sommare a 100';
    return null;
  },
);

const blackjackConfig = obj(
  {
    decks: int(1, 8),
    maxPlayers: int(1, 7),
    minBet: int(1, BLIND),
    maxBet: int(1, CHIPS),
    blackjackPayout: oneOf(['3:2', '6:5', '1:1']),
    dealerSoft17: oneOf(['STAND', 'HIT']),
    doubleRule: oneOf(['ANY', 'NINE_TO_ELEVEN', 'TEN_ELEVEN', 'NONE']),
    doubleAfterSplit: bool,
    splitAllowed: bool,
    maxSplitHands: int(2, 4),
    resplit: bool,
    resplitAces: bool,
    hitSplitAces: bool,
    insurance: bool,
    surrender: oneOf(['NONE', 'EARLY', 'LATE']),
    holeCard: oneOf(['PEEK', 'NO_HOLE_CARD']),
    maxSpotsPerPlayer: int(1, 3),
    startingStack: int(0, CHIPS),
  },
  (c) => (c.minBet > c.maxBet ? 'Puntata minima superiore alla massima' : null),
);

const denominationList = list(
  obj({
    value: int(1, BLIND),
    name: str({ min: 1, max: 30 }),
    color: str({ re: HEX_COLOR, bad: 'Colore non valido' }),
    icon: opt(nullable(str({ max: 8 }))),
  }),
  { min: 1, max: 16, tooShort: 'Serve almeno una denominazione' },
);

export function denominationsSchema(v, path) {
  const d = denominationList(v, path);
  if (new Set(d.map((x) => x.value)).size !== d.length)
    throw new AppError('VALIDATION', 'Valori di fiche duplicati');
  return d;
}

export function defaultConfig(gameType) {
  return structuredClone(gameType === 'POKER' ? DEFAULT_POKER : DEFAULT_BLACKJACK);
}

/** Completa la configurazione con i valori predefiniti e la verifica. */
export function validateConfig(gameType, input) {
  const merged = { ...defaultConfig(gameType), ...(typeof input === 'object' && input ? input : {}) };
  // I preset salvati quando il tempo poteva essere illimitato (0) prendono quello predefinito
  if (merged.moveTimeSeconds === 0) merged.moveTimeSeconds = DEFAULT_POKER.moveTimeSeconds;
  return parse(gameType === 'POKER' ? pokerConfig : blackjackConfig, merged);
}

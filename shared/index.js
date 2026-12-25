// Tipi e costanti condivisi tra server e client.
// Nessuna logica di gioco o contabile vive qui: il backend è l'unica fonte autorevole.

export const TX_LABELS = {
  CREDIT: 'Credito',
  DEBIT: 'Debito',
  LOCK: 'Blocco',
  REFUND: 'Rimborso',
  WIN: 'Vincita',
  LOSS: 'Perdita',
  ADJUSTMENT: 'Rettifica',
  TRANSFER: 'Trasferimento',
  REVERSAL: 'Storno',
};

export const SESSION_STATUS_LABELS = {
  DRAFT: 'In configurazione',
  WAITING: 'Attesa giocatori',
  RUNNING: 'In corso',
  PAUSED: 'Sospesa',
  CLOSED: 'Conclusa',
  ARCHIVED: 'Archiviata',
};

export const PARTICIPANT_STATUS_LABELS = {
  PENDING: 'In attesa',
  ACTIVE: 'Al tavolo',
  REJECTED: 'Rifiutato',
  LEFT: 'Uscito',
  REMOVED: 'Rimosso',
  ELIMINATED: 'Eliminato',
};

export const GAME_LABELS = { POKER: 'Poker', BLACKJACK: 'Blackjack' };

// ───────────────────────── Configurazioni ─────────────────────────

export const POKER_VARIANT_LABELS = {
  TEXAS_HOLDEM: "Texas Hold'em",
  OMAHA: 'Omaha',
};

// ───────────────────────── Viste in tempo reale ─────────────────────────

export const STREET_LABELS = {
  PREFLOP: 'Pre-flop',
  FLOP: 'Flop',
  TURN: 'Turn',
  RIVER: 'River',
  SHOWDOWN: 'Showdown',
  COMPLETE: 'Mano conclusa',
};

export const POKER_ACTION_LABELS = {
  FOLD: 'Fold',
  CHECK: 'Check',
  CALL: 'Call',
  BET: 'Bet',
  RAISE: 'Raise',
  ALL_IN: 'All-in',
  ANTE: 'Ante',
  SMALL_BLIND: 'Small blind',
  BIG_BLIND: 'Big blind',
  TIMEOUT_CHECK: 'Check (tempo scaduto)',
  TIMEOUT_FOLD: 'Fold (tempo scaduto)',
};

export const BJ_PHASE_LABELS = {
  BETTING: 'Puntate aperte',
  INSURANCE_ASK: 'Puntate chiuse',
  INSURANCE: 'Assicurazione',
  DEALER_CHECK: 'Il banco controlla le carte',
  PLAYING: 'Tocca ai giocatori',
  SETTLEMENT: 'Tocca al banco',
  COMPLETE: 'Mano pagata',
};

export const BJ_OUTCOME_LABELS = {
  WIN: 'Vittoria',
  LOSS: 'Sconfitta',
  PUSH: 'Pareggio',
  BLACKJACK: 'Blackjack',
  SURRENDER: 'Resa',
};

export const BJ_ACTION_LABELS = {
  HIT: 'Carta',
  STAND: 'Stai',
  DOUBLE: 'Raddoppia',
  SPLIT: 'Dividi',
  SURRENDER: 'Resa',
  INSURANCE: 'Assicurazione',
  NO_INSURANCE: 'No assicurazione',
};

export function formatChips(n) {
  return new Intl.NumberFormat('it-IT', { useGrouping: 'always' }).format(n);
}

// ───────────────────────────── Valori predefiniti ─────────────────────────────

export const DEFAULT_DENOMINATIONS = [
  { value: 1, name: 'Bianca', color: '#F4F1EA' },
  { value: 5, name: 'Rossa', color: '#C8323C' },
  { value: 10, name: 'Blu', color: '#2D5BC4' },
  { value: 25, name: 'Verde', color: '#2E8B57' },
  { value: 50, name: 'Arancio', color: '#E07B26' },
  { value: 100, name: 'Nera', color: '#1C1C1E' },
  { value: 500, name: 'Viola', color: '#6E3FA8' },
  { value: 1000, name: 'Gialla', color: '#E3B53B' },
];

export const DEFAULT_POKER = {
  variant: 'TEXAS_HOLDEM',
  bettingStructure: 'NO_LIMIT',
  mode: 'CASH',
  maxPlayers: 9,
  smallBlind: 5,
  bigBlind: 10,
  ante: 0,
  startingStack: 1000,
  minBet: 10,
  maxBet: 0,
  buyInMin: 200,
  buyInMax: 2000,
  moveTimeSeconds: 60,
  rotateButton: true,
  blindLevels: [
    { smallBlind: 10, bigBlind: 20, ante: 0, minutes: 15 },
    { smallBlind: 15, bigBlind: 30, ante: 0, minutes: 15 },
    { smallBlind: 25, bigBlind: 50, ante: 5, minutes: 15 },
    { smallBlind: 0, bigBlind: 0, ante: 0, minutes: 5, isBreak: true },
    { smallBlind: 50, bigBlind: 100, ante: 10, minutes: 15 },
    { smallBlind: 100, bigBlind: 200, ante: 25, minutes: 15 },
    { smallBlind: 200, bigBlind: 400, ante: 50, minutes: 15 },
  ],
  rebuy: { enabled: false, amount: 1000, maxPerPlayer: 1, untilLevel: 3 },
  addOn: { enabled: false, amount: 1000, atLevel: 4 },
  prizes: { pool: 1000, percentages: [50, 30, 20] },
};

export const DEFAULT_BLACKJACK = {
  decks: 6,
  maxPlayers: 7,
  minBet: 10,
  maxBet: 500,
  blackjackPayout: '3:2',
  dealerSoft17: 'STAND',
  doubleRule: 'ANY',
  doubleAfterSplit: true,
  splitAllowed: true,
  maxSplitHands: 4,
  resplit: true,
  resplitAces: false,
  hitSplitAces: false,
  insurance: true,
  surrender: 'LATE',
  holeCard: 'PEEK',
  maxSpotsPerPlayer: 1,
  startingStack: 1000,
};

/** Configurazioni pronte, proposte alla creazione della lobby. I preset salvati dal dealer restano sul suo dispositivo. */

export const BUILTIN_PRESETS = [
  {
    id: 'cash-5-10',
    name: 'Cash 5/10',
    gameType: 'POKER',
    config: {
      ...DEFAULT_POKER,
      smallBlind: 5,
      bigBlind: 10,
      startingStack: 1000,
      buyInMin: 400,
      buyInMax: 2000,
    },
  },
  {
    id: 'torneo-turbo',
    name: 'Torneo turbo',
    gameType: 'POKER',
    config: {
      ...DEFAULT_POKER,
      mode: 'TOURNAMENT',
      startingStack: 5000,
      smallBlind: 25,
      bigBlind: 50,
      blindLevels: [
        { smallBlind: 25, bigBlind: 50, ante: 0, minutes: 8 },
        { smallBlind: 50, bigBlind: 100, ante: 0, minutes: 8 },
        { smallBlind: 100, bigBlind: 200, ante: 25, minutes: 8 },
        { smallBlind: 200, bigBlind: 400, ante: 50, minutes: 8 },
        { smallBlind: 400, bigBlind: 800, ante: 100, minutes: 8 },
      ],
      rebuy: { enabled: true, amount: 5000, maxPerPlayer: 1, untilLevel: 2 },
      addOn: { enabled: true, amount: 5000, atLevel: 3 },
      prizes: { pool: 1000, percentages: [60, 30, 10] },
    },
  },
  {
    id: 'bj-classico',
    name: 'Blackjack classico 3:2',
    gameType: 'BLACKJACK',
    config: { ...DEFAULT_BLACKJACK },
  },
  {
    id: 'bj-veloce',
    name: 'Blackjack senza assicurazione',
    gameType: 'BLACKJACK',
    config: { ...DEFAULT_BLACKJACK, insurance: false },
  },
];

/** Forma del codice della lobby (validata anche dal server). */
export const LOBBY_CODE_RE = /^[A-Z0-9]{4,10}$/;

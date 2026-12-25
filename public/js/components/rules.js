import { POKER_VARIANT_LABELS } from '../../shared/index.js';
import { h } from '../dom.js';
import { chips } from '../format.js';
import { pair } from '../ui.js';

function pokerRules(c) {
  const tournament = c.mode === 'TOURNAMENT';
  return [
    [
      'Variante',
      `${POKER_VARIANT_LABELS[c.variant]} · ${c.bettingStructure === 'NO_LIMIT' ? 'No Limit' : 'Pot Limit'}`,
    ],
    ['Modalità', tournament ? 'Torneo' : 'Cash game'],
    ['Bui', `${chips(c.smallBlind)} / ${chips(c.bigBlind)}${c.ante ? ` · ante ${chips(c.ante)}` : ''}`],
    c.maxBet && ['Puntata massima', chips(c.maxBet)],
    !tournament &&
      (c.buyInMin || c.buyInMax) && [
        'Buy-in',
        `${chips(c.buyInMin)} – ${c.buyInMax ? chips(c.buyInMax) : 'libero'}`,
      ],
    tournament && ['Stack iniziale', chips(c.startingStack)],
    ['Tempo per agire', `${c.moveTimeSeconds} secondi`],
    ['Giocatori', `fino a ${c.maxPlayers}`],
    tournament &&
      c.rebuy.enabled && [
        'Rebuy',
        `${chips(c.rebuy.amount)} · max ${c.rebuy.maxPerPlayer} · fino al livello ${c.rebuy.untilLevel}`,
      ],
    tournament && c.addOn.enabled && ['Add-on', `${chips(c.addOn.amount)} al livello ${c.addOn.atLevel}`],
    tournament &&
      c.prizes.percentages.length && [
        'Premi virtuali',
        `${chips(c.prizes.pool)} punti · ${c.prizes.percentages.join(' / ')}%`,
      ],
  ];
}

const DOUBLE = {
  ANY: 'su qualsiasi coppia di carte',
  NINE_TO_ELEVEN: 'solo con 9, 10 o 11',
  TEN_ELEVEN: 'solo con 10 o 11',
  NONE: 'non consentito',
};

function blackjackRules(c) {
  return [
    ['Puntata', `da ${chips(c.minBet)} a ${chips(c.maxBet)}`],
    ['Blackjack paga', c.blackjackPayout],
    ['Il banco', c.dealerSoft17 === 'STAND' ? 'sta su soft 17' : 'chiede carta su soft 17'],
    ['Mazzi', c.decks],
    [
      'Raddoppio',
      `${DOUBLE[c.doubleRule]}${c.doubleRule !== 'NONE' && c.doubleAfterSplit ? ', anche dopo lo split' : ''}`,
    ],
    [
      'Split',
      c.splitAllowed
        ? `fino a ${c.maxSplitHands} mani${c.resplitAces ? ', anche assi' : ''}`
        : 'non consentito',
    ],
    ['Assicurazione', c.insurance ? 'paga 2:1' : 'non prevista'],
    ['Resa', { NONE: 'non prevista', EARLY: 'anticipata', LATE: 'tardiva' }[c.surrender]],
    [
      'Carta coperta',
      c.holeCard === 'PEEK' ? 'il banco controlla il Blackjack' : 'europeo, senza carta coperta',
    ],
    ['Mani per giocatore', c.maxSpotsPerPlayer],
  ];
}

/** Riepilogo leggibile delle regole configurate dal dealer. */
export const rulesList = ({ gameType, config }) =>
  h(
    'dl',
    { class: 'divided' },
    (gameType === 'POKER' ? pokerRules(config) : blackjackRules(config))
      .filter(Boolean)
      .map(([k, v]) => pair(k, v)),
  );

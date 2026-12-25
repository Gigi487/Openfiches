// Configurazione del tavolo. Ogni valore viene comunque validato dal server.
import { h, refresh } from '../dom.js';
import { icon } from '../icons.js';
import { button, field, numberInput, option, segmented, select, toggle } from '../ui.js';

const grid = (...children) => h('div', { class: 'config-grid' }, children);
const group = (title, ...children) => h('fieldset', { class: 'group' }, h('legend', null, title), children);
const idOf = (label) => `f-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/** Costruttori di campi legati a un oggetto di configurazione: ogni modifica produce un nuovo oggetto. */
function binder(c, onChange) {
  const set = (key, v) => {
    onChange({ ...c, [key]: v });
    refresh();
  };
  return {
    set,
    num: (label, key, { hint, ...limits } = {}) =>
      field(
        { label, for: idOf(label), hint },
        numberInput({ id: idOf(label), value: c[key], onChange: (n) => set(key, n), min: 0, ...limits }),
      ),
    /** Numero dentro un sotto-oggetto, es. rebuy.amount */
    sub: (label, key, name, limits) =>
      field(
        { label, for: idOf(label) },
        numberInput({
          id: idOf(label),
          value: c[key][name],
          onChange: (n) => set(key, { ...c[key], [name]: n }),
          min: 0,
          ...limits,
        }),
      ),
    flag: (label, key, description) =>
      toggle({ id: idOf(label), label, description, checked: c[key], onChange: (v) => set(key, v) }),
    choice: (label, key, options) =>
      field({ label }, segmented({ label, value: c[key], onChange: (v) => set(key, v), options })),
  };
}

function blindLevels(c, set) {
  const patch = (i, change) =>
    set(
      'blindLevels',
      c.blindLevels.map((l, j) => (j === i ? { ...l, ...change } : l)),
    );
  const cell = (i, key, label) =>
    h(
      'td',
      null,
      numberInput({
        'aria-label': `${label}, livello ${i + 1}`,
        value: c.blindLevels[i][key],
        onChange: (n) => patch(i, { [key]: n }),
        min: key === 'minutes' ? 1 : 0,
      }),
    );
  const add = () => {
    const last = c.blindLevels.filter((l) => !l.isBreak).at(-1) ?? {
      smallBlind: c.smallBlind,
      bigBlind: c.bigBlind,
      ante: 0,
      minutes: 15,
    };
    set('blindLevels', [
      ...c.blindLevels,
      {
        smallBlind: last.smallBlind * 2,
        bigBlind: last.bigBlind * 2,
        ante: last.ante * 2,
        minutes: last.minutes,
      },
    ]);
  };
  return group(
    'Livelli dei bui',
    h(
      'div',
      { class: 'scroll-x' },
      h(
        'table',
        { class: 'levels' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            ['Livello', 'Small blind', 'Big blind', 'Ante', 'Minuti', 'Pausa'].map((t) =>
              h('th', { scope: 'col' }, t),
            ),
            h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Rimuovi')),
          ),
        ),
        h(
          'tbody',
          null,
          c.blindLevels.map((l, i) =>
            h(
              'tr',
              null,
              h('th', { scope: 'row', class: 'num faint' }, i + 1),
              cell(i, 'smallBlind', 'Small blind'),
              cell(i, 'bigBlind', 'Big blind'),
              cell(i, 'ante', 'Ante'),
              cell(i, 'minutes', 'Minuti'),
              h(
                'td',
                null,
                h('input', {
                  type: 'checkbox',
                  checked: !!l.isBreak,
                  'aria-label': `Livello ${i + 1} è una pausa`,
                  onchange: (e) => patch(i, { isBreak: e.target.checked }),
                }),
              ),
              h(
                'td',
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'icon-btn',
                    'aria-label': `Rimuovi livello ${i + 1}`,
                    onclick: () =>
                      set(
                        'blindLevels',
                        c.blindLevels.filter((_, j) => j !== i),
                      ),
                  },
                  icon('close', 18),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
    button({ size: 'sm', class: 'self-start', onclick: add }, icon('plus', 16), 'Aggiungi livello'),
  );
}

export function pokerConfigForm(c, onChange, { lockedMode } = {}) {
  const { set, num, sub, flag, choice } = binder(c, onChange);
  const tournament = c.mode === 'TOURNAMENT';
  const part = (label, key) =>
    toggle({
      id: idOf(label),
      label,
      checked: c[key].enabled,
      onChange: (v) => set(key, { ...c[key], enabled: v }),
    });
  return h(
    'div',
    { class: 'stack' },
    group(
      'Gioco',
      choice('Variante', 'variant', [
        ['TEXAS_HOLDEM', 'Texas Hold’em'],
        ['OMAHA', 'Omaha'],
      ]),
      choice('Struttura delle puntate', 'bettingStructure', [
        ['NO_LIMIT', 'No Limit'],
        ['POT_LIMIT', 'Pot Limit'],
      ]),
      choice('Modalità', 'mode', [
        ['CASH', 'Cash game', lockedMode],
        ['TOURNAMENT', 'Torneo', lockedMode],
      ]),
      grid(
        num('Giocatori max', 'maxPlayers', { min: 2, max: 10 }),
        num('Tempo per agire (s)', 'moveTimeSeconds', {
          min: 10,
          max: 600,
          hint: 'Allo scadere: check se possibile, altrimenti fold',
        }),
      ),
      flag(
        'Rotazione del bottone',
        'rotateButton',
        'Il bottone del dealer passa al giocatore successivo a ogni mano',
      ),
    ),
    group(
      tournament ? 'Bui iniziali e limiti' : 'Bui e limiti',
      grid(
        num('Small blind', 'smallBlind'),
        num('Big blind', 'bigBlind', { min: 1 }),
        num('Ante', 'ante'),
        num('Puntata minima', 'minBet', { min: 1 }),
        num('Puntata massima', 'maxBet', { hint: '0 = nessun tetto' }),
        tournament
          ? num('Stack iniziale', 'startingStack', { min: 1 })
          : [
              num('Buy-in minimo', 'buyInMin'),
              num('Buy-in massimo', 'buyInMax', { hint: '0 = nessun tetto' }),
              num('Importo predefinito', 'startingStack', { min: 1, hint: 'Proposto all’assegnazione' }),
            ],
      ),
    ),
    tournament ? blindLevels(c, set) : null,
    tournament
      ? group(
          'Rebuy, add-on e premi virtuali',
          part('Rebuy', 'rebuy'),
          c.rebuy.enabled
            ? grid(
                sub('Importo rebuy', 'rebuy', 'amount', { min: 1 }),
                sub('Rebuy per giocatore', 'rebuy', 'maxPerPlayer', { max: 50 }),
                sub('Fino al livello', 'rebuy', 'untilLevel', { min: 1 }),
              )
            : null,
          part('Add-on', 'addOn'),
          c.addOn.enabled
            ? grid(
                sub('Importo add-on', 'addOn', 'amount', { min: 1 }),
                sub('Al livello', 'addOn', 'atLevel', { min: 1 }),
              )
            : null,
          grid(sub('Montepremi (punti)', 'prizes', 'pool')),
          field(
            {
              label: 'Ripartizione premi (%)',
              for: 'f-premi',
              hint: 'Separate da virgola, devono sommare a 100. Es. 50, 30, 20',
            },
            h('input', {
              id: 'f-premi',
              class: 'input num',
              draft: c.prizes.percentages.join(', '),
              onblur: (e) =>
                set('prizes', {
                  ...c.prizes,
                  percentages: e.target.value
                    .split(/[,;\s]+/)
                    .map(Number)
                    .filter((n) => n > 0),
                }),
            }),
          ),
        )
      : null,
  );
}

export function blackjackConfigForm(c, onChange) {
  const { set, num, flag, choice } = binder(c, onChange);
  return h(
    'div',
    { class: 'stack' },
    group(
      'Tavolo e puntate',
      grid(
        num('Mazzi', 'decks', { min: 1, max: 8 }),
        num('Giocatori max', 'maxPlayers', { min: 1, max: 7 }),
        num('Mani per giocatore', 'maxSpotsPerPlayer', { min: 1, max: 3 }),
        num('Puntata minima', 'minBet', { min: 1 }),
        num('Puntata massima', 'maxBet', { min: 1 }),
        num('Importo predefinito', 'startingStack', { hint: 'Proposto all’assegnazione' }),
      ),
    ),
    group(
      'Pagamenti e banco',
      choice('Blackjack naturale paga', 'blackjackPayout', [
        ['3:2', '3:2'],
        ['6:5', '6:5'],
        ['1:1', '1:1'],
      ]),
      choice('Soft 17', 'dealerSoft17', [
        ['STAND', 'Il banco sta (S17)'],
        ['HIT', 'Il banco chiede (H17)'],
      ]),
      choice('Carta coperta', 'holeCard', [
        ['PEEK', 'Peek'],
        ['NO_HOLE_CARD', 'Senza carta coperta'],
      ]),
      flag('Assicurazione', 'insurance', 'A ogni mano il dealer decide se offrirla. Paga 2:1'),
      choice('Resa', 'surrender', [
        ['NONE', 'No'],
        ['LATE', 'Tardiva'],
        ['EARLY', 'Anticipata'],
      ]),
    ),
    group(
      'Raddoppio e split',
      field(
        { label: 'Raddoppio consentito', for: 'f-raddoppio' },
        select(
          { id: 'f-raddoppio', value: c.doubleRule, onChange: (v) => set('doubleRule', v) },
          option('ANY', 'Su qualsiasi coppia di carte'),
          option('NINE_TO_ELEVEN', 'Solo con 9, 10 o 11'),
          option('TEN_ELEVEN', 'Solo con 10 o 11'),
          option('NONE', 'Mai'),
        ),
      ),
      flag('Raddoppio dopo lo split', 'doubleAfterSplit'),
      flag('Split', 'splitAllowed'),
      c.splitAllowed
        ? [
            grid(num('Mani massime dopo split', 'maxSplitHands', { min: 2, max: 4 })),
            flag('Nuovo split (resplit)', 'resplit'),
            flag('Nuovo split degli assi', 'resplitAces'),
            flag(
              'Carta sugli assi divisi',
              'hitSplitAces',
              'Se disattivato, gli assi divisi ricevono una sola carta',
            ),
          ]
        : null,
    ),
  );
}

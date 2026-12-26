import { BJ_ACTION_LABELS, BJ_OUTCOME_LABELS, BJ_PHASE_LABELS } from '../../../shared/index.js';
import { send } from '../../api.js';
import { chip, pile, tower } from '../../components/chip.js';
import { cx, h, refresh } from '../../dom.js';
import { chips, signed, toneOf } from '../../format.js';
import { icon } from '../../icons.js';
import { badge, button, card, createActions } from '../../ui.js';

const STATUS = { DOUBLED: 'Raddoppiata', SURRENDERED: 'Resa' };
// Solo le scelte che muovono fiches: carta e stai si dicono al tavolo
const ORDER = ['DOUBLE', 'SPLIT', 'SURRENDER'];

export function createBlackjackPlayer() {
  const actions = createActions();
  let bet = { round: null, stack: [] }; // le fiches scelte, nell'ordine: l'ultima si può togliere

  function betBuilder(v, r) {
    const a = v.blackjack;
    if (bet.round !== r.roundId) bet = { round: r.roundId, stack: [] };
    if (!a.canBet)
      return a.spotsUsed >= a.maxSpots
        ? null
        : card('pad center muted', 'Non puoi puntare adesso');
    const { available } = v.me.balances;
    const disabled = v.session.status !== 'RUNNING';
    const amount = bet.stack.reduce((s, x) => s + x, 0);
    const limit = Math.min(a.maxBet, available);
    const hint =
      amount > available
        ? 'Supera le tue fiches disponibili'
        : amount > a.maxBet
          ? 'Supera la puntata massima'
          : amount && amount < a.minBet
            ? `La puntata minima è ${chips(a.minBet)}`
            : null;
    const setStack = (stack) => {
      bet.stack = stack;
      refresh();
    };
    const confirmBet = async () => {
      if (await actions.run('bet', () => send('/play/bj/bet', { amount }))) setStack([]);
    };
    const colors = new Map(v.session.denominations.map((d) => [d.value, d]));
    return card(
      'felt pad',
      h(
        'div',
        { class: 'row between wrap' },
        h('h3', { class: 'section' }, a.spotsUsed ? 'Aggiungi un’altra mano' : 'La tua puntata'),
        h('p', { class: 'num muted' }, `da ${chips(a.minBet)} a ${chips(a.maxBet)}`),
      ),
      h(
        'div',
        { class: 'bet-spot' },
        h(
          'div',
          { class: 'bet-circle' },
          bet.stack.length
            ? tower(
                bet.stack.map((value) => colors.get(value)),
                52,
              )
            : null,
        ),
        h(
          'div',
          // Azzerata dopo la conferma non va riletta: si sente già "Puntata accettata"
          { class: 'grow', 'aria-live': amount ? 'polite' : 'off', 'aria-atomic': 'true' },
          h('span', { class: 'sr-only' }, 'Puntata '),
          h('p', { class: cx('num amount', amount > limit && 'loss') }, chips(amount)),
          hint ? h('p', { class: 'muted mt-sm' }, hint) : null,
        ),
      ),
      h(
        'div',
        { class: 'bet-chips', role: 'group', 'aria-label': 'Fiches da aggiungere alla puntata' },
        v.session.denominations
          .filter((d) => d.value <= a.maxBet)
          .sort((x, y) => x.value - y.value)
          .map((d) =>
            h(
              'button',
              {
                key: d.value,
                type: 'button',
                class: 'chip-btn',
                disabled: disabled || amount + d.value > limit,
                'aria-label': `Aggiungi ${chips(d.value)}`,
                onclick: () => setStack([...bet.stack, d.value]),
              },
              chip(d, 60),
            ),
          ),
      ),
      h(
        'div',
        { class: 'bet-confirm' },
        button(
          {
            size: 'lg',
            disabled: !bet.stack.length,
            'aria-label': 'Togli l’ultima fiche',
            onclick: () => setStack(bet.stack.slice(0, -1)),
          },
          icon('undo'),
        ),
        button(
          {
            size: 'lg',
            variant: 'primary',
            disabled: disabled || amount < a.minBet || amount > limit,
            loading: actions.busy === 'bet',
            onclick: confirmBet,
          },
          `Conferma puntata${amount ? ` ${chips(amount)}` : ''}`,
        ),
      ),
    );
  }

  function handCard(v, r, x) {
    const allowed = v.blackjack?.handActions.find((a) => a.handId === x.id);
    const can = allowed?.actions ?? [];
    const id = (type) => `${x.id}:${type}`;
    const act = (type, amount) => () =>
      actions.run(id(type), () => send('/play/bj/action', { handId: x.id, type, amount }));
    const main = ORDER.filter((a) => can.includes(a));
    const mustAnswer = can.includes('NO_INSURANCE'); // il dealer aspetta solo la risposta sull'assicurazione
    const tone = ({ WIN: 'positive', BLACKJACK: 'positive', LOSS: 'negative', SURRENDER: 'negative' })[x.outcome];
    const label = x.outcome ? BJ_OUTCOME_LABELS[x.outcome] : STATUS[x.status];

    return card(
      cx('felt pad', mustAnswer && 'my-turn'),
      h(
        'div',
        { class: 'row between top' },
        h(
          'div',
          null,
          h(
            'p',
            { class: 'muted' },
            x.fromSplit ? 'Mano divisa' : 'La tua puntata',
          ),
          h(
            'div',
            { class: 'bet mt-sm' },
            pile(x.bet, v.session.denominations, { width: 44, stacks: 3 }),
            h('p', { class: 'num pot' }, chips(x.bet)),
          ),
          x.insurance ? h('p', { class: 'num small muted' }, `Assicurazione ${chips(x.insurance)}`) : null,
        ),
        label ? badge(tone ?? 'neutral', label) : null,
      ),
      x.payout
        ? h('p', { class: `num title mt ${toneOf(x.payout.profit)}` }, signed(x.payout.profit))
        : null,
      r.phase === 'BETTING'
        ? button(
            {
              block: true,
              class: 'mt',
              loading: actions.busy === id('cancel'),
              onclick: () =>
                actions.run(id('cancel'), () => send('/play/bj/cancel-bet', { handId: x.id }), 'Puntata ritirata'),
            },
            icon('undo', 18),
            'Ritira la puntata',
          )
        : null,
      mustAnswer
        ? h(
            'div',
            { class: 'mt' },
            h(
              'p',
              { class: 'strong' },
              'Vuoi assicurarti? Paga 2:1',
            ),
            h(
              'div',
              { class: 'grid-2 mt' },
              button(
                { size: 'lg', loading: actions.busy === id('NO_INSURANCE'), onclick: act('NO_INSURANCE') },
                'No',
              ),
              button(
                {
                  size: 'lg',
                  variant: 'primary',
                  disabled: !can.includes('INSURANCE'),
                  loading: actions.busy === id('INSURANCE'),
                  onclick: act('INSURANCE', allowed.insuranceMax),
                },
                `Assicura ${chips(allowed.insuranceMax)}`,
              ),
            ),
          )
        : null,
      main.length
        ? h(
            'div',
            { class: 'grid-2 moves mt' },
            main.map((a) =>
              button(
                {
                  key: a,
                  size: 'lg',
                  class: 'two-lines',
                  variant: a === 'SURRENDER' ? 'danger' : 'secondary',
                  loading: actions.busy === id(a),
                  onclick: act(a),
                },
                BJ_ACTION_LABELS[a],
                a === 'DOUBLE' || a === 'SPLIT'
                  ? h('span', { class: 'num small muted' }, `+${chips(x.bet)}`)
                  : null,
              ),
            ),
          )
        : null,
    );
  }

  /** Com'è andata l'ultima mano: resta visibile mentre si punta per la successiva. */
  function lastResult(v) {
    const last = v.session.lastBlackjack;
    const mine = last?.players.find((p) => p.participantId === v.me.id);
    if (!mine) return null;
    return h(
      'p',
      { class: 'row between muted' },
      `Mano #${last.roundNumber}: ${mine.outcomes.map((o) => BJ_OUTCOME_LABELS[o].toLowerCase()).join(', ')}`,
      h('span', { class: `num strong ${toneOf(mine.net)}` }, signed(mine.net)),
    );
  }

  return {
    view(v) {
      const r = v.session.blackjack;
      const last = lastResult(v);
      if (!r) return last ? card('pad', last) : null;
      const mine = r.hands.filter((x) => x.participantId === v.me.id);
      const betting = r.phase === 'BETTING';
      return [
        h(
          'div',
          null,
          h('p', { class: 'muted' }, `Mano #${r.roundNumber}`),
          h('h3', { class: 'heading' }, BJ_PHASE_LABELS[r.phase]),
          betting ? last : null,
        ),
        mine.map((x, i) =>
          h(
            'div',
            {
              key: x.id,
              role: 'group',
              'aria-label': mine.length > 1 ? `Mano ${i + 1} di ${mine.length}` : 'La tua mano',
            },
            handCard(v, r, x),
          ),
        ),
        betting && v.blackjack ? betBuilder(v, r) : null,
        !betting && !mine.length ? card('pad center muted', 'Non hai puntato in questa mano') : null,
      ];
    },
  };
}

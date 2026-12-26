import { POKER_ACTION_LABELS, STREET_LABELS } from '../../../shared/index.js';
import { announce } from '../../accessibility.js';
import { send } from '../../api.js';
import { pile } from '../../components/chip.js';
import { positionMarks, tournamentClock } from '../../components/poker-table.js';
import { cx, h, refresh, refreshIn, watcher } from '../../dom.js';
import { chips, countdown, toneOf } from '../../format.js';
import { icon } from '../../icons.js';
import { abbr, badge, button, card, createActions, field, numberInput, sheet, stat, uid } from '../../ui.js';

/** Barra del tempo: un'animazione sola, dal tempo rimasto a zero. Il numero accanto dice la stessa cosa. */
function timerBar(deadline, left, seconds) {
  const start = (el) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const from = Math.min(1, left / (seconds * 1000));
    el.animate([{ transform: `scaleX(${from})` }, { transform: 'scaleX(0)' }], {
      duration: Math.max(left, 0),
      easing: 'linear',
      fill: 'forwards',
    });
  };
  return h('div', { key: deadline, class: 'timer', 'aria-hidden': 'true' }, h('span', { onmount: start }));
}

export function createPokerPlayer() {
  const actions = createActions();
  const amountId = uid('rilancio');
  let dialog = null; // null | 'fold' | 'raise' | 'allin'
  let to = 0; // totale della puntata nel giro; mentre lo si scrive può essere fuori dai limiti
  const watch = watcher();

  async function act(type, amount) {
    if (actions.busy) return;
    await actions.run(type, () => send('/play/poker/action', { type, amount }));
    dialog = null;
    refresh();
  }
  const open = (which, start = 0) => {
    dialog = which;
    to = start;
    refresh();
  };
  const close = () => {
    dialog = null;
    refresh();
  };

  function tournament(t) {
    const clock = tournamentClock(t);
    return card(
      'pad stats-3',
      stat(
        clock.level,
        `Bui ${chips(t.level.smallBlind)}/${chips(t.level.bigBlind)}${t.level.ante ? ` · ante ${chips(t.level.ante)}` : ''}`,
      ),
      stat(t.paused ? 'Timer in pausa' : 'Prossimo livello', countdown(clock.left)),
      stat('In gioco', t.playersLeft),
    );
  }

  function betweenHands(v, hand) {
    const mine = hand?.status === 'SETTLED' && hand.result?.net.find((n) => n.participantId === v.me.id);
    if (mine)
      return card(
        'pad-lg center',
        h('p', { class: 'muted' }, `Mano #${hand.handNumber}`),
        h(
          'p',
          { class: cx('num pot', mine.net ? toneOf(mine.net) : null) },
          mine.net > 0
            ? `Hai vinto ${chips(mine.net)}`
            : mine.net < 0
              ? `Hai perso ${chips(-mine.net)}`
              : 'Pari',
        ),
      );
    if (hand?.status === 'VOIDED')
      return card('pad-lg center muted', `Mano #${hand.handNumber} annullata: puntate restituite`);
    // A tavolo fermo lo dice già l'avviso in alto
    return v.session.status === 'RUNNING' ? card('pad-lg center muted', 'In attesa della prossima mano') : null;
  }

  function table(v, hand) {
    const showPots = hand.pots.length > 1 && (hand.street === 'SHOWDOWN' || hand.seats.some((s) => s.allIn));
    return card(
      'felt pad',
      h(
        'div',
        { class: 'row between muted' },
        h(
          'h3',
          null,
          `Mano #${hand.handNumber} · `,
          h('span', { class: 'strong ink' }, STREET_LABELS[hand.street]),
        ),
        h('p', { class: 'num' }, `Bui ${chips(hand.smallBlind)}/${chips(hand.bigBlind)}`),
      ),
      h(
        'div',
        { class: 'row between mt' },
        h(
          'div',
          { class: 'pot-block' },
          pile(hand.potTotal, v.session.denominations, { width: 38, stacks: 3 }),
          h('div', null, h('p', { class: 'muted' }, 'Piatto'), h('p', { class: 'num pot' }, chips(hand.potTotal))),
        ),
        showPots
          ? h(
              'div',
              { class: 'num small muted right' },
              hand.pots.map((p) => h('p', null, `${p.label}: ${chips(p.amount)}`)),
            )
          : null,
      ),
      h(
        'ul',
        { class: 'seats mt', 'aria-label': 'Giocatori nella mano' },
        hand.seats.map((s) =>
          h(
            'li',
            {
              key: s.participantId,
              class: cx(s.participantId === hand.toActParticipantId && 'on-turn', s.folded && 'dim'),
              'aria-current': s.participantId === hand.toActParticipantId ? 'true' : null, // tocca a questo giocatore
            },
            h(
              'span',
              { class: 'seat-name' },
              s.nickname,
              s.participantId === v.me.id ? h('span', { class: 'faint' }, '\u00a0(tu)') : null,
              positionMarks(hand, s),
              s.folded ? badge('neutral', 'Fold') : s.allIn ? badge('accent', 'All-in') : null,
            ),
            h(
              'span',
              { class: 'seat-amounts' },
              h('span', { class: 'num muted seat-stack' }, h('span', { class: 'sr-only' }, 'stack '), chips(s.stack)),
              h(
                'span',
                { class: cx('num strong seat-bet', s.roundBet ? 'accent' : 'faint') },
                h('span', { class: 'sr-only' }, 'puntata del giro '),
                s.roundBet ? chips(s.roundBet) : abbr('–', 'nessuna'),
              ),
            ),
          ),
        ),
      ),
      h('p', { class: 'small faint right mt-sm', 'aria-hidden': 'true' }, 'stack · puntata del giro'),
    );
  }

  /** Barra delle azioni: in basso, grande, solo quando tocca al giocatore. */
  function actionBar(hand, seat, find, seconds) {
    const check = find('CHECK');
    const call = find('CALL');
    const raise = find('RAISE') ?? find('BET');
    const canAllIn = find('ALL_IN') || (call && seat.stack <= (call.amount ?? 0));
    const left = hand.turnDeadline ? new Date(hand.turnDeadline) - Date.now() : null;
    const main = (type, amount) =>
      button(
        {
          key: type,
          variant: 'primary',
          size: 'lg',
          class: 'two-lines',
          loading: actions.busy === type,
          onclick: () => act(type),
        },
        h('span', null, POKER_ACTION_LABELS[type]),
        amount ? h('span', { class: 'num small' }, chips(amount)) : null,
      );
    return card(
      'pad-sm my-turn',
      h(
        'div',
        { class: 'row between' },
        h('h3', { class: 'turn-title' }, 'Tocca a te'),
        left !== null
          ? h('p', { class: cx('num turn-title', left < 10_000 && 'loss') }, countdown(left))
          : null,
      ),
      left !== null ? timerBar(hand.turnDeadline, left, seconds) : null,
      h(
        'div',
        { class: 'grid-3 mt' },
        button(
          {
            variant: 'danger',
            size: 'lg',
            loading: actions.busy === 'FOLD',
            // Con il check gratis un fold è quasi sempre un tocco sbagliato: solo allora si chiede conferma
            onclick: () => (check ? open('fold') : act('FOLD')),
          },
          POKER_ACTION_LABELS.FOLD,
        ),
        check ? main('CHECK') : call ? main('CALL', call.amount) : h('span'),
        raise
          ? button(
              { size: 'lg', onclick: () => open('raise', raise.min) },
              POKER_ACTION_LABELS[raise.type],
            )
          : canAllIn
            ? button({ size: 'lg', onclick: () => open('allin') }, POKER_ACTION_LABELS.ALL_IN)
            : h('span'),
      ),
    );
  }

  /** Il tempo che passa si vede; chi non lo vede lo sente due volte: all'inizio del turno e a 10 secondi dalla fine. */
  function sayTime(hand, myTurn) {
    if (!myTurn || !hand.turnDeadline) return;
    const left = Math.round((new Date(hand.turnDeadline) - Date.now()) / 1000);
    watch([hand.turnDeadline, left <= 10], () =>
      left > 10 ? announce(`Hai ${left} secondi per scegliere`) : announce(`Restano ${Math.max(left, 0)} secondi`, true),
    );
  }

  function waitingFor(v, hand) {
    const next = hand.seats.find((s) => s.participantId === hand.toActParticipantId);
    if (next)
      return [
        'Tocca a ',
        h('span', { class: 'strong ink' }, next.nickname),
        v.poker?.toCall > 0 ? ` · per restare servono ${chips(v.poker.toCall)}` : null,
      ];
    return hand.street === 'SHOWDOWN' ? 'Il dealer assegna il piatto' : 'Il dealer distribuisce le carte';
  }

  function raiseSheet(hand, seat, raise, allIn) {
    const { min, max } = raise;
    const step = hand.bigBlind || 1;
    const clamp = (n) => Math.max(min, Math.min(max, n));
    const set = (n) => {
      to = clamp(n);
      refresh();
    };
    const allInTo = seat.roundBet + seat.stack;
    const valid = to >= min && to <= max;
    const isAllIn = valid && to >= allInTo && !!allIn;
    const confirmLabel = () => {
      if (to < min) return `Minimo ${chips(min)}`;
      if (to > max) return `Massimo ${chips(max)}`;
      if (isAllIn) return `${POKER_ACTION_LABELS.ALL_IN} ${chips(allInTo)}`;
      return `${POKER_ACTION_LABELS[raise.type]} ${raise.type === 'BET' ? '' : 'a '}${chips(to)}`;
    };
    // Scrivendo 240 si passa da 2 e da 24: l'errore compare solo quando l'importo ha già tutte le sue cifre
    const wrong = to > max || (to < min && String(to).length >= String(min).length);
    const presets = [
      ['Minimo', min],
      ['½ piatto', Math.round(hand.potTotal / 2) + seat.roundBet],
      ['Piatto', hand.potTotal + seat.roundBet],
      ['Massimo', max],
    ];
    const stepButton = (name, label, n, disabled) =>
      h(
        'button',
        {
          type: 'button',
          class: 'step-lg',
          disabled,
          'aria-label': `${label} di ${step}`,
          onclick: () => set(n),
        },
        icon(name, 24),
      );
    return sheet(
      {
        title: raise.type === 'BET' ? 'Quanto punti?' : 'A quanto rilanci?',
        onClose: close,
        footer: [
          button({ block: true, size: 'lg', onclick: close }, 'Annulla'),
          button(
            {
              block: true,
              size: 'lg',
              variant: 'primary',
              loading: !!actions.busy,
              disabled: !valid,
              onclick: () => (isAllIn ? act('ALL_IN') : act(raise.type, to)),
            },
            confirmLabel(),
          ),
        ],
      },
      h(
        'div',
        { class: 'stack raise' },
        // L'importo ha una riga tutta sua: può essere lungo e ingrandito senza spingere fuori i pulsanti
        field(
          {
            label: 'Totale nel giro',
            for: amountId,
            error: wrong && (to > max ? `Il massimo è ${chips(max)}` : `Il minimo è ${chips(min)}`),
          },
          // Senza limiti sul campo: l'importo scritto non cambia mai da solo, è il pulsante a fermarsi
          numberInput({
            id: amountId,
            class: 'amount raise-amount',
            enterkeyhint: 'done',
            value: to,
            onChange: (n) => (to = n),
          }),
        ),
        h(
          'p',
          { class: 'num small muted', 'aria-live': 'polite', 'aria-atomic': 'true' },
          valid
            ? [
                h('span', { class: 'sr-only' }, `In tutto ${chips(to)}: `),
                `aggiungi ${chips(to - seat.roundBet)} · ti restano ${chips(allInTo - to)}`,
              ]
            : '\u00a0',
        ),
        h(
          'div',
          { class: 'row' },
          stepButton('minus', 'Diminuisci', clamp(to) - step, to <= min),
          h('input', {
            type: 'range',
            class: 'grow',
            min,
            max,
            step: 1,
            value: clamp(to),
            'aria-label': 'Importo',
            'aria-valuetext': `${chips(clamp(to))} fiches`,
            oninput: (e) => set(Number(e.target.value)),
          }),
          stepButton('plus', 'Aumenta', clamp(to) + step, to >= max),
        ),
        h(
          'div',
          { class: 'raise-presets' },
          presets.map(([label, n]) => button({ key: label, size: 'sm', onclick: () => set(n) }, label)),
        ),
      ),
    );
  }

  const foldSheet = () =>
    sheet(
      {
        title: 'Fare fold? Il check è gratis',
        onClose: close,
        describedby: 'fold-testo',
        footer: [
          button({ block: true, size: 'lg', loading: actions.busy === 'FOLD', onclick: () => act('FOLD') }, POKER_ACTION_LABELS.FOLD),
          button(
            {
              block: true,
              size: 'lg',
              variant: 'primary',
              loading: actions.busy === 'CHECK',
              onclick: () => act('CHECK'),
            },
            POKER_ACTION_LABELS.CHECK,
          ),
        ],
      },
      h(
        'p',
        { class: 'muted', id: 'fold-testo' },
        'Con il check resti in gioco senza aggiungere fiches.',
      ),
    );

  const allInSheet = (seat) =>
    sheet(
      {
        title: 'Confermi l’all-in?',
        onClose: close,
        describedby: 'allin-testo',
        footer: [
          button({ block: true, onclick: close }, 'Annulla'),
          button(
            {
              block: true,
              variant: 'primary',
              loading: actions.busy === 'ALL_IN',
              onclick: () => act('ALL_IN'),
            },
            `All-in ${chips(seat.stack)}`,
          ),
        ],
      },
      h(
        'p',
        { class: 'muted', id: 'allin-testo' },
        `Metti in gioco tutte le tue ${chips(seat.stack)} fiches.`,
      ),
    );

  return {
    view(v) {
      const { poker: hand, tournament: t } = v.session;
      const active = hand?.status === 'ACTIVE';
      // Se il turno passa (es. tempo scaduto) la finestra si chiude, e non si riapre da sola al turno dopo
      if (!active || !v.poker?.isMyTurn) dialog = null;
      if (t || (active && hand.turnDeadline)) refreshIn(250);
      const top = t ? tournament(t) : null;
      if (!active) return [top, betweenHands(v, hand)];

      const seat = hand.seats.find((s) => s.participantId === v.me.id);
      const find = (type) => v.poker?.allowed.find((a) => a.type === type);
      const raise = find('RAISE') ?? find('BET');
      const myTurn = !!v.poker?.isMyTurn;
      sayTime(hand, myTurn);
      return [
        top,
        table(v, hand),
        seat && !seat.folded
          ? h(
              'div',
              { class: 'action-bar' },
              myTurn ? actionBar(hand, seat, find, v.session.config.moveTimeSeconds) : card('pad center muted', waitingFor(v, hand)),
            )
          : card('pad center muted', seat ? 'Hai fatto fold' : 'Non partecipi a questa mano'),
        dialog === 'fold' && find('CHECK') ? foldSheet() : null,
        dialog === 'raise' && raise ? raiseSheet(hand, seat, raise, find('ALL_IN')) : null,
        dialog === 'allin' ? allInSheet(seat) : null,
      ];
    },
  };
}

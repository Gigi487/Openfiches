import { STREET_LABELS } from '../../../shared/index.js';
import { announce } from '../../accessibility.js';
import { send } from '../../api.js';
import { positionMarks, tournamentClock } from '../../components/poker-table.js';
import { cx, h, refresh, refreshIn, watcher } from '../../dom.js';
import { chips, countdown, toneOf } from '../../format.js';
import { icon } from '../../icons.js';
import { abbr, badge, button, card, createActions, sheet, stat } from '../../ui.js';

export function createPokerPlayer() {
  const actions = createActions();
  let dialog = null; // null | 'raise' | 'allin'
  let to = 0;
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
        h('p', { class: 'muted' }, `Mano #${hand.handNumber} conclusa`),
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
    return card(
      'pad-lg center muted',
      hand?.status === 'VOIDED'
        ? `Mano #${hand.handNumber} annullata dal dealer: le puntate sono state restituite.`
        : 'In attesa della prossima mano.',
    );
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
          null,
          h('p', { class: 'small muted' }, 'Piatto'),
          h('p', { class: 'num pot' }, chips(hand.potTotal)),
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
              s.participantId === v.me.id ? h('span', { class: 'faint' }, ' (tu)') : null,
            ),
            positionMarks(hand, s),
            s.folded ? badge('neutral', 'Fold') : s.allIn ? badge('brass', 'All-in') : null,
            h(
              'span',
              { class: 'seat-amounts' },
              h('span', { class: 'num muted seat-stack' }, h('span', { class: 'sr-only' }, 'stack '), chips(s.stack)),
              h(
                'span',
                { class: cx('num strong seat-bet', s.roundBet ? 'brass' : 'faint') },
                h('span', { class: 'sr-only' }, 'puntata del giro '),
                s.roundBet ? chips(s.roundBet) : abbr('–', 'nessuna'),
              ),
            ),
          ),
        ),
      ),
      h('p', { class: 'tiny faint right', 'aria-hidden': 'true' }, 'stack · puntata del giro'),
    );
  }

  /** Barra delle azioni: in basso, grande, solo quando tocca al giocatore. */
  function actionBar(hand, seat, find) {
    const call = find('CALL');
    const raise = find('RAISE') ?? find('BET');
    const canAllIn = find('ALL_IN') || (call && seat.stack <= (call.amount ?? 0));
    const left = hand.turnDeadline ? new Date(hand.turnDeadline) - Date.now() : null;
    const main = (type, label, amount) =>
      button(
        {
          key: type,
          variant: 'primary',
          size: 'lg',
          class: 'two-lines',
          loading: actions.busy === type,
          onclick: () => act(type),
        },
        h('span', null, label),
        amount ? h('span', { class: 'num small' }, chips(amount)) : null,
      );
    return card(
      'pad-sm my-turn',
      h(
        'div',
        { class: 'row between' },
        h('h3', { class: 'strong brass' }, 'Tocca a te'),
        left !== null
          ? h('p', { class: cx('num strong', left < 10_000 ? 'loss' : 'muted') }, countdown(left))
          : null,
      ),
      h(
        'div',
        { class: 'grid-3 mt-sm' },
        button(
          { variant: 'danger', size: 'lg', loading: actions.busy === 'FOLD', onclick: () => act('FOLD') },
          'Passa',
        ),
        find('CHECK') ? main('CHECK', 'Check') : call ? main('CALL', 'Chiama', call.amount) : h('span'),
        raise
          ? button(
              { size: 'lg', onclick: () => open('raise', raise.min) },
              raise.type === 'BET' ? 'Punta' : 'Rilancia',
            )
          : canAllIn
            ? button({ size: 'lg', onclick: () => open('allin') }, 'All-in')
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
        v.poker?.toCall > 0 ? ` · per restare in gioco servono ${chips(v.poker.toCall)}` : null,
      ];
    return hand.street === 'SHOWDOWN'
      ? 'Showdown: il dealer sta assegnando il piatto'
      : 'Giro di puntate concluso: il dealer distribuisce le carte';
  }

  function raiseSheet(hand, seat, raise, allIn) {
    const { min, max } = raise;
    const step = hand.bigBlind || 1;
    const clamp = (n) => Math.max(min, Math.min(max, n));
    const set = (n) => {
      to = clamp(n);
      refresh();
    };
    to = clamp(to);
    const allInTo = seat.roundBet + seat.stack;
    const isAllIn = to >= allInTo && !!allIn;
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
        title: raise.type === 'BET' ? 'Quanto punti?' : 'Di quanto rilanci?',
        onClose: close,
        footer: [
          button({ block: true, size: 'lg', onclick: close }, 'Annulla'),
          button(
            {
              block: true,
              size: 'lg',
              variant: 'primary',
              loading: !!actions.busy,
              onclick: () => (isAllIn ? act('ALL_IN') : act(raise.type, to)),
            },
            isAllIn
              ? `All-in ${chips(allInTo)}`
              : `${raise.type === 'BET' ? 'Punta' : 'Rilancia a'} ${chips(to)}`,
          ),
        ],
      },
      h(
        'div',
        { class: 'stack' },
        h(
          'div',
          { class: 'row between' },
          stepButton('minus', 'Diminuisci', to - step, to <= min),
          h(
            'div',
            { class: 'center', 'aria-live': 'polite', 'aria-atomic': 'true' },
            h('p', { class: 'num amount' }, chips(to)),
            h(
              'p',
              { class: 'num small faint' },
              `aggiungi ${chips(to - seat.roundBet)} · ti restano ${chips(allInTo - to)}`,
            ),
          ),
          stepButton('plus', 'Aumenta', to + step, to >= max),
        ),
        h('input', {
          type: 'range',
          min,
          max,
          step: 1,
          value: to,
          'aria-label': 'Importo',
          'aria-valuetext': `${chips(to)} fiches`,
          oninput: (e) => set(Number(e.target.value)),
        }),
        h(
          'div',
          { class: 'grid-4' },
          presets.map(([label, n]) => button({ key: label, size: 'sm', onclick: () => set(n) }, label)),
        ),
        h(
          'p',
          { class: 'small faint' },
          `Minimo ${chips(min)} · massimo ${chips(max)}. L’importo è il totale della tua puntata in questo giro.`,
        ),
      ),
    );
  }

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
        `Metti in gioco tutte le tue ${chips(seat.stack)} fiches. La parte che nessuno può coprire ti viene restituita.`,
      ),
    );

  return {
    view(v) {
      const { poker: hand, tournament: t } = v.session;
      const active = hand?.status === 'ACTIVE';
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
              myTurn ? actionBar(hand, seat, find) : card('pad center muted', waitingFor(v, hand)),
            )
          : card('pad center muted', seat ? 'Hai passato questa mano.' : 'Non partecipi a questa mano.'),
        // Se il turno passa (es. tempo scaduto) la finestra si chiude da sola
        dialog === 'raise' && myTurn && raise ? raiseSheet(hand, seat, raise, find('ALL_IN')) : null,
        dialog === 'allin' && myTurn ? allInSheet(seat) : null,
      ];
    },
  };
}

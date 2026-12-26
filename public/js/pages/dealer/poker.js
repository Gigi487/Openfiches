import { POKER_ACTION_LABELS, STREET_LABELS } from '../../../shared/index.js';
import { send } from '../../api.js';
import { pile } from '../../components/chip.js';
import { positionMarks, streetSteps, tournamentClock } from '../../components/poker-table.js';
import { cx, h, isPc, refresh, refreshIn } from '../../dom.js';
import { chips, countdown, signed, time } from '../../format.js';
import { icon } from '../../icons.js';
import { badge, button, card, createActions, numberInput, segmented } from '../../ui.js';

const actionText = (type, amount) =>
  `${POKER_ACTION_LABELS[type] ?? type}${amount ? ` ${chips(amount)}` : ''}`;

export function createPokerControl({ confirm }) {
  const actions = createActions();
  let showdown = { key: null };

  const act = (id, path, body, success) => actions.run(id, () => send(path, body), success);

  const ask = (base, kind) => {
    const [title, confirmLabel, text, path] = {
      void: [
        'Annullare la mano in corso?',
        'Annulla la mano',
        'Le puntate tornano ai giocatori.',
        'void',
      ],
      undo: [
        'Annullare l’ultima azione?',
        'Annulla azione',
        'Le fiches impegnate con quell’azione tornano al giocatore.',
        'undo-action',
      ],
      unsettle: [
        'Annullare l’esito della mano?',
        'Annulla esito',
        'La mano torna allo showdown.',
        'undo-settlement',
      ],
    }[kind];
    confirm.ask({
      title,
      confirmLabel,
      text,
      destructive: kind !== 'undo',
      requireReason: true,
      success: 'Operazione registrata',
      onConfirm: (reason) => send(`${base}/${path}`, { reason }),
    });
  };

  // ── Tra una mano e l'altra ──

  function lastHand(hand) {
    if (!hand) return null;
    const nick = new Map(hand.seats.map((s) => [s.participantId, s.nickname]));
    const net = (hand.result?.net ?? []).filter((n) => n.net !== 0).sort((a, b) => b.net - a.net);
    return [
      h(
        'p',
        { class: 'muted' },
        `Mano #${hand.handNumber}${hand.status === 'VOIDED' ? ' · annullata' : ''}`,
      ),
      h(
        'ul',
        { class: 'row wrap mt' },
        net.map((n) =>
          h(
            'li',
            { key: n.participantId, class: 'pill' },
            `${nick.get(n.participantId)} `,
            h('span', { class: `num strong ${n.net > 0 ? 'win' : 'loss'}` }, signed(n.net)),
          ),
        ),
      ),
    ];
  }

  function idle(v, base) {
    const running = v.status === 'RUNNING';
    const eligible = v.participants.filter(
      (p) => p.status === 'ACTIVE' && !p.sittingOut && p.seat !== null && p.balances.available > 0,
    ).length;
    const title = !running
      ? v.status === 'PAUSED'
        ? 'Tavolo sospeso'
        : 'Partita non avviata'
      : v.tournament?.finished
        ? 'Torneo concluso'
        : eligible < 2
          ? 'Servono due giocatori con fiches'
          : 'Pronti per la prossima mano';
    const canDeal = running && !v.tournament?.finished;
    return card(
      'felt table',
      h('h2', { class: 'phase' }, title),
      lastHand(v.poker),
      canDeal || v.canUndoSettlement
        ? h(
            'div',
            { class: 'table-actions' },
            canDeal
              ? button(
                  {
                    variant: 'primary',
                    size: 'lg',
                    disabled: eligible < 2,
                    loading: actions.busy === 'new',
                    onclick: () => act('new', `${base}/hands`),
                  },
                  'Nuova mano',
                )
              : null,
            v.canUndoSettlement
              ? button(
                  { size: 'lg', onclick: () => ask(base, 'unsettle') },
                  icon('undo', 18),
                  'Annulla esito',
                )
              : null,
          )
        : null,
    );
  }

  // ── Mano in corso ──

  function handTable(hand) {
    return h(
      'div',
      { class: 'scroll-x', role: 'region', 'aria-label': 'Giocatori nella mano', tabindex: 0 },
      h(
        'table',
        { class: 'data hand-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { scope: 'col' }, 'Giocatore'),
            ['Stack', 'Giro', 'Totale', 'Ultima azione'].map((t) => h('th', { scope: 'col', class: 'right' }, t)),
          ),
        ),
        h(
          'tbody',
          null,
          hand.seats.map((s) => {
            const isTurn = s.participantId === hand.toActParticipantId;
            const last = s.lastAction ? actionText(s.lastAction.type, s.lastAction.amount) : null;
            return h(
              'tr',
              { key: s.participantId, class: cx(isTurn && 'on-turn', s.folded && 'dim') },
              h(
                'th',
                { scope: 'row' },
                h(
                  'span',
                  { class: 'row wrap tight' },
                  h(
                    'span',
                    { class: 'medium' },
                    isTurn ? h('span', { class: 'dot dot-turn', role: 'img', 'aria-label': 'Di turno' }) : null,
                    s.nickname,
                  ),
                  positionMarks(hand, s),
                  s.allIn ? badge('accent', 'All-in') : null,
                  s.folded ? badge('neutral', 'Fold') : null,
                ),
                // Sugli schermi stretti (e con lo zoom) le ultime due colonne diventano questa riga
                h('span', { class: 'narrow-only small muted' }, `totale ${chips(s.totalBet)}${last ? ` · ${last}` : ''}`),
              ),
              h('td', { class: 'num right' }, chips(s.stack)),
              h(
                'td',
                { class: cx('num right strong', s.roundBet ? 'accent' : 'faint') },
                s.roundBet ? chips(s.roundBet) : '–',
              ),
              h('td', { class: 'num right muted' }, chips(s.totalBet)),
              h(
                'td',
                { class: 'right muted' },
                last ?? '—',
              ),
            );
          }),
        ),
      ),
    );
  }

  function pots(hand) {
    // Su PC allo showdown ogni piatto ha già la sua riga, con i nomi di chi lo contende
    const list = isPc() && hand.street === 'SHOWDOWN' ? [] : hand.pots;
    const relevant = list.length > 1 || hand.refunds.length;
    if (!relevant || !(hand.street === 'SHOWDOWN' || hand.seats.some((s) => s.allIn))) return null;
    const nick = (id) => hand.seats.find((s) => s.participantId === id)?.nickname;
    return h(
      'div',
      { class: 'row wrap pots' },
      list.map((p) => badge('neutral', `${p.label}: ${chips(p.amount)} · ${p.eligible.length} giocatori`)),
      hand.refunds.map((r) =>
        badge('neutral', `Da restituire a ${nick(r.participantId)}: ${chips(r.amount)}`),
      ),
    );
  }

  /** Che cosa sta succedendo: il titolo grande, un avviso se serve e, se qualcuno deve agire, il tempo che gli resta. */
  function now(v, hand) {
    const seat = hand.seats.find((s) => s.participantId === hand.toActParticipantId);
    if (hand.street === 'SHOWDOWN') return ['Assegna il piatto', null];
    if (!seat) return ['Giro concluso', null];
    const connected = v.participants.find((p) => p.id === seat.participantId)?.connected;
    return [
      `Tocca a ${seat.nickname}`,
      connected ? null : 'Non collegato',
      hand.turnDeadline ? new Date(hand.turnDeadline) - Date.now() : null,
    ];
  }

  // ── Showdown ──

  /** La scelta dei vincitori: { rows = una riga per piatto, copy = stessi vincitori ovunque, confirm = pulsante di conferma } */
  function assignPots(v, hand, base) {
    const key = `${hand.roundId}:${hand.pots.length}`;
    if (showdown.key !== key)
      showdown = {
        key,
        pots: hand.pots.map((p) => ({
          winners: p.eligible.length === 1 ? [...p.eligible] : [],
          percent: false,
          shares: {},
        })),
      };
    const choice = showdown.pots;
    const nick = new Map(hand.seats.map((s) => [s.participantId, s.nickname]));
    const splitOk = (c) =>
      !c.percent || c.winners.length < 2 || c.winners.reduce((a, id) => a + (c.shares[id] ?? 0), 0) === 100;
    const ready = choice.every((c) => c.winners.length && splitOk(c));

    // Il vincitore del piatto principale è spesso anche quello dei side pot che può contendere
    const copyMain = () => {
      choice.forEach((c, i) => {
        if (i && !c.winners.length)
          c.winners = choice[0].winners.filter((id) => hand.pots[i].eligible.includes(id));
      });
      refresh();
    };
    const settle = () =>
      act(
        'settle',
        `${base}/settle`,
        {
          pots: choice.map((c) => ({
            winners: c.winners,
            ...(c.percent && c.winners.length > 1
              ? { shares: c.winners.map((id) => c.shares[id] ?? 0) }
              : {}),
          })),
        },
      );

    return {
      rows: hand.pots.map((p, i) => {
        const c = choice[i];
        return h(
          'fieldset',
          { class: 'group mt' },
          h('legend', null, `${p.label} · `, h('span', { class: 'num' }, chips(p.amount))),
          h(
            'div',
            { class: 'row wrap', role: 'group', 'aria-label': `Vincitori ${p.label}` },
            p.eligible.map((id) => {
              const on = c.winners.includes(id);
              return h(
                'button',
                {
                  key: id,
                  type: 'button',
                  class: 'choice',
                  'aria-pressed': String(on),
                  disabled: p.eligible.length === 1,
                  onclick: () => {
                    c.winners = on ? c.winners.filter((x) => x !== id) : [...c.winners, id];
                    refresh();
                  },
                },
                on ? icon('check', 16) : null,
                nick.get(id),
              );
            }),
          ),
          c.winners.length > 1
            ? [
                segmented({
                  label: 'Divisione',
                  small: true,
                  value: c.percent,
                  onChange: (x) => (c.percent = x),
                  options: [
                    [false, 'Parti uguali'],
                    [true, 'Percentuali'],
                  ],
                }),
                c.percent
                  ? h(
                      'div',
                      { class: 'row wrap' },
                      c.winners.map((id) =>
                        h(
                          'label',
                          { key: id, class: 'row' },
                          nick.get(id),
                          numberInput({
                            class: 'seat-input',
                            'aria-label': `Percentuale ${nick.get(id)}`,
                            value: c.shares[id] ?? 0,
                            onChange: (n) => (c.shares[id] = n),
                            min: 0,
                            max: 100,
                          }),
                          '%',
                        ),
                      ),
                    )
                  : null,
                splitOk(c) ? null : h('p', { class: 'small warn' }, 'Le percentuali devono sommare a 100.'),
                !c.percent && p.amount % c.winners.length
                  ? h('p', { class: 'small muted' }, 'Il resto va al primo vincitore a sinistra del bottone.')
                  : null,
              ]
            : null,
        );
      }),
      copy:
        hand.pots.length > 1
          ? button({ disabled: !choice[0].winners.length, onclick: copyMain }, 'Stessi vincitori nei side pot')
          : null,
      confirm: button(
        {
          variant: 'primary',
          size: 'lg',
          disabled: !ready || v.status !== 'RUNNING',
          loading: actions.busy === 'settle',
          onclick: settle,
        },
        'Conferma risultato',
      ),
    };
  }

  /** Telefoni e tablet verticali: la scelta sta in un riquadro suo, sotto il tavolo. */
  const assignCard = ({ rows, copy, confirm }) =>
    card(
      'pad',
      rows,
      h('div', { class: 'row wrap between mt' }, copy ?? h('span'), confirm),
    );

  /** La situazione in una frase: i lettori di schermo la leggono a ogni cambiamento. */
  function situation(hand) {
    if (hand?.status !== 'ACTIVE') return 'Nessuna mano in corso';
    const next = hand.seats.find((s) => s.participantId === hand.toActParticipantId);
    const street = `Mano ${hand.handNumber}, ${STREET_LABELS[hand.street]}`;
    if (hand.street === 'SHOWDOWN') return `${street}: assegna i piatti`;
    return next ? `${street}. Tocca a ${next.nickname}` : `${street}. Giro di puntate concluso`;
  }

  function activeHand(v, hand, base) {
    const running = v.status === 'RUNNING';
    const canDeal = hand.canAdvance && hand.nextStreet;
    const nobodyBets = hand.seats.filter((s) => !s.folded && !s.allIn).length <= 1;
    const [title, text, left] = now(v, hand);
    const assign = hand.street === 'SHOWDOWN' ? assignPots(v, hand, base) : null;
    const inside = isPc() ? assign : null;
    return [
      card(
        'felt table',
        h('div', { class: 'row wrap between' }, streetSteps(hand.street), h('p', { class: 'muted' }, `Mano #${hand.handNumber}`)),
        h(
          'div',
          { class: 'hand-now' },
          h(
            'div',
            { class: 'pot-block' },
            pile(hand.potTotal, v.denominations, { width: 46, stacks: 3 }),
            h('div', null, h('p', { class: 'muted' }, 'Piatto'), h('p', { class: 'num amount' }, chips(hand.potTotal))),
          ),
          h(
            'div',
            { class: 'now' },
            h('div', null, h('h2', { class: 'phase' }, title), text ? h('p', { class: 'warn' }, text) : null),
            left != null
              ? h('p', { class: cx('num amount clock', left < 10_000 && 'loss') }, countdown(left))
              : null,
          ),
        ),
        pots(hand),
        inside ? h('div', { class: 'assign' }, inside.rows) : null,
        h(
          'div',
          { class: 'table-actions' },
          inside ? [inside.confirm, inside.copy] : null,
          canDeal
            ? button(
                {
                  variant: 'primary',
                  size: 'lg',
                  disabled: !running,
                  loading: actions.busy === 'adv',
                  onclick: () => act('adv', `${base}/advance`),
                },
                `Distribuisci: ${STREET_LABELS[hand.nextStreet]}`,
              )
            : null,
          canDeal && hand.nextStreet !== 'SHOWDOWN' && nobodyBets
            ? button(
                {
                  size: 'lg',
                  disabled: !running,
                  loading: actions.busy === 'sd',
                  onclick: () => act('sd', `${base}/advance`, { toShowdown: true }),
                },
                'Vai allo showdown',
              )
            : null,
          h(
            'div',
            { class: 'corrections' },
            button(
              { variant: 'ghost', disabled: !hand.canUndoAction, onclick: () => ask(base, 'undo') },
              icon('undo', 18),
              'Annulla ultima azione',
            ),
            button({ variant: 'ghost', class: 'loss', onclick: () => ask(base, 'void') }, 'Annulla mano'),
          ),
        ),
      ),
      assign && !inside ? assignCard(assign) : null,
      card('hand-card', handTable(hand)),
      hand.log.length
        ? h(
            'details',
            { class: 'card pad-x' },
            h('summary', null, 'Cronologia della mano'),
            h(
              'ol',
              { class: 'log', tabindex: 0, 'aria-label': 'Azioni, dalla più recente' },
              hand.log
                .toReversed()
                .map((l) =>
                  h(
                    'li',
                    { key: l.seq },
                    h(
                      'span',
                      null,
                      h('span', { class: 'faint' }, `${STREET_LABELS[l.street]} · `),
                      `${l.nickname}: ${actionText(l.type, l.amount)}`,
                    ),
                    h('span', { class: 'num faint' }, time(l.at)),
                  ),
                ),
            ),
          )
        : null,
    ];
  }

  // ── Torneo ──

  function tournament(v, t) {
    const clock = tournamentClock(t);
    return card(
      'pad tournament',
      h(
        'div',
        { class: 'row wrap between top' },
        h(
          'div',
          null,
          h('p', { class: 'small muted' }, clock.level),
          h(
            'p',
            { class: 'num heading' },
            `${chips(t.level.smallBlind)}/${chips(t.level.bigBlind)}`,
            t.level.ante ? h('span', { class: 'muted ante' }, ` ante ${chips(t.level.ante)}`) : null,
          ),
          t.nextLevel
            ? h(
                'p',
                { class: 'num small faint' },
                `Poi ${chips(t.nextLevel.smallBlind)}/${chips(t.nextLevel.bigBlind)}`,
              )
            : null,
        ),
        h(
          'div',
          { class: 'right' },
          h(
            'p',
            { class: 'small muted' },
            !t.paused ? 'Fine livello tra' : v.status === 'PAUSED' ? 'Timer fermo' : 'Durata del livello',
          ),
          h('p', { class: cx('num pot', clock.left < 60_000 && !t.paused && 'warn') }, countdown(clock.left)),
        ),
        h(
          'div',
          { class: 'row' },
          t.rebuyOpen ? badge('positive', 'Rebuy aperti') : null,
          t.addOnOpen ? badge('positive', 'Add-on aperto') : null,
        ),
      ),
      h(
        'details',
        null,
        h('summary', null, `Classifica · ${t.playersLeft} in gioco`),
        h(
          'ol',
          { class: 'divided' },
          t.standings.map((s, i) =>
            h(
              'li',
              { key: s.participantId, class: 'pair' },
              h('span', null, h('span', { class: 'num faint' }, `${s.position ?? i + 1}. `), s.nickname),
              h(
                'span',
                { class: 'num' },
                s.chips > 0 ? chips(s.chips) : s.position ? 'eliminato' : 'senza fiches',
                s.prize ? ` · premio ${chips(s.prize)} punti` : null,
              ),
            ),
          ),
        ),
      ),
    );
  }

  return {
    view(v) {
      const base = `/sessions/${v.id}/poker`;
      const hand = v.poker;
      // Annullando un esito si riparte da zero: i vincitori sbagliati non devono restare selezionati
      if (hand?.status !== 'ACTIVE' || hand.street !== 'SHOWDOWN') showdown = { key: null };
      if (v.tournament || hand?.turnDeadline) refreshIn(500);
      return h(
        'div',
        { class: 'stack' },
        h('p', { class: 'sr-only', 'aria-live': 'polite' }, situation(hand)),
        v.tournament ? tournament(v, v.tournament) : null,
        hand?.status === 'ACTIVE' ? activeHand(v, hand, base) : idle(v, base),
      );
    },
  };
}

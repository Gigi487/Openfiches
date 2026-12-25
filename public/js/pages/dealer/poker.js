import { POKER_ACTION_LABELS, STREET_LABELS } from '../../../shared/index.js';
import { send } from '../../api.js';
import { positionMarks, tournamentClock } from '../../components/poker-table.js';
import { cx, h, refresh, refreshIn } from '../../dom.js';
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
        'Tutte le puntate della mano vengono restituite ai giocatori con operazioni di rimborso.',
        'void',
      ],
      undo: [
        'Annullare l’ultima azione?',
        'Annulla azione',
        'L’ultima azione registrata viene annullata e le fiches eventualmente impegnate tornano disponibili.',
        'undo-action',
      ],
      unsettle: [
        'Annullare l’esito della mano?',
        'Annulla esito',
        'Le vincite assegnate vengono stornate e la mano torna allo showdown, pronta per un nuovo esito.',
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
    if (!hand) return h('p', { class: 'muted' }, 'Nessuna mano giocata finora.');
    const nick = new Map(hand.seats.map((s) => [s.participantId, s.nickname]));
    const net = (hand.result?.net ?? []).filter((n) => n.net !== 0).sort((a, b) => b.net - a.net);
    return [
      h(
        'p',
        { class: 'muted' },
        `Ultima mano #${hand.handNumber} · ${hand.status === 'VOIDED' ? 'annullata' : 'conclusa'}`,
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
    const why = !running
      ? v.status === 'PAUSED'
        ? 'Tavolo sospeso: riprendi per giocare.'
        : 'Avvia la partita per iniziare a distribuire le mani.'
      : eligible < 2
        ? v.tournament?.finished
          ? 'Torneo concluso: chiudi la lobby per il riepilogo.'
          : v.tournament && v.poker
            ? 'Assegna un rebuy a chi è senza fiches, oppure chiudi la lobby per la classifica finale.'
            : 'Servono almeno due giocatori seduti con fiches disponibili.'
        : null;
    return card(
      'felt pad-lg',
      lastHand(v.poker),
      h(
        'div',
        { class: 'row wrap mt' },
        button(
          {
            variant: 'primary',
            size: 'lg',
            disabled: !running || eligible < 2 || v.tournament?.finished,
            loading: actions.busy === 'new',
            onclick: () => act('new', `${base}/hands`),
          },
          'Nuova mano',
        ),
        v.canUndoSettlement
          ? button(
              { size: 'lg', onclick: () => ask(base, 'unsettle') },
              icon('undo', 18),
              `Annulla esito mano #${v.poker?.handNumber}`,
            )
          : null,
      ),
      why ? h('p', { class: 'muted mt' }, why) : null,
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
                  isTurn ? h('span', { class: 'dot dot-turn', role: 'img', 'aria-label': 'Di turno' }) : null,
                  h('span', { class: 'medium' }, s.nickname),
                  positionMarks(hand, s),
                  s.allIn ? badge('brass', 'All-in') : null,
                  s.folded ? badge('neutral', 'Fold') : null,
                ),
                // Sugli schermi stretti (e con lo zoom) le ultime due colonne diventano questa riga
                h('span', { class: 'narrow-only small muted' }, `totale ${chips(s.totalBet)}${last ? ` · ${last}` : ''}`),
              ),
              h('td', { class: 'num right' }, chips(s.stack)),
              h(
                'td',
                { class: cx('num right strong', s.roundBet ? 'brass' : 'faint') },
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
    const relevant = hand.pots.length > 1 || hand.refunds.length;
    if (!relevant || !(hand.street === 'SHOWDOWN' || hand.seats.some((s) => s.allIn))) return null;
    const nick = (id) => hand.seats.find((s) => s.participantId === id)?.nickname;
    return h(
      'div',
      { class: 'row wrap pots' },
      hand.pots.map((p) => badge('brass', `${p.label}: ${chips(p.amount)} · ${p.eligible.length} giocatori`)),
      hand.refunds.map((r) =>
        badge('neutral', `Da restituire a ${nick(r.participantId)}: ${chips(r.amount)}`),
      ),
    );
  }

  /** Chi deve agire e quanto tempo ha. La scelta è solo sua: allo scadere passa, oppure abbandona. */
  function turn(v, hand) {
    const seat = hand.seats.find((s) => s.participantId === hand.toActParticipantId);
    if (!seat || hand.street === 'SHOWDOWN') return null;
    const connected = v.participants.find((p) => p.id === seat.participantId)?.connected;
    const left = hand.turnDeadline ? new Date(hand.turnDeadline) - Date.now() : null;
    return card(
      'pad row between',
      h(
        'div',
        null,
        h('p', null, 'Tocca a ', h('span', { class: 'strong' }, seat.nickname)),
        h(
          'p',
          { class: cx('small', connected ? 'muted' : 'warn') },
          `${connected ? 'Sceglie dal suo telefono' : 'Non collegato'}: allo scadere check se può, altrimenti fold`,
        ),
      ),
      left !== null
        ? h('span', { class: cx('num pot', left < 10_000 ? 'loss' : 'muted') }, countdown(left))
        : null,
    );
  }

  // ── Showdown ──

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
        'Piatto assegnato',
      );

    return card(
      'pad edge-brass',
      h('h3', { class: 'title' }, 'Showdown: assegna i piatti'),
      h(
        'p',
        { class: 'muted' },
        'Ogni piatto può andare solo a chi lo ha conteso. I resti indivisibili vanno al primo vincitore a sinistra del bottone.',
      ),
      hand.pots.map((p, i) => {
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
              ]
            : null,
        );
      }),
      h(
        'div',
        { class: 'row wrap between mt' },
        hand.pots.length > 1
          ? button(
              { disabled: !choice[0].winners.length, onclick: copyMain },
              'Stessi vincitori nei side pot',
            )
          : h('span'),
        button(
          {
            variant: 'primary',
            size: 'lg',
            disabled: !ready || v.status !== 'RUNNING',
            loading: actions.busy === 'settle',
            onclick: settle,
          },
          'Conferma risultato',
        ),
      ),
    );
  }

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
    return [
      card(
        'felt',
        h(
          'div',
          { class: 'row between hand-head' },
          h(
            'div',
            null,
            h('p', { class: 'muted' }, `Mano #${hand.handNumber}`),
            h('h2', { class: 'phase' }, STREET_LABELS[hand.street]),
          ),
          h(
            'div',
            { class: 'right' },
            h('p', { class: 'muted' }, 'Piatto'),
            h('p', { class: 'num pot' }, chips(hand.potTotal)),
          ),
        ),
        pots(hand),
        handTable(hand),
      ),
      turn(v, hand),
      hand.street === 'SHOWDOWN' ? assignPots(v, hand, base) : null,
      card(
        'pad-sm row wrap',
        canDeal
          ? button(
              {
                variant: 'primary',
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
                disabled: !running,
                loading: actions.busy === 'sd',
                onclick: () => act('sd', `${base}/advance`, { toShowdown: true }),
              },
              'Vai allo showdown',
            )
          : null,
        button(
          { variant: 'ghost', disabled: !hand.canUndoAction, onclick: () => ask(base, 'undo') },
          icon('undo', 18),
          'Annulla ultima azione',
        ),
        button({ variant: 'ghost', class: 'loss push', onclick: () => ask(base, 'void') }, 'Annulla mano'),
      ),
      hand.log.length
        ? h(
            'details',
            { class: 'card pad-x' },
            h('summary', null, `Cronologia della mano (${hand.log.length})`),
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
      'pad',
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
            !t.paused
              ? 'Fine livello tra'
              : v.status === 'PAUSED'
                ? 'Timer fermo (tavolo sospeso)'
                : 'Durata del livello',
          ),
          h('p', { class: cx('num pot', clock.left < 60_000 && !t.paused && 'warn') }, countdown(clock.left)),
        ),
        h(
          'div',
          { class: 'row' },
          badge(t.rebuyOpen ? 'positive' : 'neutral', `Rebuy ${t.rebuyOpen ? 'aperti' : 'chiusi'}`),
          badge(t.addOnOpen ? 'positive' : 'neutral', `Add-on ${t.addOnOpen ? 'aperto' : 'chiuso'}`),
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

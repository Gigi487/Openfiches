// Comandi del dealer nel blackjack: una casella per giocatore con la puntata e tre esiti (incassa, push, paga).
// Raddoppi, split, assicurazioni e rese arrivano dai telefoni: qui si vedono, non si registrano.
// Carta e stai si dicono a voce e non passano dall'app.
import { BJ_PHASE_LABELS } from '../../../shared/index.js';
import { send } from '../../api.js';
import { pile } from '../../components/chip.js';
import { cx, h, isPc, watcher } from '../../dom.js';
import { chips, signed, toneOf } from '../../format.js';
import { icon } from '../../icons.js';
import { button, card, createActions } from '../../ui.js';

/** I pulsanti degli esiti, nell'ordine in cui compaiono: [esito, etichetta, stile] */
const OUTCOMES = [
  ['LOSS', 'Incassa', 'loss'],
  ['PUSH', 'Push', 'push'],
  ['WIN', 'Paga', 'win'],
];
const HAND_STATUS = { DOUBLED: 'raddoppia', SURRENDERED: 'si arrende' };
// I pulsanti cambiano restando nello stesso punto: un doppio clic su "Chiudi le puntate" incasserebbe tutto
const DOUBLE_CLICK = 600;

const choosing = (n) => (n === 1 ? 'Sta scegliendo 1 giocatore' : `Stanno scegliendo ${n} giocatori`);

export function createBlackjackControl({ confirm }) {
  const actions = createActions();
  const watch = watcher();
  let changedAt = 0; // quando sono cambiati i comandi

  /** Pulsante che manda un comando al server: `path` è anche l'id dell'azione in corso. */
  const command = (base, path, body, props, ...children) =>
    button(
      {
        size: 'lg',
        ...props,
        loading: actions.busy === path,
        onclick: () =>
          Date.now() - changedAt > DOUBLE_CLICK && actions.run(path, () => send(`${base}/${path}`, body)),
      },
      ...children,
    );

  // ── Correzioni ──

  const askVoid = (base) =>
    confirm.ask({
      title: 'Annullare la mano?',
      confirmLabel: 'Annulla la mano',
      text: 'Le puntate tornano ai giocatori.',
      destructive: true,
      requireReason: true,
      success: 'Mano annullata',
      onConfirm: (reason) => send(`${base}/void`, { reason }),
    });

  const askUndo = (base, r) =>
    confirm.ask({
      title: 'Annullare l’ultima azione?',
      confirmLabel: 'Annulla azione',
      text: `Ultima azione: ${r.lastAction}.`,
      success: 'Azione annullata',
      onConfirm: () => send(`${base}/undo-action`, { reason: `Annullata: ${r.lastAction}` }),
    });

  const askUnsettle = (base, last, r) =>
    confirm.ask({
      title: `Correggere la mano #${last.roundNumber}?`,
      confirmLabel: 'Correggi',
      text: [
        'I pagamenti tornano indietro: cambi gli esiti e confermi.',
        r?.hands.length ? 'Le puntate già fatte per la mano nuova tornano ai giocatori.' : null,
      ].filter(Boolean),
      requireReason: true,
      onConfirm: (reason) => send(`${base}/undo-settlement`, { reason }),
    });

  // ── Cosa deve fare adesso il dealer ──

  /** [titolo, precisazione o null, pulsanti] */
  function guide(v, r, base) {
    const paused = v.status !== 'RUNNING';
    const count = (list) => new Set(list.map((x) => x.participantId)).size;
    const primary = { variant: 'primary' };
    switch (r.phase) {
      case 'BETTING': {
        const seated = v.participants.filter((p) => p.status === 'ACTIVE' && p.seat && !p.sittingOut);
        const amount = r.hands.reduce((sum, x) => sum + x.bet, 0);
        return [
          BJ_PHASE_LABELS.BETTING,
          `${count(r.hands)} su ${seated.length}\u00a0· totale\u00a0${chips(amount)}`,
          command(
            base,
            'close-betting',
            {},
            { ...primary, disabled: paused || !r.hands.length },
            'Chiudi le puntate',
          ),
        ];
      }
      case 'INSURANCE_ASK':
        return [
          'Offri l’assicurazione?',
          null,
          command(base, 'offer-insurance', { offer: false }, primary, 'No'),
          command(base, 'offer-insurance', { offer: true }, {}, 'Sì'),
        ];
      case 'INSURANCE':
        return [
          BJ_PHASE_LABELS.INSURANCE,
          choosing(count(r.hands.filter((x) => !x.insuranceDecided))),
          command(base, 'close-insurance', {}, {}, 'Non aspettare gli altri'),
        ];
      case 'DEALER_CHECK':
        return [
          'Il banco ha Blackjack?',
          null,
          command(base, 'dealer-blackjack', { hasBlackjack: false }, primary, 'No'),
          command(base, 'dealer-blackjack', { hasBlackjack: true }, {}, 'Sì'),
        ];
      case 'PLAYING':
      case 'SETTLEMENT': {
        const title = r.reopened
          ? 'Correggi gli esiti'
          : r.dealer.blackjack
            ? 'Il banco ha Blackjack'
            : BJ_PHASE_LABELS.PLAYING;
        if (r.reopened && r.hands.every((x) => x.outcome))
          return [title, null, command(base, 'settle', {}, primary, 'Conferma i pagamenti')];
        return [
          title,
          null,
          command(base, 'outcome-all', { outcome: 'LOSS' }, { variant: 'danger' }, 'Incassa tutti'),
          r.dealer.blackjack
            ? null
            : command(base, 'outcome-all', { outcome: 'WIN' }, { variant: 'positive' }, 'Paga tutti'),
        ];
      }
    }
    return [];
  }

  // ── Caselle dei giocatori ──

  function outcomeButtons(v, r, x, base) {
    const allowed = v.bjOutcomes[x.id] ?? [];
    if (!allowed.length) return null;
    const list = [...OUTCOMES];
    if (allowed.includes('BLACKJACK')) list.push(['BLACKJACK', `BJ ${v.config.blackjackPayout}`, 'win']);
    if (allowed.includes('SURRENDER')) list.push(['SURRENDER', 'Resa', 'loss']);
    const mine = r.hands.filter((y) => y.participantId === x.participantId);
    const which = mine.length > 1 ? `, mano ${mine.indexOf(x) + 1} di ${mine.length}` : '';
    return h(
      'div',
      { class: 'outcomes', role: 'group', 'aria-label': `Esito di ${x.nickname}${which}` },
      list
        .filter(([outcome]) => allowed.includes(outcome))
        .map(([outcome, label, tone]) => {
          const pressed = x.outcome === outcome;
          // Ripremere l'esito segnato lo toglie. La resa la sceglie il giocatore: si può solo sostituire
          const next = pressed && x.status !== 'SURRENDERED' ? null : outcome;
          const id = `outcome:${x.id}:${outcome}`;
          return h(
            'button',
            {
              key: outcome,
              type: 'button',
              class: `choice choice-${tone}`,
              'aria-pressed': String(pressed),
              'aria-busy': actions.busy === id ? 'true' : null,
              onclick: () => actions.run(id, () => send(`${base}/outcome`, { handId: x.id, outcome: next })),
            },
            pressed ? icon('check', 18) : null,
            label,
          );
        }),
    );
  }

  /** Accanto alla puntata: quanto vince o perde, oppure che cosa ha scelto. Il resto lo dicono i pulsanti. */
  function handStatus(r, x) {
    if (r.phase === 'BETTING') return null;
    if (x.payout) return h('span', { class: `num strong ${toneOf(x.payout.profit)}` }, signed(x.payout.profit));
    const word = r.phase === 'INSURANCE' && !x.insuranceDecided ? 'sta scegliendo' : HAND_STATUS[x.status];
    return word ? h('span', { class: 'small accent' }, word) : null;
  }

  function hand(v, r, x, base) {
    return h(
      'div',
      { key: x.id, class: 'bj-hand' },
      h(
        'div',
        { class: 'row between' },
        h(
          'div',
          { class: 'bet' },
          pile(x.bet, v.denominations, { width: 34, stacks: 2 }),
          h('p', { class: 'num pot' }, chips(x.bet)),
          x.insurance ? h('span', { class: 'small muted' }, `+ ${chips(x.insurance)} assicurazione`) : null,
        ),
        handStatus(r, x),
      ),
      outcomeButtons(v, r, x, base),
    );
  }

  /** Una casella per giocatore; chi gioca più mani (o divide) le trova una sotto l'altra. */
  function boxes(v, r, base) {
    const players = v.participants.filter(
      (p) =>
        r.hands.some((x) => x.participantId === p.id) ||
        (r.phase === 'BETTING' && p.status === 'ACTIVE' && p.seat && !p.sittingOut),
    );
    if (!players.length)
      return card('pad center muted', 'Nessun giocatore al tavolo');
    return h(
      'div',
      { class: 'hands' },
      players.map((p) => {
        const mine = r.hands.filter((x) => x.participantId === p.id);
        return h(
          'section',
          { key: p.id, class: cx('card pad bj-box', !mine.length && 'waiting') },
          h(
            'div',
            { class: 'row between' },
            h('h3', { class: 'section' }, p.nickname),
            // Su PC lo dice già l'elenco accanto
            p.connected || isPc() ? null : h('span', { class: 'tiny warn' }, 'non collegato'),
          ),
          mine.length ? mine.map((x) => hand(v, r, x, base)) : h('p', { class: 'small' }, 'nessuna puntata'),
        );
      }),
    );
  }

  /** Risultati dell'ultima mano: restano visibili mentre si raccolgono le puntate della successiva. */
  function lastResults(v, r, base) {
    const last = v.lastBlackjack;
    if (!last || (r && r.phase !== 'BETTING')) return null;
    return card(
      'pad-sm row wrap between',
      h(
        'div',
        { class: 'row wrap' },
        h('span', { class: 'small muted' }, `Mano #${last.roundNumber}`),
        last.players.map((p) =>
          h(
            'span',
            { key: p.participantId, class: 'pill' },
            `${p.nickname} `,
            h('span', { class: `num strong ${toneOf(p.net)}` }, signed(p.net)),
          ),
        ),
      ),
      v.canUndoSettlement
        ? button(
            { variant: 'ghost', onclick: () => askUnsettle(base, last, r) },
            icon('undo', 18),
            'Correggi',
          )
        : null,
    );
  }

  /** Nessuna mano aperta: tavolo non ancora avviato o sospeso. A tavolo in corso si aprono da sole. */
  function idle(v, base) {
    return card(
      'felt table',
      h(
        'h2',
        { class: 'phase' },
        v.status === 'PAUSED'
          ? 'Tavolo sospeso'
          : v.status === 'RUNNING'
            ? 'Nessuna mano in corso'
            : 'Partita non avviata',
      ),
      v.status === 'RUNNING'
        ? h('div', { class: 'mt' }, command(base, 'open', {}, { variant: 'primary' }, 'Apri le puntate'))
        : null,
    );
  }

  return {
    view(v) {
      const base = `/sessions/${v.id}/bj`;
      const r = v.blackjack;
      if (!r) return h('div', { class: 'stack' }, idle(v, base), lastResults(v, r, base));
      const [title, text, ...buttons] = guide(v, r, base);
      // Finita l'ultima scelta dei giocatori i comandi restano gli stessi
      const step = r.phase === 'SETTLEMENT' ? 'PLAYING' : r.phase;
      watch([r.roundNumber, step], () => (changedAt = Date.now()));
      const corrections =
        r.hands.length || r.lastAction
          ? h(
              'div',
              { class: 'corrections' },
              button(
                { variant: 'ghost', disabled: !r.lastAction, onclick: () => askUndo(base, r) },
                icon('undo', 18),
                'Annulla ultima azione',
              ),
              r.hands.length
                ? button({ variant: 'ghost', class: 'loss', onclick: () => askVoid(base) }, 'Annulla mano')
                : null,
            )
          : null;
      return h(
        'div',
        { class: 'stack' },
        card(
          'felt table bj-table',
          // Fase e cosa fare adesso: a ogni cambiamento vengono letti dai lettori di schermo
          h(
            'div',
            { 'aria-live': 'polite', 'aria-atomic': 'true' },
            h('p', { class: 'muted' }, `Mano #${r.roundNumber}`),
            h('h2', { class: 'phase' }, title),
            text ? h('p', { class: 'muted guide' }, text) : null,
          ),
          h('div', { key: step, class: 'table-actions' }, buttons),
          isPc() ? corrections : null,
        ),
        boxes(v, r, base),
        lastResults(v, r, base),
        corrections && !isPc() ? card('pad-sm', corrections) : null,
      );
    },
  };
}

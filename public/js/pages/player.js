// Schermata del giocatore: pensata per una mano sola, saldo sempre in vista, azioni in basso a portata di pollice.
import { BJ_OUTCOME_LABELS, POKER_ACTION_LABELS, TX_LABELS } from '../../shared/index.js';
import { announce } from '../accessibility.js';
import { api, send } from '../api.js';
import { auth, managesLobby, refreshAuth } from '../auth.js';
import { chipRack } from '../components/chip.js';
import { ledgerRow } from '../components/ledger.js';
import { rulesList } from '../components/rules.js';
import { cx, h, refresh, watcher } from '../dom.js';
import { chips, dateTime, haptic, signed, toneOf } from '../format.js';
import { icon } from '../icons.js';
import { onlyOneTab } from '../one-tab.js';
import { follow } from '../realtime.js';
import { go } from '../router.js';
import {
  button,
  card,
  connectionDot,
  copyCode,
  createActions,
  createConfirm,
  empty,
  loadingLine,
  offlineBanner,
  pair,
  showError,
  spinner,
  stat,
  themeChoice,
  toast,
} from '../ui.js';
import { createBlackjackPlayer } from './player/blackjack.js';
import { createPokerPlayer } from './player/poker.js';

const centered = (...children) => h('main', { class: 'centered muted' }, children);
const message = (title, text, ...actions) =>
  centered(card('pad-lg message', h('h1', null, title), text ? h('p', { class: 'muted' }, text) : null, actions));

// Ciò che chi guarda il tavolo vede già cambiare: niente riquadro, solo la voce per chi usa un lettore di schermo
const ON_TABLE = ['YOUR_TURN', 'BET_ACCEPTED', 'BETTING_OPEN', 'BETTING_CLOSED', 'TABLE_STEP', 'TABLE_PAUSED', 'TABLE_RESUMED'];

export function PlayerApp() {
  const actions = createActions();
  const confirm = createConfirm();
  const games = { POKER: createPokerPlayer(), BLACKJACK: createBlackjackPlayer() };
  const history = createHistory();
  const results = createResults();
  const closedScreen = createClosedScreen();
  let stream = null;
  let following = null;
  let revoked = null;
  let leaving = false;
  let tab = 'table';
  let parked = false; // vero se il tavolo è stato aperto in un'altra scheda di questo browser

  function onNotice(n) {
    if (tab === 'table' && ON_TABLE.includes(n.kind)) announce(n.title);
    else toast(n.title, { message: n.message, tone: n.tone });
    if (n.kind === 'YOUR_TURN') haptic([20, 60, 20]);
    else if (n.tone === 'positive') haptic(15);
  }

  const single = onlyOneTab(() => {
    parked = true;
    connect(null);
    refresh();
  });
  const useThisTab = () => {
    parked = false;
    single.claim();
    void refreshAuth(); // nell'altra scheda si può aver cambiato tavolo
  };

  function connect(sessionId) {
    if (following === sessionId) return;
    stream?.close();
    following = sessionId;
    stream =
      sessionId &&
      follow(sessionId, 'player', {
        onNotice,
        onRevoked(reason) {
          if (leaving) return;
          revoked = reason;
          connect(null);
          void refreshAuth();
        },
      });
  }

  async function leave() {
    leaving = true;
    try {
      await send('/play/leave');
    } catch (e) {
      leaving = false;
      throw e;
    }
    auth.device = null;
    go('/');
    void refreshAuth();
  }

  const waitingRoom = (nickname, tableName) =>
    centered(
      card(
        'pad-lg message',
        h('span', { class: 'spinner spinner-lg', 'aria-hidden': 'true' }),
        h('h1', null, 'Il dealer deve approvare il tuo ingresso'),
        h('p', { class: 'muted' }, [nickname, tableName].filter(Boolean).join(' · ')),
        button(
          {
            block: true,
            class: 'mt',
            loading: actions.busy === 'cancel',
            onclick: () => actions.run('cancel', leave),
          },
          'Annulla la richiesta',
        ),
      ),
    );

  const askLeave = (locked) =>
    confirm.ask({
      title: 'Lasciare il tavolo?',
      confirmLabel: 'Lascia il tavolo',
      destructive: true,
      text: locked
        ? h(
            'p',
            { class: 'warn' },
            `Abbandoni la mano in corso, con ${chips(locked)} fiches impegnate.`,
          )
        : 'Il saldo resta registrato. Per rientrare serve il dealer.',
      onConfirm: leave,
    });

  // ── Schede ──

  function tableTab(v) {
    const { status, finishPosition } = v.me;
    const note = (tone, text) => h('p', { class: `note note-${tone}` }, text); // letti ad alta voce da onNotice
    return h(
      'div',
      { class: 'stack' },
      v.session.status === 'PAUSED' ? note('warn', 'Tavolo sospeso dal dealer') : null,
      v.session.status === 'WAITING' || v.session.status === 'DRAFT'
        ? note('plain', 'In attesa che il dealer avvii la partita')
        : null,
      status === 'ELIMINATED'
        ? note(
            'loss',
            `Eliminato dal torneo${finishPosition ? ` in ${finishPosition}ª posizione` : ''}`,
          )
        : null,
      games[v.session.gameType].view(v),
      card(
        'pad',
        h('h3', { class: 'section' }, 'Le tue fiches'),
        h('div', { class: 'mt' }, chipRack(v.me.chips, v.session.denominations)),
      ),
    );
  }

  function infoTab(v) {
    const s = v.session;
    const block = (title, ...children) => card('pad', h('h3', { class: 'section' }, title), children);
    return h(
      'div',
      { class: 'stack' },
      block(
        s.tableName,
        h(
          'dl',
          { class: 'divided' },
          pair('Dealer', s.dealerName),
          pair('Codice', copyCode(s.code)),
          pair('Il tuo posto', v.me.seat ?? '—'),
          pair('Giocatori', s.participants.filter((p) => p.status === 'ACTIVE').length),
        ),
      ),
      block('Aspetto', h('div', { class: 'mt' }, themeChoice())),
      block('Regole', rulesList(s)),
      managesLobby(s.id)
        ? button(
            { block: true, onclick: () => go(`/dealer/s/${s.id}`) },
            icon('shield', 18),
            'Torna all’area dealer',
          )
        : null,
      button({ block: true, variant: 'danger', onclick: () => askLeave(v.me.balances.locked) }, 'Lascia il tavolo'),
      h('p', { class: 'tiny faint center' }, 'Fiches virtuali, senza valore in denaro'),
    );
  }

  const TABS = [
    ['table', 'Tavolo', 'cards', tableTab],
    ['history', 'Storico', 'history', history.view],
    ['results', 'Risultati', 'trophy', results.view],
    ['info', 'Info', 'info', infoTab],
  ];

  function seated(v) {
    const s = v.session;
    const b = v.me.balances;
    const section = TABS.find(([id]) => id === tab);
    return h(
      'div',
      { class: 'player' },
      offlineBanner(stream.conn),
      h(
        'header',
        { class: 'player-bar' },
        h(
          'div',
          { class: 'player-top' },
          h(
            'div',
            null,
            h('h1', null, v.me.nickname),
            h('p', { class: 'small muted' }, s.tableName),
          ),
          connectionDot(stream.conn),
        ),
        h(
          'div',
          { class: 'balance' },
          // Quando cambia viene riletto per intero, con l'etichetta: "Saldo 1.300"
          h(
            'div',
            { 'aria-live': 'polite', 'aria-atomic': 'true' },
            h('p', { class: 'label' }, 'Saldo'),
            h('p', { class: 'num amount' }, chips(b.total)),
          ),
          // Senza fiches in gioco le disponibili sono il saldo: ripeterlo non serve
          b.locked
            ? h(
                'dl',
                null,
                h('div', null, h('dt', null, 'Disponibili'), h('dd', { class: 'num' }, chips(b.available))),
                h('div', null, h('dt', null, 'Impegnate'), h('dd', { class: 'num accent' }, chips(b.locked))),
              )
            : null,
        ),
      ),
      h(
        'main',
        { class: 'player-main', key: tab },
        h('h2', { class: 'sr-only' }, section[1]),
        section[3](v),
      ),
      h(
        'nav',
        { class: 'tab-bar', 'aria-label': 'Sezioni' },
        TABS.map(([id, label, name]) =>
          h(
            'button',
            {
              key: id,
              type: 'button',
              'aria-current': tab === id ? 'page' : null,
              onclick: () => {
                tab = id;
                scrollTo(0, 0);
                refresh();
              },
            },
            icon(name, 24),
            label,
          ),
        ),
      ),
      confirm.view(),
    );
  }

  function view() {
    if (auth.loading) return centered(spinner(), 'Caricamento…');
    if (parked)
      return message(
        'Il tavolo è aperto in un’altra scheda',
        null,
        button({ variant: 'primary', size: 'lg', block: true, class: 'mt', onclick: useThisTab }, 'Usa questa scheda'),
      );
    if (!auth.device || revoked)
      return message(
        revoked ? 'Questo dispositivo è stato scollegato' : 'Non sei seduto a nessun tavolo',
        revoked,
        button(
          { variant: 'primary', size: 'lg', block: true, class: 'mt', onclick: () => go('/') },
          'Vai alla home',
        ),
      );
    connect(auth.device.sessionId);
    const { view: v, error } = stream;
    if (!v)
      return error
        ? message(
            'Tavolo non raggiungibile',
            error.message,
            button({ class: 'mt', onclick: stream.reload }, 'Riprova'),
          )
        : centered(spinner(), 'Collegamento al tavolo…');
    if (!v.me) return waitingRoom(v.nickname, v.tableName);
    if (v.me.status === 'PENDING') return waitingRoom(v.me.nickname, v.session.tableName);
    if (v.session.status === 'CLOSED' || v.session.status === 'ARCHIVED') return closedScreen.view(v);
    return seated(v);
  }

  return {
    title: 'Tavolo',
    view,
    destroy() {
      single.close();
      stream?.close();
    },
  };
}

// Per chi gioca un "blocco" di fiches è la sua puntata: nel registro del dealer resta il nome contabile
const MOVE_LABELS = { ...TX_LABELS, LOCK: 'Puntata' };

/** Movimenti del giocatore, aggiornati a ogni nuova operazione e consultabili fino al primo. */
function createHistory() {
  const watch = watcher();
  let rows = null;
  let more = false;

  async function load(before) {
    try {
      const page = await api(`/play/history?limit=50${before ? `&before=${before}` : ''}`);
      if (before || !rows) more = page.length === 50;
      // Unione per id: le righe già caricate restano e quelle cambiate (es. stornate) si aggiornano
      rows = [...new Map([...(rows ?? []), ...page].map((e) => [e.id, e])).values()].sort(
        (a, b) => b.seq - a.seq,
      );
    } catch (e) {
      showError(e);
    }
    refresh();
  }

  return {
    view(v) {
      watch([v.session.version], () => load());
      if (!rows) return loadingLine('Caricamento…');
      if (!rows.length)
        return empty('Nessun movimento');
      return card(
        'pad-x',
        h(
          'ul',
          { class: 'divided' },
          rows.map((e) => ledgerRow(e, { labels: MOVE_LABELS })),
        ),
        more
          ? h(
              'div',
              { class: 'pad-y' },
              button({ block: true, onclick: () => load(rows.at(-1).seq) }, 'Mostra i precedenti'),
            )
          : null,
      );
    },
  };
}

const OUTCOME_LABELS = {
  ...BJ_OUTCOME_LABELS,
  WIN: 'Vinta',
  LOSS: 'Persa',
  PUSH: 'Pareggio',
  SPLIT: 'Piatto diviso',
  FOLD: POKER_ACTION_LABELS.FOLD,
  REFUND: 'Rimborsata',
};

function createResults() {
  const watch = watcher();
  let rows = null;
  const load = () =>
    api('/play/results')
      .then((r) => (rows = r), showError)
      .finally(refresh);

  return {
    view(v) {
      watch([v.session.version], load);
      if (!rows) return loadingLine('Caricamento…');
      if (!rows.length) return empty('Nessuna mano giocata');
      const net = rows.reduce((a, r) => a + r.net, 0);
      return h(
        'div',
        { class: 'stack' },
        card(
          'pad stats-3',
          stat('Mani', rows.length),
          stat('Vinte', rows.filter((r) => r.net > 0).length),
          stat('Risultato', signed(net), net ? toneOf(net) : null),
        ),
        card(
          'pad-x',
          h(
            'ul',
            { class: 'divided' },
            rows.map((r) =>
              h(
                'li',
                { key: `${r.roundNumber}-${r.createdAt}`, class: 'pair' },
                h(
                  'div',
                  null,
                  h(
                    'p',
                    { class: 'medium' },
                    `Mano #${r.roundNumber} · ${OUTCOME_LABELS[r.outcome] ?? r.outcome}`,
                  ),
                  h('p', { class: 'small faint' }, `Puntate ${chips(r.wagered)} · ${dateTime(r.createdAt)}`),
                ),
                h('span', { class: `num title ${toneOf(r.net)}` }, signed(r.net)),
              ),
            ),
          ),
        ),
      );
    },
  };
}

/** Lobby chiusa: risultato finale e classifica, poi il dispositivo si libera. */
function createClosedScreen() {
  const watch = watcher();
  const actions = createActions();
  let s = null;
  const load = () =>
    api('/play/summary')
      .then((r) => (s = r), showError)
      .finally(refresh);
  const leave = () =>
    actions.run('leave', async () => {
      await send('/auth/forget-device');
      await refreshAuth();
      go('/');
    });

  return {
    view(v) {
      watch([v.session.id], load);
      const me = s?.me;
      const result = me ? me.final + me.withdrawn - me.received : 0;
      return h(
        'main',
        { class: 'narrow closed stack' },
        h(
          'div',
          null,
          h('p', { class: 'muted' }, 'Lobby chiusa'),
          h('h1', null, v.session.tableName),
        ),
        card(
          'felt pad-lg',
          h('p', { class: 'muted' }, 'Saldo finale'),
          h('p', { class: 'num amount' }, chips(v.me.balances.total)),
          me ? h('p', { class: `num title mt ${toneOf(result)}` }, `Risultato ${signed(result)}`) : null,
        ),
        me
          ? card(
              'pad stats-3',
              stat('Ricevute', chips(me.received)),
              stat('Puntate', chips(me.wagered)),
              stat('Mani', me.hands),
            )
          : null,
        s?.ranking?.length
          ? card(
              'pad',
              h('h2', { class: 'section' }, 'Classifica finale'),
              h(
                'ol',
                { class: 'divided' },
                s.ranking.map((r) =>
                  h(
                    'li',
                    { key: r.participantId, class: cx('pair', r.participantId === v.me.id && 'strong') },
                    h(
                      'span',
                      null,
                      h('span', { class: 'num faint' }, `${r.position ?? r.rank}. `),
                      r.nickname,
                    ),
                    h(
                      'span',
                      { class: 'num nowrap' },
                      chips(r.final),
                      // Fuori dal torneo si è ordinati per risultato, non per saldo
                      r.position
                        ? null
                        : [' · ', h('span', { class: `small ${toneOf(r.result)}` }, signed(r.result))],
                      r.prize ? ` · ${chips(r.prize)} punti` : null,
                    ),
                  ),
                ),
              ),
            )
          : null,
        button({ size: 'lg', block: true, loading: actions.busy === 'leave', onclick: leave }, 'Chiudi'),
      );
    },
  };
}

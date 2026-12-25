// Dashboard del dealer: pensata per tablet orizzontale e computer. Gioco a sinistra, giocatori e registro a destra.
import { GAME_LABELS, SESSION_STATUS_LABELS, TX_LABELS } from '../../shared/index.js';
import { announce } from '../accessibility.js';
import { api, send } from '../api.js';
import { auth, managesLobby, refreshAuth } from '../auth.js';
import { ledgerRow } from '../components/ledger.js';
import { joinUrl, qrCode } from '../components/qr.js';
import { shell } from '../components/shell.js';
import { h, refresh, watcher } from '../dom.js';
import { chips, copyText } from '../format.js';
import { icon } from '../icons.js';
import { follow } from '../realtime.js';
import { go, link } from '../router.js';
import {
  badge,
  button,
  card,
  connectionDot,
  createActions,
  createConfirm,
  loadingLine,
  offlineBanner,
  option,
  select,
  sheet,
  showError,
  statusTone,
  tabs,
  tile,
  toast,
} from '../ui.js';
import { createBlackjackControl } from './dealer/blackjack.js';
import {
  askReverse,
  createChipsSheet,
  createPlayerSheet,
  createPlayersPanel,
  isClosed,
} from './dealer/players.js';
import { createPokerControl } from './dealer/poker.js';
import { createSettings } from './dealer/settings.js';

const HOME = ['/', 'Home'];

/** Area dealer di una lobby: si apre solo sul dispositivo che l'ha creata. */
export function DealerSession(id) {
  let lobby = null;

  const notDealer = () =>
    shell(
      { back: HOME, title: 'Area dealer' },
      card(
        'pad-lg gate',
        h('p', { class: 'muted' }, 'La lobby si gestisce solo dal dispositivo e dal browser che l’hanno creata.'),
        button({ variant: 'primary', class: 'mt', onclick: () => go('/') }, 'Vai alla home'),
      ),
    );

  return {
    title: 'Area dealer',
    destroy: () => lobby?.close(),
    view() {
      if (auth.loading) return shell({}, loadingLine('Caricamento…'));
      if (!managesLobby(id)) {
        lobby?.close();
        lobby = null;
        return notDealer();
      }
      lobby ??= createLobby(id);
      return lobby.view();
    },
  };
}

/** Al dealer si mostra solo l'avviso di chiusura per inattività: il resto lo vede già cambiare sullo schermo. */
function onNotice(n) {
  if (n.kind === 'IDLE') toast(n.title, { message: n.message, tone: n.tone });
}

function createLobby(id) {
  const actions = createActions();
  const confirm = createConfirm();
  const settings = createSettings();
  const chipsSheet = createChipsSheet();
  const openChips = (pid) => chipsSheet.open(stream.view, pid); // senza giocatore: a tutti
  const playerSheet = createPlayerSheet({ confirm, onChips: openChips });
  const players = createPlayersPanel({
    onOpen: (pid) => playerSheet.open(stream.view, pid),
    onChips: openChips,
  });
  const poker = createPokerControl({ confirm });
  const blackjack = createBlackjackControl({ confirm });
  const ledger = createLedgerPanel({ confirm });
  const watch = watcher();
  const watchRequests = watcher();
  let pane = 'game';
  let qr = false;

  const stream = follow(id, 'dealer', { onNotice });

  const show = (change) => {
    change();
    refresh();
  };
  const copy = async (text, done) =>
    (await copyText(text))
      ? toast(done, { tone: 'positive' })
      : toast('Copia non riuscita: selezionalo a mano', { tone: 'warning' });

  function askClose(v, roundActive) {
    confirm.ask({
      title: 'Chiudere la lobby?',
      confirmLabel: roundActive ? 'Annulla la mano e chiudi' : 'Chiudi lobby',
      destructive: true,
      success: 'Lobby chiusa',
      text: [
        roundActive
          ? h(
              'p',
              { class: 'warn' },
              'C’è una mano in corso: verrà annullata e tutte le puntate restituite ai giocatori prima della chiusura.',
            )
          : null,
        'I saldi finali vengono registrati e il riepilogo generato. I giocatori collegati vedranno il risultato finale e non potranno più fare operazioni.',
      ].filter(Boolean),
      onConfirm: async () => {
        await send(`/sessions/${v.id}/close`, { force: roundActive });
        void refreshAuth(); // così la home sa subito che è chiusa
        go(`/dealer/s/${v.id}/riepilogo`);
      },
    });
  }

  /** Pulsanti in alto: cambiano con lo stato della lobby. */
  function lifecycle(v, roundActive) {
    const move = (action, message, props, ...children) =>
      button(
        {
          ...props,
          loading: actions.busy === action,
          onclick: () => actions.run(action, () => send(`/sessions/${v.id}/${action}`), message),
        },
        ...children,
      );
    // Sui telefoni restano le sole icone, così i comandi stanno su una riga
    const wideLabel = (text) => h('span', { class: 'from-sm' }, text);
    const hasPlayers = v.participants.some((p) => p.status === 'ACTIVE');
    return [
      auth.device?.sessionId === v.id
        ? button(
            { variant: 'ghost', 'aria-label': 'Vista giocatore', onclick: () => go('/gioca') },
            icon('users', 18),
            wideLabel('Vista giocatore'),
          )
        : null,
      button(
        { variant: 'ghost', 'aria-label': 'Mostra codice QR', onclick: () => show(() => (qr = true)) },
        icon('qr', 18),
        wideLabel('QR'),
      ),
      button(
        { variant: 'ghost', 'aria-label': 'Impostazioni', onclick: () => settings.open(v) },
        icon('settings', 18),
        wideLabel('Impostazioni'),
      ),
      {
        DRAFT: () =>
          move('open', 'Tavolo aperto agli ingressi', { variant: 'primary' }, 'Apri agli ingressi'),
        WAITING: () =>
          move(
            'start',
            'Partita avviata',
            { variant: 'primary', disabled: !hasPlayers },
            icon('play', 18),
            'Avvia partita',
          ),
        RUNNING: () => move('pause', 'Tavolo sospeso', {}, icon('pause', 18), 'Sospendi'),
        PAUSED: () => move('resume', 'Gioco ripreso', { variant: 'primary' }, icon('play', 18), 'Riprendi'),
        CLOSED: () => move('archive', 'Lobby archiviata', {}, 'Archivia'),
      }[v.status]?.() ?? null,
      isClosed(v)
        ? button({ variant: 'primary', onclick: () => go(`/dealer/s/${v.id}/riepilogo`) }, 'Riepilogo')
        : button(
            { variant: 'danger', onclick: () => askClose(v, roundActive) },
            icon('stop', 18),
            'Chiudi lobby',
          ),
    ];
  }

  function game(v) {
    if (isClosed(v))
      return card(
        'pad-lg',
        h(
          'p',
          { class: 'muted' },
          `Lobby ${SESSION_STATUS_LABELS[v.status].toLowerCase()}: consultazione in sola lettura.`,
        ),
        link(
          `/dealer/s/${v.id}/riepilogo`,
          { class: 'text-link' },
          'Apri il riepilogo con classifica ed esportazioni',
        ),
      );
    return (v.gameType === 'POKER' ? poker : blackjack).view(v);
  }

  const qrSheet = (v) =>
    sheet(
      { title: `Entra in ${v.tableName}`, onClose: () => (qr = false) },
      h(
        'div',
        { class: 'stack center' },
        qrCode(joinUrl(v.code), `Codice QR per entrare nella lobby ${v.code}`),
        h('p', { class: 'num brass code-huge' }, v.code),
        h(
          'p',
          { class: 'muted' },
          'Inquadra il QR code con la fotocamera, oppure apri ',
          h('span', { class: 'medium ink' }, location.host),
          ' e inserisci il codice.',
        ),
        button(
          { class: 'self-center', onclick: () => copy(joinUrl(v.code), 'Link copiato') },
          icon('copy', 18),
          'Copia il link di ingresso',
        ),
      ),
    );

  function view() {
    const v = stream.view;
    const { error } = stream;
    // Il server non riconosce più questo dispositivo come dealer: lo si dice chiaramente
    watch([error?.status], () => (error?.status === 401 || error?.status === 403) && refreshAuth());
    if (!v)
      return error
        ? shell({ back: HOME, title: 'Lobby non disponibile' }, card('pad-lg muted', error.message))
        : shell({}, loadingLine('Caricamento della lobby…'));

    const active = v.participants.filter((p) => p.status === 'ACTIVE');
    const connected = active.filter((p) => p.connected).length;
    const roundActive = v.poker?.status === 'ACTIVE' || v.blackjack?.hands.length > 0;
    const requests = [...v.participants.filter((p) => p.status === 'PENDING'), ...v.pendingDevices].map((p) => p.nickname);
    const waiting = requests.length;
    watchRequests([requests], () => waiting && announce(`Da approvare: ${requests.join(', ')}`));

    return [
      offlineBanner(stream.conn),
      shell(
        {
          back: HOME,
          title: v.tableName,
          badges: [
            badge('brass', GAME_LABELS[v.gameType]),
            badge(statusTone(v.status), SESSION_STATUS_LABELS[v.status]),
            v.isPrivate ? badge('neutral', 'Privata') : null,
            connectionDot(stream.conn),
          ],
          actions: lifecycle(v, roundActive),
        },
        h(
          'div',
          { class: 'tiles tiles-4' },
          h(
            'button',
            { type: 'button', class: 'card tile', onclick: () => show(() => (qr = true)) },
            h('span', { class: 'small muted' }, 'Codice lobby'),
            h('span', { class: 'num brass tile-code' }, v.code),
          ),
          tile(
            'Giocatori',
            active.length,
            `${connected} collegati${waiting ? ` · ${waiting} in attesa` : ''}`,
          ),
          tile('Fiches dei giocatori', chips(v.totalInPlay), 'disponibili + impegnate'),
          tile('Fiches emesse', chips(-v.bank || 0), 'assegnate meno ritirate'),
        ),
        h(
          'div',
          { class: 'pane-tabs' },
          tabs({
            label: 'Sezioni della lobby',
            value: pane,
            onChange: (p) => (pane = p),
            list: [
              ['game', 'Gioco'],
              ['players', 'Giocatori', waiting],
              ['ledger', 'Movimenti'],
            ],
          }),
        ),
        h(
          'div',
          { class: `dashboard show-${pane}` },
          h('div', { class: 'pane pane-game' }, game(v)),
          h('div', { class: 'pane pane-players' }, players.view(v)),
          h('div', { class: 'pane pane-ledger' }, ledger.view(v)),
        ),
      ),
      chipsSheet.view(v),
      playerSheet.view(v),
      settings.view(v, roundActive),
      qr ? qrSheet(v) : null,
      confirm.view(),
    ];
  }

  return { view: () => h('div', null, view()), close: stream.close };
}

function createLedgerPanel({ confirm }) {
  const watch = watcher();
  let type = '';
  let player = '';
  let rows = null;

  async function load(id, query) {
    try {
      const r = await api(`/sessions/${id}/ledger?limit=100&${query}`);
      if (query === filters()) rows = r;
    } catch (e) {
      showError(e);
    }
    refresh();
  }
  const filters = () =>
    String(new URLSearchParams({ ...(type && { type }), ...(player && { participantId: player }) }));

  return {
    view(v) {
      const query = filters();
      watch([query, v.recentLedger[0]?.seq], () => query && load(v.id, query));
      const list = query ? rows : v.recentLedger;
      const change = (apply) => (value) => {
        apply(value);
        rows = null;
      };
      return card(
        null,
        h(
          'div',
          { class: 'card-head row between' },
          h('h2', { class: 'section' }, 'Registro movimenti'),
          h(
            'a',
            { class: 'text-btn row tight', href: `/api/export/${v.id}/ledger.csv?${query}` },
            icon('download', 16),
            'CSV',
          ),
        ),
        h(
          'div',
          { class: 'grid-2 filters' },
          select(
            { value: type, 'aria-label': 'Filtra per tipo', onChange: change((x) => (type = x)) },
            option('', 'Tutti i tipi'),
            Object.entries(TX_LABELS).map(([k, label]) => option(k, label)),
          ),
          select(
            { value: player, 'aria-label': 'Filtra per giocatore', onChange: change((x) => (player = x)) },
            option('', 'Tutti i giocatori'),
            v.participants.filter((p) => p.status !== 'REJECTED').map((p) => option(p.id, p.nickname)),
          ),
        ),
        !list
          ? h('div', { class: 'pad' }, loadingLine('Caricamento…'))
          : list.length
            ? h(
                'ul',
                { class: 'divided ledger-list', tabindex: 0, 'aria-label': 'Movimenti, dal più recente' },
                list.map((e) =>
                  ledgerRow(e, {
                    showPlayer: true,
                    onReverse: isClosed(v) ? null : (x) => askReverse(confirm, v, x),
                  }),
                ),
              )
            : h('p', { class: 'muted center pad-lg' }, 'Nessun movimento.'),
      );
    },
  };
}

// Dashboard del dealer: pensata per tablet orizzontale e computer. Gioco a sinistra, giocatori e registro a destra.
import { GAME_LABELS, SESSION_STATUS_LABELS, TX_LABELS } from '../../shared/index.js';
import { announce } from '../accessibility.js';
import { api, send } from '../api.js';
import { auth, managesLobby, refreshAuth } from '../auth.js';
import { ledgerRow } from '../components/ledger.js';
import { joinUrl, qrCode } from '../components/qr.js';
import { meta, shell } from '../components/shell.js';
import { cx, h, isPc, isWidePc, refresh, watcher } from '../dom.js';
import { icon } from '../icons.js';
import { follow } from '../realtime.js';
import { go } from '../router.js';
import {
  button,
  card,
  connectionDot,
  copy,
  copyCode,
  createActions,
  createConfirm,
  empty,
  loadingLine,
  offlineBanner,
  option,
  select,
  sheet,
  showError,
  tabs,
  toast,
} from '../ui.js';
import { createBlackjackControl } from './dealer/blackjack.js';
import { entrance } from './dealer/entrance.js';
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

  function askClose(v, roundActive) {
    confirm.ask({
      title: 'Chiudere la lobby?',
      confirmLabel: roundActive ? 'Annulla la mano e chiudi' : 'Chiudi lobby',
      destructive: true,
      text: [
        roundActive
          ? h(
              'p',
              { class: 'warn' },
              'C’è una mano in corso: viene annullata e le puntate tornano ai giocatori.',
            )
          : null,
        'I giocatori vedono il risultato finale e non possono più giocare.',
      ].filter(Boolean),
      onConfirm: async () => {
        await send(`/sessions/${v.id}/close`, { force: roundActive });
        void refreshAuth(); // così la home sa subito che è chiusa
        go(`/dealer/s/${v.id}/riepilogo`);
      },
    });
  }

  /** Pulsante che cambia lo stato della lobby. Il cambiamento si vede da sé: il messaggio è per chi ascolta. */
  const move = (v, action, message, props, ...children) =>
    button(
      {
        ...props,
        loading: actions.busy === action,
        onclick: async () =>
          (await actions.run(action, () => send(`/sessions/${v.id}/${action}`))) && announce(message),
      },
      ...children,
    );

  /** Il passo che porta alla partita: su PC sta nel riquadro del tavolo, altrimenti in alto con gli altri comandi. */
  const nextStep = (v, props) =>
    v.status === 'DRAFT'
      ? move(v, 'open', 'Tavolo aperto agli ingressi', { variant: 'primary', ...props }, 'Apri agli ingressi')
      : move(
          v,
          'start',
          'Partita avviata',
          { variant: 'primary', disabled: !v.participants.some((p) => p.status === 'ACTIVE'), ...props },
          icon('play', 18),
          'Avvia partita',
        );
  const beforeGame = (v) => v.status === 'DRAFT' || v.status === 'WAITING';
  /** Su PC, finché si aspettano i giocatori, codice e QR sono già grandi nel riquadro del tavolo. */
  const showsEntrance = (v) => isPc() && v.status === 'WAITING';

  /** Pulsanti in alto: cambiano con lo stato della lobby. */
  function lifecycle(v, roundActive) {
    // Sui telefoni restano le sole icone, così i comandi stanno su una riga
    const wideLabel = (text) => h('span', { class: 'from-sm' }, text);
    return [
      auth.device?.sessionId === v.id
        ? button(
            { variant: 'ghost', 'aria-label': 'Vista giocatore', onclick: () => go('/gioca') },
            icon('users', 18),
            wideLabel('Vista giocatore'),
          )
        : null,
      showsEntrance(v)
        ? null
        : button(
            { variant: 'ghost', 'aria-label': 'Mostra codice QR', onclick: () => show(() => (qr = true)) },
            icon('qr', 18),
            wideLabel('QR'),
          ),
      button(
        { variant: 'ghost', 'aria-label': 'Impostazioni', onclick: () => settings.open(v) },
        icon('settings', 18),
        wideLabel('Impostazioni'),
      ),
      beforeGame(v) && !isPc() ? nextStep(v) : null,
      {
        RUNNING: () => move(v, 'pause', 'Tavolo sospeso', {}, icon('pause', 18), 'Sospendi'),
        PAUSED: () => move(v, 'resume', 'Gioco ripreso', { variant: 'primary' }, icon('play', 18), 'Riprendi'),
        CLOSED: () => move(v, 'archive', 'Lobby archiviata', {}, 'Archivia'),
      }[v.status]?.() ?? null,
      isClosed(v)
        ? button({ variant: 'primary', onclick: () => go(`/dealer/s/${v.id}/riepilogo`) }, 'Riepilogo')
        : button(
            { variant: 'danger', onclick: () => askClose(v, roundActive) },
            icon('stop', 18),
            'Chiudi',
          ),
    ];
  }

  function game(v) {
    if (isClosed(v))
      return card('pad-lg center muted', `Lobby ${SESSION_STATUS_LABELS[v.status].toLowerCase()}`);
    if (isPc() && beforeGame(v))
      return entrance(v, {
        next: nextStep(v, { size: 'lg' }),
        onCopy: () => copy(joinUrl(v.code), 'Link copiato'),
      });
    return (v.gameType === 'POKER' ? poker : blackjack).view(v);
  }

  const sections = (value, list) =>
    h('div', { class: 'pane-tabs' }, tabs({ label: 'Sezioni della lobby', value, onChange: (p) => (pane = p), list }));

  /** Telefono: una sezione per volta. PC: il gioco sempre in vista e accanto giocatori e movimenti, in due colonne se c'è posto. */
  function dashboard(v, waiting) {
    const tabbed = !isWidePc(); // il titolo è già scritto sulla scheda
    const playersPane = () => h('div', { key: 'players', class: 'pane pane-players' }, players.view(v, tabbed));
    const ledgerPane = () => h('div', { key: 'ledger', class: 'pane pane-ledger' }, ledger.view(v, tabbed));
    const gamePane = h('div', { key: 'game', class: 'pane pane-game' }, game(v));
    const list = [
      ['players', `Giocatori · ${v.participants.filter((p) => p.status === 'ACTIVE').length}`, waiting],
      ['ledger', 'Movimenti'],
    ];
    if (!isPc())
      return [
        sections(pane, [['game', 'Gioco'], ...list]),
        h('div', { class: `dashboard show-${pane}` }, gamePane, playersPane(), ledgerPane()),
      ];
    if (isWidePc()) return h('div', { class: 'dashboard' }, gamePane, playersPane(), ledgerPane());
    const side = pane === 'ledger' ? 'ledger' : 'players';
    return h(
      'div',
      { class: 'dashboard' },
      gamePane,
      h('div', { class: 'side' }, sections(side, list), side === 'ledger' ? ledgerPane() : playersPane()),
    );
  }

  const qrSheet = (v) =>
    sheet(
      { title: `Entra in ${v.tableName}`, onClose: () => (qr = false) },
      h(
        'div',
        { class: 'stack center' },
        qrCode(joinUrl(v.code), `Codice QR per entrare nella lobby ${v.code}`),
        copyCode(v.code, { class: 'code-huge' }),
        h('p', { class: 'muted' }, location.host),
        button(
          { class: 'self-center', onclick: () => copy(joinUrl(v.code), 'Link copiato') },
          icon('copy', 18),
          'Copia il link',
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
          info: h(
            'div',
            { class: 'lobby-info' },
            showsEntrance(v) || isClosed(v) ? null : copyCode(v.code),
            meta(
              GAME_LABELS[v.gameType],
              SESSION_STATUS_LABELS[v.status],
              v.isPrivate && 'Privata',
              connectionDot(stream.conn),
            ),
          ),
          actions: lifecycle(v, roundActive),
        },
        dashboard(v, waiting),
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
    view(v, tabbed) {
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
          h('h2', { class: cx('section', tabbed && 'sr-only') }, 'Movimenti'),
          h(
            'a',
            { class: 'text-btn row tight push', href: `/api/export/${v.id}/ledger.csv?${query}` },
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
            : empty('Nessun movimento'),
      );
    },
  };
}

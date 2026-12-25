// Giocatori: approvazioni, elenco, operazioni manuali sulle fiches e scheda del singolo giocatore.
import { PARTICIPANT_STATUS_LABELS } from '../../../shared/index.js';
import { api, send } from '../../api.js';
import { chipPicker, chipTotal } from '../../components/chip.js';
import { ledgerRow } from '../../components/ledger.js';
import { cx, h, refresh, watcher } from '../../dom.js';
import { chips, dateTime, deviceName, signed } from '../../format.js';
import { icon } from '../../icons.js';
import {
  abbr,
  badge,
  button,
  card,
  createActions,
  empty,
  field,
  input,
  loadingLine,
  numberInput,
  option,
  segmented,
  select,
  sheet,
  stat,
  toggle,
} from '../../ui.js';

export const isClosed = (v) => v.status === 'CLOSED' || v.status === 'ARCHIVED';

/** Chiede il motivo e registra l'operazione opposta: il movimento originale non si tocca mai. */
export const askReverse = (confirm, v, entry) =>
  confirm.ask({
    title: 'Stornare l’operazione?',
    confirmLabel: 'Registra storno',
    requireReason: true,
    success: 'Storno registrato',
    text: `Viene registrata un’operazione opposta a “${entry.description}”${entry.nickname ? ` di ${entry.nickname}` : ''}. Il movimento originale resta nello storico, marcato come stornato.`,
    onConfirm: (reason) =>
      send(`/sessions/${v.id}/ledger/reverse`, { operationId: entry.operationId, reason }),
  });

// ───────────────────────────── Elenco ─────────────────────────────

/** I pulsanti della lista aprono le schede: onOpen(id) e onChips(id); onChips() senza id vale per tutti. */
export function createPlayersPanel({ onOpen, onChips }) {
  const actions = createActions();

  const act = (path, props, ...children) =>
    button(
      {
        size: 'sm',
        ...props,
        loading: actions.busy === path,
        onclick: () => actions.run(path, () => send(path)),
      },
      ...children,
    );

  function requests(v) {
    const pending = v.participants.filter((p) => p.status === 'PENDING');
    if (!pending.length && !v.pendingDevices.length) return null;
    const base = `/sessions/${v.id}`;
    return h(
      'div',
      { class: 'requests', role: 'region', 'aria-label': 'Richieste da approvare' },
      h('h3', { class: 'overline warn' }, 'Da approvare'),
      h(
        'ul',
        { class: 'stack-sm' },
        pending.map((p) =>
          h(
            'li',
            { key: p.id, class: 'row wrap between' },
            h(
              'span',
              null,
              h('span', { class: 'medium' }, p.nickname),
              h('span', { class: 'muted' }, ' vuole sedersi'),
            ),
            h(
              'span',
              { class: 'row tight' },
              act(
                `${base}/participants/${p.id}/reject`,
                { variant: 'ghost', 'aria-label': `Rifiuta ${p.nickname}` },
                icon('close', 16),
                'Rifiuta',
              ),
              act(
                `${base}/participants/${p.id}/approve`,
                { variant: 'positive', 'aria-label': `Approva ${p.nickname}` },
                icon('check', 16),
                'Approva',
              ),
            ),
          ),
        ),
        v.pendingDevices.map((d) => {
          // Il posto richiesto esiste già, con il suo saldo: il dealer deve sapere che cosa sta consegnando
          const p = v.participants.find((x) => x.id === d.participantId);
          const returning = p?.status === 'LEFT';
          return h(
            'li',
            { key: d.authSessionId, class: 'row wrap between' },
            h(
              'span',
              { class: 'request-text' },
              h('span', { class: 'medium' }, d.nickname),
              h('span', { class: 'muted' }, returning ? ' vuole rientrare' : ' da un nuovo dispositivo'),
              h('span', { class: 'num' }, ` · saldo ${chips(p?.balances.total ?? 0)}`),
              p?.connected
                ? h('span', { class: 'small warn block' }, 'È ancora collegato dall’altro telefono: potrebbe non essere la stessa persona.')
                : null,
              h('span', { class: 'small muted block' }, `Chiede da: ${deviceName(d.userAgent)}`),
            ),
            h(
              'span',
              { class: 'row tight' },
              act(
                `${base}/devices/${d.authSessionId}/reject`,
                { variant: 'ghost', 'aria-label': `Rifiuta il nuovo dispositivo di ${d.nickname}` },
                'Rifiuta',
              ),
              act(
                `${base}/devices/${d.authSessionId}/approve`,
                { variant: 'positive', 'aria-label': `${returning ? 'Fai rientrare' : 'Sposta qui'} ${d.nickname}` },
                returning ? 'Fai rientrare' : 'Sposta qui',
              ),
            ),
          );
        }),
      ),
      v.pendingDevices.length
        ? h(
            'p',
            { class: 'tiny faint mt' },
            'Il nome non basta a riconoscere una persona: controlla chi ha il telefono in mano. Chi autorizzi usa il saldo di quel giocatore, e il dispositivo precedente viene scollegato.',
          )
        : null,
    );
  }

  function row(v, p) {
    const active = p.status === 'ACTIVE';
    const state = !active
      ? PARTICIPANT_STATUS_LABELS[p.status]
      : p.sittingOut
        ? 'Salta le mani'
        : p.connected
          ? 'Collegato'
          : 'Non collegato';
    return h(
      'li',
      { key: p.id, class: cx('player-row', !active && 'dim') },
      h(
        'button',
        { type: 'button', class: 'player-open', onclick: () => onOpen(p.id) },
        h('span', { class: 'seat num', title: 'Posto' }, h('span', { class: 'sr-only' }, 'Posto '), p.seat ?? '–'),
        h(
          'span',
          { class: 'grow' },
          h(
            'span',
            { class: 'row tight' },
            h('span', { class: cx('dot', p.connected ? 'dot-online' : 'dot-off'), 'aria-hidden': 'true' }),
            h('span', { class: 'medium' }, p.nickname),
          ),
          h('span', { class: 'tiny faint' }, state, p.finishPosition ? ` · ${p.finishPosition}º` : null),
        ),
        h(
          'span',
          { class: 'right' },
          h('span', { class: 'num strong' }, chips(p.balances.total)),
          h(
            'span',
            { class: 'num tiny faint' },
            `${chips(p.balances.available)} `,
            abbr('disp.', 'disponibili'),
          ),
          p.balances.locked
            ? h('span', { class: 'num tiny brass' }, `${chips(p.balances.locked)} `, abbr('imp.', 'impegnate'))
            : null,
        ),
      ),
      active && !isClosed(v)
        ? button(
            { size: 'sm', 'aria-label': `Fiches di ${p.nickname}`, onclick: () => onChips(p.id) },
            icon('coins', 16),
            'Fiches',
          )
        : null,
    );
  }

  return {
    view(v) {
      const seated = v.participants.filter((p) => p.status !== 'REJECTED' && p.status !== 'PENDING');
      const active = seated.filter((p) => p.status === 'ACTIVE');
      const gone = seated.filter((p) => p.status !== 'ACTIVE');
      return card(
        null,
        h(
          'div',
          { class: 'card-head row between' },
          h(
            'h2',
            { class: 'section' },
            'Giocatori ',
            h('span', { class: 'num muted' }, `· ${active.length}`),
          ),
          isClosed(v) || !active.length
            ? null
            : button({ size: 'sm', onclick: () => onChips() }, icon('coins', 16), 'Fiches a tutti'),
        ),
        requests(v),
        seated.length
          ? h(
              'ul',
              { class: 'divided' },
              [...active, ...gone].map((p) => row(v, p)),
            )
          : empty(
              'Nessun giocatore al tavolo',
              `Condividi il codice ${v.code} o il QR code: ognuno entra dal proprio telefono.`,
            ),
      );
    },
  };
}

// ───────────────────────────── Operazioni sulle fiches ─────────────────────────────

const KIND_LABELS = {
  BUY_IN: 'Iniziali',
  BONUS: 'Bonus',
  TOPUP: 'Ricarica',
  REBUY: 'Rebuy',
  ADDON: 'Add-on',
};

const EVERYONE = 'tutti';

/** Tutte le operazioni manuali sulle fiches passano da qui; ognuna crea movimenti nel registro. */
export function createChipsSheet() {
  const actions = createActions();
  let id = null; // un giocatore, oppure EVERYONE
  let f = null; // stato del modulo

  const close = () => {
    id = null;
    refresh();
  };

  function open(v, participantId = EVERYONE) {
    const tournament = !!v.tournament;
    id = participantId;
    f = {
      mode: 'credit',
      kind: !tournament ? 'BUY_IN' : id === EVERYONE ? 'BONUS' : 'REBUY',
      byChips: false,
      amount: tournament ? v.config.rebuy.amount : v.config.startingStack,
      counts: {},
      sign: '+',
      to: '',
      reason: '',
    };
    refresh();
  }

  const amountField = ({ max, presets = [], presetLabel = chips } = {}) => [
    field(
      { label: 'Importo', for: 'amount' },
      numberInput({
        id: 'amount',
        class: 'big-input',
        value: f.amount,
        onChange: (n) => (f.amount = n),
        min: 0,
        max,
      }),
    ),
    presets.length
      ? h(
          'div',
          { class: 'row wrap' },
          presets.map((n) =>
            button(
              {
                key: n,
                size: 'sm',
                onclick: () => {
                  f.amount = n;
                  refresh();
                },
              },
              presetLabel(n),
            ),
          ),
        )
      : null,
  ];

  function creditForm(v) {
    const { rebuy, addOn } = v.config;
    const fixed = { REBUY: rebuy?.amount, ADDON: addOn?.amount };
    // In torneo rebuy e add-on dipendono dal singolo giocatore: a tutti si dà solo un bonus
    const kinds = !v.tournament
      ? ['BUY_IN', 'TOPUP', 'BONUS']
      : id === EVERYONE
        ? ['BONUS']
        : ['REBUY', 'ADDON', 'BONUS'];
    const closedKind = (k) =>
      (k === 'REBUY' && !v.tournament.rebuyOpen) || (k === 'ADDON' && !v.tournament.addOnOpen);
    return [
      field(
        { label: 'Tipo di assegnazione' },
        segmented({
          label: 'Tipo di assegnazione',
          small: true,
          value: f.kind,
          onChange: (k) => {
            f.kind = k;
            if (v.tournament && fixed[k]) f.amount = fixed[k];
          },
          options: kinds.map((k) => [k, KIND_LABELS[k], closedKind(k)]),
        }),
      ),
      v.tournament && fixed[f.kind]
        ? h(
            'p',
            { class: 'muted' },
            `Importo fissato dal regolamento del torneo: ${chips(fixed[f.kind])} fiches.`,
          )
        : [
            toggle({
              id: 'by-chips',
              label: 'Componi per fiches',
              description: 'Indica quante fiches di ogni taglio consegni',
              checked: f.byChips,
              onChange: (on) => (f.byChips = on),
            }),
            f.byChips
              ? [
                  chipPicker(v.denominations, f.counts, (c) => (f.counts = c)),
                  h('p', { class: 'num title right' }, `Totale ${chips(chipTotal(f.counts))}`),
                ]
              : amountField({
                  presets: [...new Set([v.config.startingStack, 100, 500, 1000])].filter((n) => n > 0),
                }),
          ],
    ];
  }

  async function submit(v, p) {
    const base = `/sessions/${v.id}/ledger`;
    const { mode, amount, to } = f;
    const reason = f.reason.trim();
    const byChips = f.byChips && !(v.tournament && f.kind !== 'BONUS');
    const picked = Object.entries(f.counts)
      .filter(([, n]) => n > 0)
      .map(([value, count]) => ({ value: Number(value), count }));
    const requests = {
      credit: [
        p ? 'credit' : 'credit-all',
        {
          ...(p ? { participantId: p.id } : {}),
          kind: f.kind,
          ...(byChips ? { chips: picked } : { amount }),
          reason: reason || undefined,
        },
      ],
      debit: ['debit', { participantId: p?.id, amount, reason }],
      adjust: ['adjust', { participantId: p?.id, delta: f.sign === '+' ? amount : -amount, reason }],
      transfer: ['transfer', { fromId: p?.id, toId: to, amount, reason }],
    };
    const [path, body] = requests[mode];
    if (await actions.run('chips', () => send(`${base}/${path}`, body), 'Operazione registrata')) close();
  }

  const noteField = (required) =>
    field(
      {
        label: required ? 'Motivo (obbligatorio)' : 'Nota (facoltativa)',
        for: 'chips-reason',
        hint: required ? 'Almeno 3 caratteri: poi si può confermare.' : null,
      },
      input({
        id: 'chips-reason',
        value: f.reason,
        onInput: (s) => (f.reason = s),
        maxlength: 300,
        placeholder: required ? 'Es. conteggio errato a fine mano' : '',
      }),
    );

  /** Le stesse fiches a tutti i giocatori al tavolo, in un colpo solo. */
  function everyoneView(v) {
    const players = v.participants.filter((p) => p.status === 'ACTIVE');
    const value = f.byChips ? chipTotal(f.counts) : f.amount;
    return sheet(
      {
        title: 'Fiches a tutti',
        wide: true,
        onClose: close,
        footer: [
          button({ block: true, onclick: close }, 'Annulla'),
          button(
            {
              block: true,
              variant: 'primary',
              disabled: value <= 0 || !players.length,
              loading: actions.busy === 'chips',
              onclick: () => submit(v),
            },
            `Assegna ${chips(value)} a testa`,
          ),
        ],
      },
      h(
        'div',
        { class: 'stack' },
        h(
          'p',
          { class: 'muted' },
          `${players.map((p) => p.nickname).join(', ')}: ${chips(value * players.length)} fiches in tutto.`,
        ),
        creditForm(v),
        noteField(false),
      ),
    );
  }

  function view(v) {
    if (id === EVERYONE) return everyoneView(v);
    const p = v.participants.find((x) => x.id === id);
    if (!p) return null;
    const { mode } = f;
    const { available } = p.balances;
    const others = v.participants.filter((x) => x.id !== p.id && x.status === 'ACTIVE');
    const byChips = mode === 'credit' && f.byChips && !(v.tournament && f.kind !== 'BONUS');
    const value = byChips ? chipTotal(f.counts) : f.amount;
    const needReason = mode !== 'credit';
    const taking = mode === 'debit' || mode === 'transfer' || (mode === 'adjust' && f.sign === '-');
    const invalid =
      value <= 0 ||
      (needReason && f.reason.trim().length < 3) ||
      (taking && value > available) ||
      (mode === 'transfer' && !f.to);
    const label = {
      credit: `Assegna ${chips(value)}`,
      debit: `Ritira ${chips(value)}`,
      adjust: `Rettifica ${f.sign === '+' ? '+' : '−'}${chips(value)}`,
      transfer: `Trasferisci ${chips(value)}`,
    }[mode];

    return sheet(
      {
        title: `Fiches di ${p.nickname}`,
        wide: true,
        onClose: close,
        footer: [
          button({ block: true, onclick: close }, 'Annulla'),
          button(
            {
              block: true,
              variant: taking && mode !== 'transfer' ? 'danger' : 'primary',
              disabled: invalid,
              loading: actions.busy === 'chips',
              onclick: () => submit(v, p),
            },
            label,
          ),
        ],
      },
      h(
        'div',
        { class: 'stack' },
        h(
          'div',
          { class: 'stats-3 well center' },
          stat('Totale', chips(p.balances.total)),
          stat('Disponibili', chips(available)),
          stat('Impegnate', chips(p.balances.locked)),
        ),
        segmented({
          label: 'Operazione',
          value: mode,
          onChange: (m) => {
            f.mode = m;
            if (m !== 'credit') f.amount = 0;
          },
          options: [
            ['credit', 'Assegna'],
            ['debit', 'Ritira'],
            ['adjust', 'Rettifica'],
            ['transfer', 'Trasferisci', !others.length],
          ],
        }),
        h(
          'div',
          { class: 'stack', key: mode },
          mode === 'credit' ? creditForm(v) : null,
          mode === 'debit'
            ? amountField({ max: available, presets: [available], presetLabel: () => 'Tutte le disponibili' })
            : null,
          mode === 'adjust'
            ? [
                segmented({
                  label: 'Segno della rettifica',
                  value: f.sign,
                  onChange: (s) => (f.sign = s),
                  options: [
                    ['+', 'Aggiungi'],
                    ['-', 'Togli'],
                  ],
                }),
                amountField({ max: f.sign === '-' ? available : undefined }),
                h(
                  'p',
                  { class: 'small faint' },
                  'La rettifica corregge un errore di conteggio. Per annullare un’operazione precisa usa “Storna” nello storico.',
                ),
              ]
            : null,
          mode === 'transfer'
            ? [
                field(
                  { label: 'Destinatario', for: 'chips-to' },
                  select(
                    { id: 'chips-to', value: f.to, onChange: (to) => (f.to = to) },
                    option('', 'Scegli un giocatore'),
                    others.map((o) => option(o.id, o.nickname)),
                  ),
                ),
                amountField({ max: available }),
              ]
            : null,
        ),
        noteField(needReason),
        taking && value > available
          ? h(
              'p',
              { class: 'loss', role: 'alert' },
              `Il giocatore ha solo ${chips(available)} fiches disponibili.`,
            )
          : null,
      ),
    );
  }
  return { open, view };
}

// ───────────────────────────── Scheda del giocatore ─────────────────────────────

/** Saldo, statistiche, movimenti, dispositivi e azioni del dealer. */
export function createPlayerSheet({ confirm, onChips }) {
  const actions = createActions();
  const watch = watcher();
  let id = null;
  let detail = null;
  let seat = 0;

  const close = () => {
    id = null;
    refresh();
  };

  async function load(sessionId) {
    const wanted = id;
    if (!wanted) return;
    try {
      const d = await api(`/sessions/${sessionId}/participants/${wanted}`);
      if (wanted === id) detail = d;
    } catch {
      /* resta la scheda con i saldi; si riprova al prossimo movimento */
    }
    refresh();
  }

  const askRemove = (v, p) =>
    confirm.ask({
      title: `Rimuovere ${p.nickname}?`,
      confirmLabel: 'Rimuovi',
      destructive: true,
      requireReason: true,
      success: 'Giocatore rimosso',
      text: 'Il dispositivo viene scollegato. Le fiches restano registrate a suo nome e compaiono nel riepilogo; una mano in corso viene abbandonata.',
      onConfirm: async (reason) => {
        await send(`/sessions/${v.id}/participants/${p.id}/remove`, { reason });
        close();
      },
    });

  function pendingActions(v, p) {
    const hands = v.blackjack?.hands.filter((x) => x.participantId === p.id) ?? [];
    const isTurn = v.poker?.toActParticipantId === p.id;
    if (!isTurn && !hands.length) return null;
    return h(
      'div',
      { class: 'note note-brass' },
      isTurn
        ? h('p', null, 'È il suo turno di gioco.')
        : h('p', { class: 'num' }, `In gioco: ${hands.map((x) => chips(x.bet)).join(' + ')}`),
    );
  }

  function controls(v, p) {
    const base = `/sessions/${v.id}/participants/${p.id}`;
    return h(
      'div',
      { class: 'row wrap' },
      button({ variant: 'primary', onclick: () => (close(), onChips(p.id)) }, 'Gestisci fiches'),
      button(
        {
          loading: actions.busy === 'sit',
          onclick: () => actions.run('sit', () => send(`${base}/sit-out`, { value: !p.sittingOut })),
        },
        p.sittingOut ? 'Rientra nelle mani' : 'Salta le prossime mani',
      ),
      h(
        'span',
        { class: 'row' },
        numberInput({
          'aria-label': 'Posto',
          class: 'seat-input',
          value: seat,
          onChange: (n) => (seat = n),
          min: 1,
          max: 10,
        }),
        button(
          {
            loading: actions.busy === 'seat',
            disabled: !seat || seat === p.seat,
            onclick: () => actions.run('seat', () => send(`${base}/seat`, { seat }), 'Posto aggiornato'),
          },
          'Cambia posto',
        ),
      ),
      button({ variant: 'danger', onclick: () => askRemove(v, p) }, 'Rimuovi dal tavolo'),
    );
  }

  const totals = (t) =>
    h(
      'div',
      { class: 'stats-5' },
      stat('Ricevute', chips(t.received)),
      stat('Ritirate', chips(t.withdrawn)),
      stat('Puntate', chips(t.wagered)),
      stat('Vinte', chips(t.won)),
      stat('Perse', chips(t.lost)),
      stat('Rettifiche', signed(t.adjustments)),
      stat('Trasferimenti', signed(t.transfers)),
      stat('Mani', t.hands),
      stat('Mani vinte', t.handsWon),
      stat('Risultato', signed(t.net), t.net > 0 ? 'win' : t.net < 0 ? 'loss' : null),
    );

  return {
    open(v, participantId) {
      id = participantId;
      detail = null;
      seat = v.participants.find((p) => p.id === id)?.seat ?? 0;
      refresh();
    },
    view(v) {
      const p = v.participants.find((x) => x.id === id);
      watch([id, v.recentLedger[0]?.seq, p?.balances.total], () => load(v.id));
      if (!p) return null;
      return sheet(
        { title: p.nickname, wide: true, onClose: close },
        h(
          'div',
          { class: 'stack' },
          h(
            'div',
            { class: 'row wrap' },
            badge(p.status === 'ACTIVE' ? 'positive' : 'neutral', PARTICIPANT_STATUS_LABELS[p.status]),
            badge(p.connected ? 'positive' : 'neutral', p.connected ? 'Collegato' : 'Non collegato'),
            p.seat ? badge('neutral', `Posto ${p.seat}`) : null,
          ),
          h(
            'div',
            { class: 'stats-3' },
            stat('Totale', chips(p.balances.total)),
            stat('Disponibili', chips(p.balances.available)),
            stat('Impegnate', chips(p.balances.locked), p.balances.locked ? 'brass' : null),
          ),
          pendingActions(v, p),
          detail ? totals(detail.totals) : loadingLine('Caricamento…'),
          p.status === 'ACTIVE' && !isClosed(v) ? controls(v, p) : null,
          detail?.devices.length
            ? h(
                'div',
                null,
                h('h3', { class: 'section' }, 'Dispositivi'),
                h(
                  'ul',
                  { class: 'small muted' },
                  detail.devices.map((x) =>
                    h(
                      'li',
                      { key: x.id },
                      `${x.status === 'ACTIVE' ? 'Attivo' : 'In attesa'} · ${deviceName(x.userAgent)} · ultimo accesso ${dateTime(x.lastSeenAt)}`,
                    ),
                  ),
                ),
              )
            : null,
          detail
            ? h(
                'div',
                null,
                h('h3', { class: 'section' }, 'Movimenti'),
                detail.history.length
                  ? h(
                      'ul',
                      { class: 'divided' },
                      detail.history.map((e) =>
                        ledgerRow(e, { onReverse: isClosed(v) ? null : (x) => askReverse(confirm, v, x) }),
                      ),
                    )
                  : h('p', { class: 'muted' }, 'Nessun movimento.'),
              )
            : null,
        ),
      );
    },
  };
}

// Componenti di base. Dimensioni minime dei controlli: 44px (36px solo nelle tabelle dense del dealer).
import { announce } from './accessibility.js';
import { ApiError } from './api.js';
import { cx, h, patch, refresh } from './dom.js';
import { copyText, haptic } from './format.js';
import { icon } from './icons.js';

let nextId = 1;
/** Identificatore per collegare etichette e campi: va creato una volta per schermata. */
export const uid = (name) => `${name}-${nextId++}`;

// ───────────────────────────── Notifiche ─────────────────────────────

const toastBox = () => document.getElementById('toasts');

/** Riquadro che compare in alto per qualche secondo; il testo viene anche letto dai lettori di schermo.
 *  tone: 'neutral' | 'positive' | 'negative' | 'warning' */
export function toast(title, { message, tone = 'neutral' } = {}) {
  const box = toastBox();
  const problem = tone === 'negative' || tone === 'warning';
  announce(message ? `${title.replace(/[.!?]$/, '')}. ${message}` : title, problem);
  const el = document.createElement('div');
  el.className = `toast toast-${tone}`;
  // Il simbolo dice com'è andata anche a chi non distingue i colori
  patch(el, [
    icon({ positive: 'check', negative: 'alert', warning: 'alert' }[tone] ?? 'info', 22),
    h('div', null, h('p', { class: 'strong' }, title), message ? h('p', null, message) : null),
  ]);
  const close = () => {
    if (el.classList.contains('leaving')) return;
    el.classList.add('leaving');
    setTimeout(() => {
      el.remove();
      if (!box.childElementCount && box.matches(':popover-open')) box.hidePopover();
    }, 180);
  };
  el.onclick = close;
  box.append(el);
  // Al massimo due: di più coprirebbero il saldo sui telefoni (tutto resta comunque nello storico)
  while (box.childElementCount > 2) box.firstElementChild.remove();
  // Riaprendolo sale sopra le eventuali finestre modali
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  // Se la scheda è nascosta il conto parte al ritorno: la notifica non va persa
  const count = () => setTimeout(close, problem ? 9000 : message ? 6000 : 4500);
  if (document.hidden) document.addEventListener('visibilitychange', count, { once: true });
  else count();
}

// Con la tastiera le notifiche si chiudono con Esc (se è aperta una finestra, Esc chiude quella)
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  for (const el of [...toastBox().children]) el.click();
});

export function showError(e) {
  if (!(e instanceof ApiError)) console.error(e);
  toast(e?.message || 'Errore imprevisto', { tone: 'negative' });
}

const copyFailed = () => toast('Copia non riuscita: selezionalo a mano', { tone: 'warning' });

/** Copia un testo negli appunti e lo conferma con una notifica. */
export const copy = async (text, done) =>
  (await copyText(text)) ? toast(done, { tone: 'positive' }) : copyFailed();

let justCopied = null; // il codice appena copiato: per due secondi mostra la spunta
let backToCopy;

/** Il codice di una lobby: premendolo si copia. La conferma è sul posto: un riquadro coprirebbe i comandi accanto. */
export const copyCode = (code, props) =>
  h(
    'button',
    {
      type: 'button',
      title: 'Copia il codice',
      'aria-label': `Copia il codice ${code}`,
      ...props,
      class: cx('num code-btn', props?.class),
      onclick: async () => {
        if (!(await copyText(code))) return copyFailed();
        announce('Codice copiato');
        justCopied = code;
        refresh();
        clearTimeout(backToCopy);
        backToCopy = setTimeout(() => {
          justCopied = null;
          refresh();
        }, 2000);
      },
    },
    code,
    justCopied === code ? icon('check', 18, 'win') : icon('copy', 18),
  );

/**
 * Esegue un'azione verso il server, una sola per volta: il pulsante si blocca finché la risposta non arriva
 * (protezione dal doppio tocco) e gli errori diventano un messaggio leggibile. `busy` è l'id dell'azione in corso.
 */
export function createActions() {
  const actions = {
    busy: null,
    /** Restituisce true se l'azione è riuscita. */
    async run(id, fn, success) {
      if (actions.busy) return false;
      actions.busy = id;
      refresh();
      try {
        await fn();
        if (success) {
          toast(success, { tone: 'positive' });
          haptic(10);
        }
        return true;
      } catch (e) {
        showError(e);
        haptic([30, 40, 30]);
        return false;
      } finally {
        actions.busy = null;
        refresh();
      }
    },
  };
  return actions;
}

// ───────────────────────────── Pulsanti e superfici ─────────────────────────────

export const spinner = () => h('span', { class: 'spinner', 'aria-hidden': 'true' });
export const loadingLine = (text) => h('div', { class: 'row muted', role: 'status' }, spinner(), text);

/** variant: primary | secondary | ghost | danger | positive · size: sm | md | lg */
export function button(props, ...children) {
  const { variant = 'secondary', size = 'md', block, loading, disabled, class: extra, onclick, ...rest } = props;
  return h(
    'button',
    {
      type: 'button',
      ...rest,
      class: cx('btn', `btn-${variant}`, `btn-${size}`, block && 'block', extra),
      // In attesa della risposta resta al suo posto e tiene il fuoco, ma non risponde ad altri tocchi
      onclick: loading ? null : onclick,
      disabled: !!disabled && !loading,
      'aria-disabled': loading ? 'true' : null,
      'aria-busy': loading ? 'true' : null,
    },
    loading ? spinner() : null,
    children,
  );
}

export const card = (className, ...children) => h('section', { class: cx('card', className) }, children);

/** tone: neutral | positive | negative | warning | info | accent */
export const badge = (tone, ...children) => h('span', { class: `badge badge-${tone}` }, children);

export const statusTone = (s) =>
  ({ RUNNING: 'positive', PAUSED: 'warning', WAITING: 'info' })[s] ?? 'neutral';

/** Un dato della lobby in una riga di dati: nome, valore e una precisazione. Va dentro <dl class="facts">. */
export const fact = (label, value, hint) =>
  h(
    'div',
    null,
    h('dt', null, label),
    h('dd', { class: 'num' }, value),
    hint ? h('dd', { class: 'fact-hint' }, hint) : null,
  );

/** Aspetto dell'interfaccia: vedi js/theme.js */
export const themeChoice = () =>
  segmented({
    label: 'Aspetto',
    small: true,
    value: window.theme.choice,
    onChange: (v) => window.theme.set(v),
    options: [
      ['auto', 'Automatico'],
      ['sera', 'Scuro'],
      ['luce', 'Chiaro'],
    ],
  });

/** Etichetta piccola sopra un valore. */
export const stat = (label, value, tone) =>
  h(
    'div',
    { class: 'stat' },
    h('p', { class: 'small muted' }, label),
    h('p', { class: cx('num strong', tone) }, value),
  );

export const empty = (title) => h('p', { class: 'empty muted' }, title);

/** Riga nome–valore di un elenco <dl> */
export const pair = (k, v) => h('div', { class: 'pair' }, h('dt', null, k), h('dd', { class: 'num' }, v));

// ───────────────────────────── Moduli ─────────────────────────────

/** Collega al campo `id` il suggerimento o l'errore scritto sotto: viene letto quando il fuoco arriva sul campo. */
function describe(nodes, id, invalid) {
  for (const n of nodes.flat(Infinity)) {
    if (n?.props?.id === id)
      Object.assign(n.props, { 'aria-describedby': `${id}-nota`, 'aria-invalid': invalid ? 'true' : null });
    else if (n?.children) describe(n.children, id, invalid);
  }
}

/** Etichetta, campo e nota sotto. Senza `for` (gruppi di pulsanti, già con un nome proprio) l'etichetta è solo testo. */
export function field({ label, hint, error, for: id }, ...children) {
  const note = error || hint;
  if (id && note) describe(children, id, !!error);
  return h(
    'div',
    { class: 'field' },
    id ? h('label', { for: id }, label) : h('span', { class: 'label', 'aria-hidden': 'true' }, label),
    children,
    note
      ? h(
          'p',
          { class: error ? 'small loss' : 'small faint', id: id ? `${id}-nota` : null, role: error ? 'alert' : null },
          note,
        )
      : null,
  );
}

/** Dopo un invio non valido porta il fuoco sul primo campo da correggere. */
export function focusInvalid() {
  refresh();
  queueMicrotask(() => document.querySelector('[aria-invalid="true"]')?.focus());
}

export function input({ onInput, class: extra, ...rest }) {
  return h('input', {
    ...rest,
    class: cx('input', extra),
    oninput: (e) => {
      onInput(e.target.value);
      refresh();
    },
  });
}

export const select = ({ onChange, class: extra, ...rest }, ...options) =>
  h(
    'select',
    {
      ...rest,
      class: cx('input select', extra),
      onchange: (e) => {
        onChange(e.target.value);
        refresh();
      },
    },
    options,
  );
export const option = (value, label) => h('option', { value, key: value }, label);

/** Campo per numeri interi: lo stato è sempre un numero; minimo e massimo si applicano uscendo dal campo. */
export function numberInput({ value, onChange, min, max, class: extra, ...rest }) {
  const set = (n) => {
    onChange(n);
    refresh();
  };
  return h('input', {
    ...rest,
    class: cx('input num', extra),
    inputmode: 'numeric',
    pattern: '[0-9]*',
    autocomplete: 'off',
    draft: String(value),
    oninput: (e) => {
      const digits = e.target.value.replace(/\D/g, '').slice(0, 9);
      if (digits !== e.target.value) e.target.value = digits;
      if (digits) set(Number(digits));
    },
    onblur: (e) => {
      let n = Number(e.target.value || 0);
      if (min !== undefined) n = Math.max(min, n);
      if (max !== undefined) n = Math.min(max, n);
      e.target.value = String(n);
      if (n !== value) set(n);
    },
  });
}

export function toggle({ id, label, checked, onChange, disabled }) {
  return h(
    'div',
    { class: 'toggle' },
    h('label', { for: id }, label),
    h(
      'button',
      {
        id,
        type: 'button',
        role: 'switch',
        class: 'switch',
        'aria-checked': String(checked),
        disabled,
        onclick: () => {
          onChange(!checked);
          refresh();
        },
      },
      h('span'),
    ),
  );
}

/** Scelta tra poche voci. Frecce per spostarsi, come i pulsanti di opzione nativi. options: [valore, etichetta, disattivata?] */
export function segmented({ label, value, onChange, options, small }) {
  const pick = (v) => {
    onChange(v);
    refresh();
  };
  const onkeydown = (e) => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const list = [...e.currentTarget.children].filter((b) => !b.disabled);
    const next = list[(list.indexOf(document.activeElement) + dir + list.length) % list.length];
    next?.focus();
    next?.click();
  };
  // Con Tab si entra sulla voce scelta, oppure sulla prima disponibile
  const entry = (options.find((o) => o[0] === value && !o[2]) ?? options.find((o) => !o[2]))?.[0];
  return h(
    'div',
    { role: 'radiogroup', 'aria-label': label, class: cx('segmented', small && 'segmented-sm', options.length === 4 && 'segmented-4'), onkeydown },
    options.map(([v, text, disabled]) =>
      h(
        'button',
        {
          key: v,
          type: 'button',
          role: 'radio',
          'aria-checked': String(v === value),
          tabindex: v === entry ? 0 : -1,
          disabled,
          onclick: () => pick(v),
        },
        text,
      ),
    ),
  );
}

// ───────────────────────────── Finestre modali ─────────────────────────────

/**
 * Finestra modale nativa (<dialog>): gestione del fuoco, tasto Esc e chiusura sempre disponibile.
 * Su smartphone si presenta come foglio dal basso. Esiste nella pagina solo finché è aperta.
 * describedby: id del testo da leggere all'apertura (per le conferme).
 */
export function sheet({ title, onClose, footer, wide, describedby }, ...children) {
  const close = () => {
    onClose();
    refresh();
  };
  let pressed = null;
  return h(
    'dialog',
    {
      class: cx('sheet', wide && 'sheet-wide'),
      leave: 180, // durata dell'uscita, come in components.css
      role: describedby ? 'alertdialog' : null,
      'aria-label': title,
      'aria-describedby': describedby,
      onmount: (el) => el.showModal(),
      // Chiudendola prima di toglierla dalla pagina, il fuoco torna al pulsante che l'ha aperta
      onremove: (el) => el.close(),
      oncancel: (e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        close();
      },
      onclose: (e) => e.target === e.currentTarget && e.target.isConnected && !e.target.$leaving && close(),
      // Fuori dalla finestra: solo se la pressione è iniziata lì (non trascinando una selezione di testo)
      onpointerdown: (e) => (pressed = e.target),
      onclick: (e) => e.target === e.currentTarget && pressed === e.target && close(),
    },
    h(
      'div',
      { class: 'sheet-body' },
      h(
        'header',
        null,
        h('h2', null, title),
        h(
          'button',
          { type: 'button', class: 'icon-btn', 'aria-label': 'Chiudi', onclick: close },
          icon('close'),
        ),
      ),
      h('div', { class: 'sheet-content' }, children),
      footer ? h('footer', null, footer) : null,
    ),
    // Con la finestra aperta gli annunci passano da qui: vedi announce()
    h('div', { class: 'sr-only live', 'aria-live': 'polite' }),
    h('div', { class: 'sr-only live', 'aria-live': 'assertive' }),
  );
}

/** Conferma per azioni irreversibili o di forte impatto: il pulsante distruttivo non è mai quello predefinito. */
export function createConfirm() {
  const id = uid('motivo');
  const actions = createActions();
  let current = null;
  let reason = '';
  return {
    /** { title, confirmLabel, text, destructive, requireReason, success, onConfirm(motivo) } */
    ask(options) {
      current = options;
      reason = '';
      refresh();
    },
    view() {
      if (!current) return null;
      const c = current;
      const close = () => {
        current = null;
        refresh();
      };
      const confirm = async () => {
        if (await actions.run('ok', () => c.onConfirm(reason.trim()), c.success)) close();
      };
      const valid = !c.requireReason || reason.trim().length >= 3;
      return sheet(
        {
          title: c.title,
          onClose: close,
          describedby: `${id}-testo`,
          footer: [
            button({ block: true, onclick: close }, 'Annulla'),
            button(
              {
                block: true,
                variant: c.destructive ? 'danger' : 'primary',
                loading: actions.busy === 'ok',
                disabled: !valid,
                onclick: confirm,
              },
              c.confirmLabel,
            ),
          ],
        },
        h(
          'form',
          {
            class: 'stack muted',
            onsubmit: (e) => {
              e.preventDefault();
              if (valid && !c.destructive) void confirm();
            },
          },
          h(
            'div',
            { id: `${id}-testo`, class: 'stack-sm' },
            [c.text].flat().map((t) => (typeof t === 'string' ? h('p', null, t) : t)),
          ),
          c.requireReason
            ? field(
                {
                  label: 'Motivo (almeno 3 caratteri)',
                  for: id,
                },
                input({
                  id,
                  value: reason,
                  onInput: (v) => (reason = v),
                  maxlength: 300,
                  autofocus: true,
                }),
              )
            : null,
        ),
      );
    },
  };
}

// ───────────────────────────── Stato connessione e schede ─────────────────────────────

const CONN = { online: 'In linea', connecting: 'Connessione…', offline: 'Non connesso' };

// Finché tutto va bene basta il punto verde. I cambi di connessione vengono letti ad alta voce da realtime.js
export const connectionDot = (state) =>
  h(
    'span',
    { class: 'conn small muted' },
    h('span', { class: `dot dot-${state}`, 'aria-hidden': 'true' }),
    h('span', { class: state === 'online' ? 'sr-only' : null }, CONN[state]),
  );

export const offlineBanner = (state) =>
  state === 'offline'
    ? h(
        'div',
        { class: 'offline-banner' },
        'Connessione persa: il saldo potrebbe non essere aggiornato.',
      )
    : null;

/** Testo abbreviato sullo schermo, per intero per i lettori di schermo: abbr('SB', 'Small blind') */
export const abbr = (short, full) => [
  h('span', { 'aria-hidden': 'true' }, short),
  h('span', { class: 'sr-only' }, full),
];

/** Sezioni della stessa pagina. list: [valore, etichetta, richieste in attesa?] */
export const tabs = ({ label, value, onChange, list }) =>
  h(
    'nav',
    { 'aria-label': label, class: 'tabs' },
    list.map(([v, text, count]) =>
      h(
        'button',
        {
          key: v,
          type: 'button',
          'aria-current': v === value ? 'page' : null,
          onclick: () => {
            onChange(v);
            refresh();
          },
        },
        text,
        count ? h('span', { class: 'count num' }, count, h('span', { class: 'sr-only' }, ' in attesa')) : null,
      ),
    ),
  );

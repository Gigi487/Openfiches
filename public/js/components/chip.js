// Elemento distintivo: le fiches disegnate come quelle vere (colore, inserti sul bordo, valore al centro),
// così il saldo si legge anche a colpo d'occhio, come una pila sul tavolo.
import { cx, h, refresh } from '../dom.js';
import { chips as fmt } from '../format.js';
import { icon } from '../icons.js';

function luminance(hex, shade = 1) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => (parseInt(hex.slice(i, i + 2), 16) * shade) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function short(v) {
  if (v >= 1_000_000) return `${v / 1_000_000}M`;
  if (v >= 10_000 || (v >= 1000 && v % 1000 === 0)) return `${v / 1000}K`;
  return String(v);
}

const INSERTS = Array.from({ length: 8 }, (_, i) => i * 45);

/** Fiche vista dall'alto. Senza etichetta è decorativa (il valore è scritto accanto o sul pulsante). */
export function chip(d, size = 44, { label, class: extra } = {}) {
  const lum = luminance(d.color);
  const light = lum > 0.35;
  const edge = light ? '#1C1C1E' : '#F4F1EA';
  const text = short(d.value);
  // Valore in bianco o in nero, quello che contrasta di più col fondo (0.86: il disco centrale è più scuro): sempre ≥ 4.5:1
  const ink = luminance(d.color, 0.86) > 0.179 ? '#000000' : '#FFFFFF';
  const disc = { cx: 24, cy: 24 };
  return h(
    'svg',
    {
      class: cx('chip', extra),
      width: size,
      height: size,
      viewBox: '0 0 48 48',
      ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }),
    },
    h('circle', { ...disc, r: 23, fill: d.color }),
    h('circle', { ...disc, r: 23, fill: 'none', stroke: lum < 0.03 ? '#ffffff61' : '#00000059' }),
    INSERTS.map((a) =>
      h('rect', {
        x: 21,
        y: 1.5,
        width: 6,
        height: 7,
        rx: 1.2,
        fill: edge,
        opacity: 0.92,
        transform: `rotate(${a} 24 24)`,
      }),
    ),
    h('circle', {
      ...disc,
      r: 15.5,
      fill: d.color,
      stroke: edge,
      'stroke-width': 1.2,
      'stroke-dasharray': '3 2.2',
      opacity: 0.95,
    }),
    h('circle', { ...disc, r: 13, fill: '#00000024' }),
    h(
      'text',
      {
        x: 24,
        y: 24,
        dy: '0.35em',
        'text-anchor': 'middle',
        'font-size': text.length > 3 ? 10 : 12.5,
        'font-weight': 700,
        fill: ink,
      },
      text,
    ),
  );
}

const DISC = 6; // spessore di una fiche nella pila
const LAYERS = 12; // oltre, la pila non cresce: il numero è comunque scritto accanto

/**
 * Pila vista di lato, come sul tavolo. `list` = fiches dal basso verso l'alto ({ color }).
 * Solo decorativa: chi la usa scrive sempre accanto valore o quantità.
 */
export function tower(list, width = 52) {
  const discs = list.slice(-LAYERS);
  const height = 20 + discs.length * DISC;
  return h(
    'svg',
    {
      class: 'tower',
      width,
      height: (width * height) / 52,
      viewBox: `0 0 52 ${height}`,
      'aria-hidden': 'true',
    },
    discs.map((d, i) => {
      const lum = luminance(d.color);
      const edge = lum > 0.35 ? '#1C1C1E' : '#F4F1EA';
      const y = height - 11 - (i + 1) * DISC; // centro della faccia superiore
      const last = i === discs.length - 1;
      const side = `M2 ${y}v${DISC}a24 8 0 0 0 48 0v-${DISC}z`;
      const rim = `M2 ${y + DISC / 2}a24 8 0 0 0 48 0`;
      return h(
        'g',
        { key: i },
        h('path', { d: side, fill: d.color, stroke: lum < 0.03 ? '#ffffff73' : '#00000073', 'stroke-width': 0.8 }),
        h('path', { d: rim, fill: 'none', stroke: edge, 'stroke-width': DISC - 1.4, 'stroke-dasharray': '0 5.7 6 12 6 12 6 99' }),
        h('ellipse', { cx: 26, cy: y, rx: 24, ry: 8, fill: d.color, stroke: lum < 0.03 ? '#ffffff8c' : '#00000059', 'stroke-width': 0.8 }),
        // La faccia si vede solo sulla fiche in cima
        last ? h('ellipse', { cx: 26, cy: y, rx: 20, ry: 6.4, fill: 'none', stroke: edge, 'stroke-width': 2.6, 'stroke-dasharray': '6 8' }) : null,
        last ? h('ellipse', { cx: 26, cy: y, rx: 14, ry: 4.3, fill: '#00000024' }) : null,
      );
    }),
  );
}

/** Un importo in fiches: le pile che farebbe un dealer, dai tagli più alti. Decorative, l'importo va scritto accanto. */
export function pile(amount, denominations, { width = 40, stacks = 4 } = {}) {
  const out = [];
  let left = amount;
  for (const d of [...denominations].sort((a, b) => b.value - a.value)) {
    const n = Math.floor(left / d.value);
    left -= n * d.value;
    if (n && out.length < stacks) out.push(h('span', { key: d.value }, tower(Array(Math.min(n, 8)).fill(d), width)));
  }
  return h('div', { class: 'chip-pile', 'aria-hidden': 'true' }, out);
}

/** Una denominazione del giocatore: pila, quantità e valore. L'altezza cresce fino a 12 fiches. */
const chipStack = (d, count) =>
  h(
    'div',
    { class: 'chip-stack' },
    tower(Array(Math.min(count, LAYERS)).fill(d), 58),
    h('p', { class: 'num strong' }, `×${count}`),
    h('p', { class: 'num small muted' }, `da ${fmt(d.value)}`),
  );

/** Rastrelliera: tutte le fiches disponibili del giocatore, per denominazione. */
export function chipRack(counts, denominations) {
  const byValue = new Map(denominations.map((d) => [d.value, d]));
  const rows = counts.filter((c) => c.count > 0).sort((a, b) => b.value - a.value);
  if (!rows.length) return h('p', { class: 'faint' }, 'Nessuna fiche disponibile');
  return h(
    'ul',
    { class: 'chip-rack', 'aria-label': 'Fiches disponibili per denominazione' },
    rows.map((c) =>
      h(
        'li',
        { key: c.value, 'aria-label': `${c.count} fiches da ${fmt(c.value)}` },
        chipStack(
          byValue.get(c.value) ?? { value: c.value, color: '#888888', name: String(c.value) },
          c.count,
        ),
      ),
    ),
  );
}

export const chipTotal = (counts) => Object.entries(counts).reduce((s, [v, n]) => s + Number(v) * n, 0);

/** Selettore per denominazione (dealer: assegnazioni per combinazione di fiches). */
export function chipPicker(denominations, counts, onChange) {
  const set = (v, n) => {
    onChange({ ...counts, [v]: Math.max(0, Math.min(10_000, n)) });
    refresh();
  };
  return h(
    'ul',
    { class: 'chip-picker' },
    denominations.map((d) => {
      const n = counts[d.value] ?? 0;
      const add = (props, ...children) =>
        h(
          'button',
          {
            type: 'button',
            'aria-label': `Aggiungi una fiche da ${d.value}`,
            onclick: () => set(d.value, n + 1),
            ...props,
          },
          ...children,
        );
      return h(
        'li',
        { key: d.value, class: cx(n > 0 && 'on') },
        // La fiche si può toccare, ma con Tab e lettore di schermo basta il "+" qui sotto: fa la stessa cosa
        add({ class: 'chip-btn', tabindex: -1, 'aria-hidden': 'true' }, chip(d, 60)),
        h(
          'div',
          { class: 'row tight' },
          h(
            'button',
            {
              type: 'button',
              class: 'step',
              disabled: !n,
              'aria-label': `Togli una fiche da ${d.value}`,
              onclick: () => set(d.value, n - 1),
            },
            icon('minus', 16),
          ),
          h('input', {
            class: 'input num count-input',
            inputmode: 'numeric',
            'aria-label': `Numero di fiche da ${d.value}`,
            value: n,
            oninput: (e) => set(d.value, Number(e.target.value.replace(/\D/g, '') || 0)),
          }),
          add({ class: 'step' }, icon('plus', 16)),
        ),
      );
    }),
  );
}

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

/** Pila vista di lato: l'altezza cresce con il numero (fino a 12 strati), il conteggio è sempre scritto. */
function chipStack(d, count) {
  const lum = luminance(d.color);
  const stripe = lum > 0.35 ? '#1c1c1ed9' : '#f4f1eae6';
  return h(
    'div',
    { class: 'chip-stack' },
    h(
      'div',
      { class: cx('chip-pile', lum < 0.03 && 'chip-pile-dark'), 'aria-hidden': 'true' },
      Array.from({ length: Math.min(count, 12) }, (_, i) =>
        h('span', { style: { '--chip': d.color, '--stripe': stripe, 'animation-delay': `${i * 18}ms` } }),
      ),
      chip(d, 40),
    ),
    h('p', { class: 'num strong' }, `×${count}`),
    h('p', { class: 'num tiny faint' }, fmt(d.value)),
  );
}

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
        add({ class: 'chip-btn', tabindex: -1, 'aria-hidden': 'true' }, chip(d, 48)),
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

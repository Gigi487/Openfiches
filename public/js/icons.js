// Icone a tratto uniforme (2), dimensionate sul testo adiacente. Sempre accompagnate da un'etichetta testuale
// oppure da aria-label sul pulsante che le contiene.
import { h } from './dom.js';

// Ogni voce è una lista di elementi: 'M…' = tracciato, ['tag', attributi] = altra forma
const SHAPES = {
  plus: ['M12 5v14M5 12h14'],
  minus: ['M5 12h14'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  close: ['M6 6l12 12M18 6 6 18'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  pause: ['M9 5v14M15 5v14'],
  play: ['M7 4.5v15l12-7.5z'],
  stop: [['rect', { x: 5.5, y: 5.5, width: 13, height: 13, rx: 2 }]],
  qr: [
    ['rect', { x: 3.5, y: 3.5, width: 6, height: 6, rx: 1 }],
    ['rect', { x: 14.5, y: 3.5, width: 6, height: 6, rx: 1 }],
    ['rect', { x: 3.5, y: 14.5, width: 6, height: 6, rx: 1 }],
    'M14.5 14.5h2v2M20.5 14.5v6h-6v-2M17.5 17.5h.01',
  ],
  users: [
    ['circle', { cx: 9, cy: 8, r: 3.5 }],
    'M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5',
    'M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.6.8 2.7 2.5 3 5.2',
  ],
  history: ['M3.5 12a8.5 8.5 0 1 0 2.5-6', 'M3.5 4v4h4M12 7.5V12l3 2'],
  info: [['circle', { cx: 12, cy: 12, r: 8.5 }], 'M12 11v5M12 8h.01'],
  alert: [['circle', { cx: 12, cy: 12, r: 8.5 }], 'M12 7.5v5M12 16h.01'],
  sun: [['circle', { cx: 12, cy: 12, r: 4 }], 'M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M18.4 5.6l-1.1 1.1M6.7 17.3l-1.1 1.1'],
  moon: ['M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2z'],
  chevron: ['m9 6 6 6-6 6'],
  back: ['m15 6-6 6 6 6'],
  lock: [['rect', { x: 5, y: 10.5, width: 14, height: 10, rx: 2 }], 'M8 10.5V8a4 4 0 0 1 8 0v2.5'],
  cards: [
    ['rect', { x: 3.5, y: 5.5, width: 11, height: 15, rx: 2, transform: 'rotate(-8 9 13)' }],
    'M14.5 4.2 19 5a2 2 0 0 1 1.6 2.3l-2 11.7',
  ],
  trophy: [
    'M8 4.5h8v5a4 4 0 0 1-8 0z',
    'M8 6.5H5a3 3 0 0 0 3 4M16 6.5h3a3 3 0 0 1-3 4M12 13.5v3M8.5 20h7M9.5 20l.5-3.5h4l.5 3.5',
  ],
  // Due cursori: un ingranaggio, così piccolo, si confonde con il sole dell'aspetto
  settings: [
    ['circle', { cx: 15.5, cy: 7.5, r: 2.5 }],
    ['circle', { cx: 8.5, cy: 16.5, r: 2.5 }],
    'M3.5 7.5H13M18 7.5h2.5M3.5 16.5H6M11 16.5h9.5',
  ],
  download: ['M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14'],
  shield: ['M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z', 'm9 12 2 2 4-4'],
  refresh: ['M20 11.5A8 8 0 0 0 6 6.3L4 8.5M4 12.5a8 8 0 0 0 14 5.2l2-2.2', 'M4 4v4.5h4.5M20 20v-4.5h-4.5'],
  coins: [
    ['ellipse', { cx: 9, cy: 7, rx: 5.5, ry: 2.5 }],
    'M3.5 7v4c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5V7',
    'M9.5 16.3c.9 1 3 1.7 5 1.7 3 0 5.5-1.1 5.5-2.5v-4c0-1.2-1.9-2.2-4.5-2.4',
  ],
  wifiOff: [
    'M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 4.5-2.4M19 12.5a10 10 0 0 0-3-2M2 8.8a15 15 0 0 1 4.7-2.6M22 8.8A15 15 0 0 0 11 5',
    'M12 20h.01',
  ],
  copy: [
    ['rect', { x: 8.5, y: 8.5, width: 11, height: 11, rx: 2.25 }],
    'M15.5 8.5V6.25A1.75 1.75 0 0 0 13.75 4.5h-7.5A1.75 1.75 0 0 0 4.5 6.25v7.5c0 .97.78 1.75 1.75 1.75H8.5',
  ],
};

export function icon(name, size = 20, className) {
  return h(
    'svg',
    { class: cxIcon(className), width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    SHAPES[name].map((s) => (typeof s === 'string' ? h('path', { d: s }) : h(...s))),
  );
}
const cxIcon = (extra) => (extra ? `icon ${extra}` : 'icon');

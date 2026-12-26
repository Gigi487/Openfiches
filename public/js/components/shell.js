import { h, refresh } from '../dom.js';
import { icon } from '../icons.js';
import { link } from '../router.js';

/** Una riga di dati brevi separati da un punto: meta('Poker', 'In corso') */
export const meta = (...items) =>
  h(
    'p',
    { class: 'meta' },
    items.filter(Boolean).map((x) => h('span', null, x)),
  );

/** Passa da Sera a Luce e viceversa (la scelta "Automatico" è nella home). */
function themeButton() {
  const next = window.theme.current === 'luce' ? 'sera' : 'luce';
  return h(
    'button',
    {
      type: 'button',
      class: 'icon-btn',
      'aria-label': next === 'luce' ? 'Passa all’aspetto chiaro' : 'Passa all’aspetto scuro',
      onclick: () => {
        window.theme.set(next);
        refresh();
      },
    },
    icon(next === 'luce' ? 'sun' : 'moon'),
  );
}

/** Cornice delle schermate del dealer. back: [percorso, etichetta]. In ogni pagina: un solo <main> e un solo <h1>. */
export function shell({ title, info, actions, back }, ...children) {
  return h(
    'div',
    { class: 'shell' },
    h(
      'header',
      { class: 'bar' },
      h(
        'div',
        { class: 'bar-inner' },
        back ? link(back[0], { class: 'back-link' }, icon('back', 22), h('span', null, back[1])) : null,
        h('div', { class: 'page-title' }, title ? h('h1', null, title) : null, info ?? null),
        themeButton(),
        actions ? h('div', { class: 'page-actions' }, actions) : null,
      ),
    ),
    h('main', { class: 'shell-main' }, children),
  );
}

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { link } from '../router.js';

/** Cornice delle schermate del dealer. back: [percorso, etichetta]. In ogni pagina: un solo <main> e un solo <h1>. */
export function shell({ title, badges, actions, back }, ...children) {
  return h(
    'div',
    { class: 'shell' },
    h(
      'header',
      { class: 'bar' },
      h(
        'div',
        { class: 'bar-inner' },
        link('/', { class: 'brand' }, 'Fiches'),
        h('span', { class: 'area-tag' }, 'Area dealer'),
      ),
    ),
    h(
      'main',
      { class: 'shell-main' },
      h(
        'div',
        { class: 'page-head' },
        h(
          'div',
          { class: 'page-title' },
          back ? link(back[0], { class: 'back-link' }, icon('back', 16), back[1]) : null,
          title ? h('div', { class: 'row wrap' }, h('h1', null, title), badges) : null,
        ),
        actions ? h('div', { class: 'row wrap page-actions' }, actions) : null,
      ),
      children,
    ),
  );
}

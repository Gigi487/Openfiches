// Navigazione senza ricaricare la pagina (History API).
import { focusNewPage } from './accessibility.js';
import { h, refresh } from './dom.js';

let routes = [];
let current = null;

/** routes: [[/^\/j\/([^/]+)$/, crea], …]. `crea(…parametri)` restituisce { title, view(), destroy?() }. */
export function setRoutes(list) {
  routes = list;
  addEventListener('popstate', () => resolve());
  resolve();
}

function resolve() {
  const path = location.pathname.replace(/(.)\/$/, '$1');
  if (current?.path === path) return;
  for (const [re, create] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    const firstPage = !current;
    current?.page.destroy?.();
    current = { path, page: null };
    current.page = create(...m.slice(1).map(decodeURIComponent));
    document.title = current.page.title ? `${current.page.title} · Fiches` : 'Fiches';
    scrollTo(0, 0);
    refresh();
    if (!firstPage) queueMicrotask(focusNewPage);
    return;
  }
  go('/', { replace: true });
}

export function go(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  resolve();
}

/** Ogni pagina ha la propria `key`: cambiando pagina si riparte da zero, senza riusare i pulsanti di quella di prima. */
export function currentView() {
  const v = current?.page?.view();
  return v ? { ...v, props: { ...v.props, key: current.path } } : null;
}

/** Collegamento interno: resta un vero <a>, quindi si può aprire in un'altra scheda. */
export function link(href, props, ...children) {
  return h(
    'a',
    {
      ...props,
      href,
      onclick: (e) => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(href);
      },
    },
    ...children,
  );
}

// Disegno dell'interfaccia. Ogni schermata è una funzione che descrive il risultato con h(…);
// patch() porta il DOM a quella descrizione modificando solo ciò che è cambiato, così restano
// al loro posto il fuoco, il testo che si sta scrivendo, lo scorrimento e le finestre aperte.

import { watchFocus } from './accessibility.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Descrizione di un elemento. I figli possono essere testo, elementi, liste annidate o valori vuoti. */
export function h(tag, props, ...children) {
  return { tag, props: props ?? {}, children };
}

/** Unisce le classi, ignorando quelle spente: cx('btn', attivo && 'on') */
export const cx = (...parts) => parts.filter(Boolean).join(' ');

/** Ogni figlio è identificato dalla posizione (o dalla propria `key` nelle liste): le condizioni non spostano i vicini. */
function flatten(children, prefix, out) {
  children.forEach((c, i) => {
    if (c === null || c === undefined || c === false || c === true) return;
    if (Array.isArray(c)) flatten(c, `${prefix}${i}.`, out);
    else if (typeof c === 'object')
      out.push({ ...c, id: prefix + (c.props.key !== undefined ? `k${c.props.key}` : i) });
    else out.push({ tag: '#text', text: String(c), id: prefix + i });
  });
  return out;
}

let mounted = [];

function setProp(el, name, value, old) {
  if (name === 'key' || name === 'onmount' || name === 'onremove') return;
  // Il valore restituito va ignorato: per il DOM un gestore che restituisce false annulla l'azione (es. l'invio di un modulo)
  if (name.startsWith('on')) el[name] = value ? (e) => void value(e) : null;
  else if (name === 'style') {
    for (const k in old) if (!(k in (value ?? {}))) el.style.removeProperty(k);
    for (const k in value) el.style.setProperty(k, value[k]);
  } else if (name === 'checked') el.checked = !!value;
  else if (value === null || value === undefined || (value === false && !name.startsWith('aria-')))
    el.removeAttribute(name);
  else el.setAttribute(name, value === true && !name.startsWith('aria-') ? '' : value);
}

/** Il testo mostrato in un campo segue lo stato, ma senza spostare il cursore di chi scrive. */
function setValue(el, value) {
  if (el.value === value) return;
  const focused = document.activeElement === el && typeof el.selectionStart === 'number';
  const fromEnd = focused ? el.value.length - el.selectionEnd : 0;
  el.value = value;
  if (focused) {
    const at = Math.max(0, value.length - fromEnd);
    el.setSelectionRange(at, at);
  }
}

function update(node, v, parentNs) {
  if (v.tag === '#text') {
    if (node.data !== v.text) node.data = v.text;
    return;
  }
  const old = node.$props ?? {};
  for (const k in old) if (!(k in v.props)) setProp(node, k, null, old[k]);
  for (const k in v.props) {
    const next = v.props[k];
    if (k === 'value') continue;
    if (k === 'draft') {
      // Valore proposto: riscritto solo quando cambia lo stato, non mentre il campo è a metà (es. vuoto)
      if (next !== old.draft) setValue(node, next);
    } else if (k === 'checked' || k.startsWith('on') || k === 'style' || next !== old[k])
      setProp(node, k, next, old[k]);
  }
  node.$props = v.props;
  if (!v.props.raw) patch(node, v.children, v.tag === 'svg' ? SVG : parentNs);
  // Dopo i figli: un <select> può assumere solo i valori delle opzioni presenti
  if ('value' in v.props) setValue(node, String(v.props.value ?? ''));
}

function create(v, ns) {
  if (v.tag === '#text') return document.createTextNode(v.text);
  const node = v.tag === 'svg' || ns ? document.createElementNS(SVG, v.tag) : document.createElement(v.tag);
  update(node, v, ns);
  if (v.props.onmount) mounted.push(() => v.props.onmount(node));
  if (v.props.autofocus) mounted.push(() => node.closest('dialog') || node.focus());
  return node;
}

function remove(node) {
  if (node.nodeType === 1) {
    for (const el of node.querySelectorAll('*')) el.$props?.onremove?.(el);
    node.$props?.onremove?.(node);
  }
  node.remove();
}

export function patch(parent, children, ns) {
  const next = flatten(children, '', []);
  const byId = new Map();
  for (const n of [...parent.childNodes]) if (n.$id !== undefined) byId.set(n.$id, n);
  const nodes = next.map((v) => {
    const old = byId.get(v.id);
    if (!old || old.$tag !== v.tag) return null;
    byId.delete(v.id);
    return old;
  });
  for (const n of byId.values()) remove(n);
  let cursor = parent.firstChild;
  next.forEach((v, i) => {
    let node = nodes[i];
    if (node) update(node, v, ns);
    else {
      node = create(v, ns);
      node.$id = v.id;
      node.$tag = v.tag;
    }
    if (node === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(node, cursor);
  });
}

// ───────────────────────────── Ciclo di disegno ─────────────────────────────

let draw = null;
let scheduled = false;
let ticking = null;

export function start(root, view) {
  draw = () => {
    scheduled = false;
    const keepFocus = watchFocus();
    patch(root, [view()]);
    const run = mounted;
    mounted = [];
    for (const f of run) f();
    keepFocus();
  };
  draw();
}

/** Ridisegna alla fine del compito in corso; più richieste ravvicinate producono un solo disegno. */
export function refresh() {
  if (scheduled || !draw) return;
  scheduled = true;
  queueMicrotask(draw);
}

/** Chiede un nuovo disegno tra `ms` millisecondi (conti alla rovescia). Va richiesto a ogni disegno. */
export function refreshIn(ms) {
  ticking ??= setTimeout(() => {
    ticking = null;
    refresh();
  }, ms);
}

/** Esegue `fn` quando cambia uno dei valori osservati (es. ricaricare un elenco dopo un nuovo movimento). */
export function watcher() {
  let last;
  return (deps, fn) => {
    const now = JSON.stringify(deps);
    if (now === last) return;
    last = now;
    queueMicrotask(fn);
  };
}

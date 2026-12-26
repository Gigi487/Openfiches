// Prima della partita, su PC: lo schermo si gira verso i giocatori. QR e codice grandi, e il passo per iniziare.
// Chi è già seduto si legge accanto, nell'elenco dei giocatori.
import { qrCode, joinUrl } from '../../components/qr.js';
import { h } from '../../dom.js';
import { icon } from '../../icons.js';
import { button, card, copyCode } from '../../ui.js';

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/** Chi non potrebbe giocare premendo adesso "Avvia partita". Nei tornei le fiches arrivano da sole all'avvio. */
const withoutChips = (v) =>
  v.config.mode === 'TOURNAMENT'
    ? []
    : v.participants.filter((p) => p.status === 'ACTIVE' && !p.balances.total).map((p) => p.nickname);

/** next = pulsante "Apri agli ingressi" o "Avvia partita"; onCopy = copia il link di ingresso */
export function entrance(v, { next, onCopy }) {
  if (v.status === 'DRAFT')
    return card(
      'felt table',
      h('h2', { class: 'phase' }, 'La lobby è ancora chiusa'),
      h('div', { class: 'table-actions' }, next),
    );
  const broke = withoutChips(v);
  return card(
    'felt table entrance',
    qrCode(joinUrl(v.code), `Codice QR per entrare nella lobby ${v.code}`),
    h(
      'div',
      { class: 'entrance-text' },
      h('h2', { class: 'phase' }, 'Inquadra per entrare'),
      h('p', { class: 'muted' }, 'oppure apri ', h('span', { class: 'medium ink' }, location.host)),
      copyCode(v.code, { class: 'code-huge', style: { '--letters': v.code.length } }),
      LOCAL.includes(location.hostname)
        ? h(
            'p',
            { class: 'warn' },
            'I telefoni non raggiungono “localhost”: apri questa pagina con l’indirizzo di rete del PC.',
          )
        : null,
      h(
        'div',
        { class: 'table-actions' },
        next,
        button({ size: 'lg', onclick: onCopy }, icon('copy', 18), 'Copia il link'),
      ),
      broke.length ? h('p', { class: 'warn' }, `Senza fiches: ${broke.join(', ')}`) : null,
    ),
  );
}

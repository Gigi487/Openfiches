import { TX_LABELS } from '../../shared/index.js';
import { cx, h } from '../dom.js';
import { chips, dateTime, signed } from '../format.js';
import { badge } from '../ui.js';

/** Variazione del saldo totale, con il dettaglio disponibile/impegnato quando serve. */
function entryAmount(e) {
  const total = e.availableDelta + e.lockedDelta;
  if (total) return [signed(total), total > 0 ? 'win' : 'loss'];
  if (e.lockedDelta > 0) return [`${chips(e.lockedDelta)} impegnate`, 'muted'];
  if (e.lockedDelta < 0) return [`${chips(-e.lockedDelta)} sbloccate`, 'muted'];
  return [chips(e.amount), 'muted'];
}

export function ledgerRow(e, { showPlayer, onReverse } = {}) {
  const [amount, tone] = entryAmount(e);
  const details = [
    dateTime(e.createdAt),
    e.actorName,
    e.roundNumber && `mano #${e.roundNumber}`,
    `#${e.seq}`,
  ];
  return h(
    'li',
    { key: e.id, class: 'ledger-row' },
    h(
      'div',
      { class: 'grow' },
      h(
        'p',
        { class: 'row wrap' },
        h('span', { class: 'medium' }, TX_LABELS[e.type]),
        showPlayer && e.nickname ? h('span', { class: 'muted' }, `· ${e.nickname}`) : null,
        e.status === 'REVERSED' ? badge('warning', 'Stornata') : null,
      ),
      h('p', { class: 'small muted' }, e.description),
      e.reason ? h('p', { class: 'small faint' }, `Motivo: ${e.reason}`) : null,
      h('p', { class: 'tiny faint' }, details.filter(Boolean).join(' · ')),
    ),
    h(
      'div',
      { class: 'ledger-amount' },
      h('span', { class: cx('num strong', tone) }, amount),
      onReverse && e.reversible
        ? h(
            'button',
            {
              type: 'button',
              class: 'text-btn',
              'aria-label': `Storna: ${e.description}${e.nickname ? `, ${e.nickname}` : ''}`,
              onclick: () => onReverse(e),
            },
            'Storna',
          )
        : null,
    ),
  );
}

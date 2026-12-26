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

/** Che cosa, quando e quanto. Chi ha registrato l'operazione e il suo numero restano nel file CSV.
 *  \u00a0 = spazio che non va a capo: il puntino resta in fondo alla riga, mai all'inizio della successiva. */
export function ledgerRow(e, { showPlayer, onReverse, labels = TX_LABELS } = {}) {
  const [amount, tone] = entryAmount(e);
  return h(
    'li',
    { key: e.id, class: 'ledger-row' },
    h(
      'div',
      { class: 'grow' },
      h(
        'p',
        null,
        h('span', { class: 'medium' }, labels[e.type]),
        showPlayer && e.nickname ? h('span', { class: 'muted' }, `\u00a0· ${e.nickname}`) : null,
        e.status === 'REVERSED' ? [' ', badge('warning', 'Stornata')] : null,
      ),
      h('p', { class: 'small muted' }, `${e.description}\u00a0· `, h('span', { class: 'nowrap' }, dateTime(e.createdAt))),
      e.reason ? h('p', { class: 'small faint' }, e.reason) : null,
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

// Ingresso dal QR code o dal link: il codice è già noto, serve solo il nome.
import { GAME_LABELS, SESSION_STATUS_LABELS } from '../../shared/index.js';
import { api, send } from '../api.js';
import { refreshAuth } from '../auth.js';
import { h, refresh } from '../dom.js';
import { icon } from '../icons.js';
import { go, link } from '../router.js';
import { badge, button, card, field, focusInvalid, input, loadingLine, statusTone } from '../ui.js';

export function Join(code) {
  let info = null;
  let lookupError = null;
  let nickname = '';
  let error = null;
  let busy = false;

  api(`/play/lookup/${encodeURIComponent(code)}`)
    .then(
      (r) => (info = r),
      (e) => (lookupError = e.message),
    )
    .finally(refresh);

  async function enter(e) {
    e.preventDefault();
    if (busy) return;
    if (nickname.trim().length < 2) {
      error = 'Scrivi il tuo nome: almeno 2 caratteri.';
      return focusInvalid();
    }
    busy = true;
    error = null;
    refresh();
    try {
      await send('/play/join', { code: info.code, nickname: nickname.trim() });
      await refreshAuth();
      go('/gioca', { replace: true });
    } catch (err) {
      error = err.message;
      focusInvalid();
    }
    busy = false;
    refresh();
  }

  const form = () =>
    h(
      'form',
      { class: 'stack mt-lg', onsubmit: enter },
      field(
        {
          label: 'Il tuo nome al tavolo',
          for: 'nick',
          hint: 'Da 2 a 24 caratteri: lettere, numeri, spazi. Usa sempre lo stesso nome per ritrovare il tuo saldo.',
          error,
        },
        input({
          id: 'nick',
          value: nickname,
          onInput: (v) => (nickname = v),
          maxlength: 24,
          autocomplete: 'nickname',
          autofocus: true,
        }),
      ),
      info.requireApproval ? h('p', { class: 'muted' }, 'Il dealer dovrà approvare il tuo ingresso.') : null,
      button(
        {
          type: 'submit',
          variant: 'primary',
          size: 'lg',
          block: true,
          loading: busy,
        },
        'Siediti al tavolo',
      ),
    );

  function lobby() {
    const closed = info.status === 'CLOSED' || info.status === 'ARCHIVED';
    return [
      card(
        'felt pad-lg',
        h(
          'div',
          { class: 'row wrap' },
          badge('brass', GAME_LABELS[info.gameType]),
          badge(statusTone(info.status), SESSION_STATUS_LABELS[info.status]),
          info.isPrivate ? badge('neutral', icon('lock', 14), 'Privata') : null,
        ),
        h('h1', { class: 'mt' }, info.tableName),
        h(
          'p',
          { class: 'muted' },
          `Dealer: ${info.dealerName} · Codice `,
          h('span', { class: 'num strong ink code-inline' }, info.code),
        ),
      ),
      closed
        ? h('p', { class: 'muted mt-lg' }, 'Questa lobby è conclusa: non è più possibile entrare.')
        : info.status === 'DRAFT'
          ? h('p', { class: 'muted mt-lg' }, 'Il dealer non ha ancora aperto la lobby. Riprova tra poco.')
          : form(),
    ];
  }

  return {
    title: 'Entra',
    view: () =>
      h(
        'main',
        { class: 'narrow' },
        link('/', { class: 'back-link' }, icon('back', 18), 'Home'),
        !info && !lookupError ? loadingLine(`Cerco la lobby ${code}…`) : null,
        lookupError
          ? card(
              'pad-lg',
              h('h1', null, 'Lobby non trovata'),
              h(
                'p',
                { class: 'muted' },
                `${lookupError}. Controlla il codice con il dealer e riprova.`.replace('..', '.'),
              ),
              button({ class: 'mt', onclick: () => go('/') }, 'Inserisci un altro codice'),
            )
          : null,
        info ? lobby() : null,
      ),
  };
}

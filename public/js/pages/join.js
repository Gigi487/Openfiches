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
          label: 'Il tuo nome',
          for: 'nick',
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
          badge('accent', GAME_LABELS[info.gameType]),
          // Lo stato si dice solo quando cambia qualcosa per chi entra
          ['WAITING', 'RUNNING'].includes(info.status) ? null : badge(statusTone(info.status), SESSION_STATUS_LABELS[info.status]),
          info.isPrivate ? badge('neutral', icon('lock', 14), 'Privata') : null,
        ),
        h('h1', { class: 'mt' }, info.tableName),
        h('p', { class: 'muted' }, `Dealer: ${info.dealerName}`),
      ),
      closed
        ? h('p', { class: 'muted mt-lg' }, 'Non è più possibile entrare.')
        : info.status === 'DRAFT'
          ? h('p', { class: 'muted mt-lg' }, 'Il dealer non ha ancora aperto la lobby.')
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
              h('h1', null, lookupError),
              button({ class: 'mt', onclick: () => go('/') }, 'Inserisci un altro codice'),
            )
          : null,
        info ? lobby() : null,
      ),
  };
}

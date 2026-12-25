import { GAME_LABELS, SESSION_STATUS_LABELS } from '../../shared/index.js';
import { send } from '../api.js';
import { auth, refreshAuth } from '../auth.js';
import { chip } from '../components/chip.js';
import { h } from '../dom.js';
import { cleanCode } from '../format.js';
import { icon } from '../icons.js';
import { go, link } from '../router.js';
import { badge, button, card, createActions, field, focusInvalid, input, statusTone } from '../ui.js';

const BRAND_CHIPS = [
  { value: 5, color: '#C8323C' },
  { value: 25, color: '#2E8B57' },
  { value: 100, color: '#1C1C1E' },
];

export function Home() {
  const actions = createActions();
  let code = '';
  let nickname = '';
  let tried = false; // dopo il primo invio si segnala che cosa manca

  // Lo stato delle lobby può essere cambiato: si richiede ogni volta che si torna qui, anche da un'altra scheda.
  // All'apertura del sito ci pensa già main.js.
  if (!auth.loading) void refreshAuth();
  const wake = () => document.visibilityState === 'visible' && void refreshAuth();
  document.addEventListener('visibilitychange', wake);

  const enter = () =>
    actions.run('join', async () => {
      await send('/play/join', { code, nickname: nickname.trim() });
      await refreshAuth();
      go('/gioca');
    });

  function view() {
    const lobbies = (auth.dealer?.lobbies ?? []).filter((l) => !['CLOSED', 'ARCHIVED'].includes(l.status));
    const codeError = code.length < 4 && 'Scrivi il codice della lobby: ha da 4 a 10 lettere o cifre.';
    const nameError = nickname.trim().length < 2 && 'Scrivi il tuo nome: almeno 2 caratteri.';
    return h(
      'main',
      { class: 'narrow' },
      h(
        'header',
        { class: 'hero' },
        h(
          'div',
          { class: 'hero-chips', 'aria-hidden': 'true' },
          BRAND_CHIPS.map((d) => chip(d, 52)),
        ),
        h('h1', null, 'Fiches'),
        h('p', { class: 'muted' }, 'Le fiches del tavolo, sul tuo telefono.'),
      ),
      auth.device
        ? card(
            'pad',
            h('p', { class: 'muted' }, 'Sei seduto al tavolo come'),
            h('p', { class: 'title' }, auth.device.nickname),
            button(
              { variant: 'primary', size: 'lg', block: true, class: 'mt', onclick: () => go('/gioca') },
              'Torna al tavolo',
            ),
          )
        : null,
      lobbies.length
        ? card(
            null,
            h('h2', { class: 'overline list-head' }, 'Lobby che gestisci'),
            h(
              'ul',
              { class: 'divided' },
              lobbies.map((l) =>
                h(
                  'li',
                  { key: l.id },
                  link(
                    `/dealer/s/${l.id}`,
                    { class: 'lobby-link' },
                    h(
                      'span',
                      { class: 'grow' },
                      h('span', { class: 'strong' }, l.name),
                      h(
                        'span',
                        { class: 'small muted' },
                        h('span', { class: 'num code-inline' }, l.code),
                        ` · ${GAME_LABELS[l.gameType]}`,
                      ),
                    ),
                    badge(statusTone(l.status), SESSION_STATUS_LABELS[l.status]),
                    icon('chevron', 20, 'faint'),
                  ),
                ),
              ),
            ),
          )
        : null,
      h(
        'form',
        {
          class: 'stack mt-lg',
          onsubmit: (e) => {
            e.preventDefault();
            tried = true;
            if (codeError || nameError) focusInvalid();
            else void enter();
          },
        },
        h('h2', { class: 'heading' }, 'Entra in una lobby'),
        field(
          {
            label: 'Codice della lobby',
            for: 'code',
            hint: 'Lo trovi sullo schermo del dealer, oppure inquadra il QR code con la fotocamera.',
            error: tried && codeError,
          },
          input({
            id: 'code',
            class: 'num code-input',
            value: code,
            onInput: (v) => (code = cleanCode(v)),
            autocapitalize: 'characters',
            autocomplete: 'off',
            spellcheck: 'false',
            placeholder: 'ES. TEXAS7',
          }),
        ),
        field(
          {
            label: 'Il tuo nome al tavolo',
            for: 'nick',
            hint: 'Usa sempre lo stesso nome per ritrovare il tuo saldo.',
            error: tried && nameError,
          },
          input({
            id: 'nick',
            value: nickname,
            onInput: (v) => (nickname = v),
            maxlength: 24,
            autocomplete: 'nickname',
          }),
        ),
        button(
          {
            type: 'submit',
            variant: 'primary',
            size: 'lg',
            block: true,
            loading: actions.busy === 'join',
          },
          'Entra',
        ),
      ),
      h(
        'div',
        { class: 'mt-lg' },
        button({ size: 'lg', block: true, onclick: () => go('/crea') }, icon('plus', 18), 'Crea lobby'),
      ),
      h(
        'p',
        { class: 'legal tiny faint' },
        'Fiches virtuali esclusivamente ludiche: nessun acquisto, conversione o riscatto in denaro.',
      ),
    );
  }
  return { view, destroy: () => document.removeEventListener('visibilitychange', wake) };
}

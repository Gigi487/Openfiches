import { GAME_LABELS, SESSION_STATUS_LABELS } from '../../shared/index.js';
import { send } from '../api.js';
import { auth, refreshAuth } from '../auth.js';
import { tower } from '../components/chip.js';
import { h, isPc } from '../dom.js';
import { cleanCode } from '../format.js';
import { icon } from '../icons.js';
import { go, link } from '../router.js';
import { badge, button, card, createActions, field, focusInvalid, input, statusTone, themeChoice } from '../ui.js';

// Le pile dell'insegna: [colore, quante fiches]
const BRAND_CHIPS = [
  ['#F4F1EA', 4],
  ['#C8323C', 9],
  ['#2E8B57', 6],
  ['#1C1C1E', 3],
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

  const createButton = (props) =>
    button({ size: 'lg', ...props, onclick: () => go('/crea') }, icon('plus', 20), 'Crea lobby');

  /** Al telefono di solito c'è chi gioca, al PC chi tiene il banco: cambia che cosa si propone per primo. */
  function view() {
    const pc = isPc();
    return h(
      'main',
      { class: 'home' },
      h(
        'header',
        { class: 'hero felt' },
        h(
          'div',
          null,
          h('h1', null, 'Fiches'),
          h(
            'p',
            { class: 'muted' },
            'Le fiches del tavolo, sul telefono.',
          ),
          // Chi è già seduto a un tavolo trova pieno "Torna al tavolo": il pulsante pieno è uno solo
          pc ? createButton({ variant: auth.device ? 'secondary' : 'primary' }) : null,
        ),
        h(
          'div',
          { class: 'hero-chips', 'aria-hidden': 'true' },
          BRAND_CHIPS.map(([color, n]) => tower(Array(n).fill({ color }), 52)),
        ),
      ),
      h('div', { class: 'home-main' }, content(pc)),
    );
  }

  function content(pc) {
    const lobbies = (auth.dealer?.lobbies ?? []).filter((l) => !['CLOSED', 'ARCHIVED'].includes(l.status));
    const codeError = code.length < 4 && 'Scrivi il codice della lobby: ha da 4 a 10 lettere o cifre.';
    const nameError = nickname.trim().length < 2 && 'Scrivi il tuo nome: almeno 2 caratteri.';
    return [
      auth.device
        ? card(
            'pad',
            h('p', { class: 'muted' }, 'Sei al tavolo come ', h('span', { class: 'strong ink' }, auth.device.nickname)),
            button(
              { variant: 'primary', size: 'lg', block: true, class: 'mt', onclick: () => go('/gioca') },
              'Torna al tavolo',
            ),
          )
        : null,
      lobbies.length
        ? card(
            null,
            h('h2', { class: 'section card-head' }, 'Lobby che gestisci'),
            h(
              'ul',
              { class: 'divided lobby-list' },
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
          class: 'stack',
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
            label: 'Codice',
            for: 'code',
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
            placeholder: 'Es. TEXAS7',
          }),
        ),
        field(
          {
            label: 'Il tuo nome',
            for: 'nick',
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
            variant: pc ? 'secondary' : 'primary',
            size: 'lg',
            block: true,
            loading: actions.busy === 'join',
          },
          'Entra',
        ),
      ),
      pc ? null : createButton({ block: true }),
      field({ label: 'Aspetto' }, themeChoice()),
      h(
        'p',
        { class: 'legal small faint' },
        'Fiches virtuali, senza valore in denaro',
      ),
    ];
  }
  return { view, destroy: () => document.removeEventListener('visibilitychange', wake) };
}

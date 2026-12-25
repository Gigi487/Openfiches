import { BUILTIN_PRESETS, DEFAULT_BLACKJACK, DEFAULT_POKER, GAME_LABELS } from '../../shared/index.js';
import { api, send } from '../api.js';
import { refreshAuth } from '../auth.js';
import { blackjackConfigForm, pokerConfigForm } from '../components/config-form.js';
import { shell } from '../components/shell.js';
import { cx, h, refresh } from '../dom.js';
import { cleanCode, uuid } from '../format.js';
import { icon } from '../icons.js';
import { go } from '../router.js';
import { button, card, createActions, field, focusInvalid, input, segmented, toast, toggle } from '../ui.js';

// I preset salvati restano su questo dispositivo: senza account non c'è un profilo del dealer sul server.
const PRESETS_KEY = 'fiches:presets';
function loadPresets() {
  try {
    const v = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function NewLobby() {
  const actions = createActions();
  let gameType = 'POKER';
  let name = '';
  let dealerName = '';
  let code = '';
  const configs = { POKER: DEFAULT_POKER, BLACKJACK: DEFAULT_BLACKJACK };
  let isPrivate = false;
  let requireApproval = false;
  let openNow = true;
  let saved = loadPresets();
  let presetName = '';
  let tried = false; // dopo il primo tentativo si segnala che cosa manca

  const nameError = () => name.trim().length < 2 && 'Dai un nome alla lobby: almeno 2 caratteri.';
  const codeError = () => code !== '' && code.length < 4 && 'Il codice ha da 4 a 10 lettere o cifre.';

  const newCode = () =>
    api('/lobby/suggest-code').then(
      (r) => {
        code = r.code;
        refresh();
      },
      () => {}, // senza proposta, il codice lo sceglie il dealer oppure il server alla creazione
    );
  void newCode();

  function create() {
    tried = true;
    if (nameError() || codeError()) return focusInvalid();
    return actions.run('create', async () => {
      const s = await send('/lobby', {
        name: name.trim(),
        dealerName: dealerName.trim() || undefined,
        code: code || undefined,
        gameType,
        config: configs[gameType],
        isPrivate,
        requireApproval: isPrivate || requireApproval,
        open: openNow,
      });
      await refreshAuth();
      go(`/dealer/s/${s.id}`, { replace: true });
    });
  }

  function storePresets(list) {
    saved = list;
    try {
      localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
    } catch {
      toast('Il browser non permette di salvare i preset', { tone: 'warning' });
    }
    refresh();
  }
  function savePreset() {
    const p = { id: `mio-${uuid()}`, name: presetName.trim(), gameType, config: configs[gameType] };
    storePresets([...saved.filter((x) => x.name !== p.name || x.gameType !== gameType), p]);
    presetName = '';
    toast('Preset salvato', { tone: 'positive' });
  }
  function usePreset(p) {
    configs[gameType] = { ...(gameType === 'POKER' ? DEFAULT_POKER : DEFAULT_BLACKJACK), ...p.config };
    toast(`Preset “${p.name}” caricato`);
    refresh();
  }

  const lobbyCard = () =>
    card(
      'pad stack',
      h('h2', { class: 'section' }, 'Lobby'),
      field(
        {
          label: 'Nome della lobby',
          for: 'lobby-name',
          hint: 'Lo vedono i giocatori quando entrano.',
          error: tried && nameError(),
        },
        input({
          id: 'lobby-name',
          value: name,
          onInput: (v) => (name = v),
          maxlength: 40,
          placeholder: 'Es. Poker del giovedì',
          autofocus: true,
        }),
      ),
      field(
        { label: 'Gioco' },
        segmented({
          label: 'Gioco',
          value: gameType,
          onChange: (v) => (gameType = v),
          options: Object.entries(GAME_LABELS),
        }),
      ),
      field(
        {
          label: 'Codice per i giocatori',
          for: 'lobby-code',
          hint: 'Da 4 a 10 lettere o cifre. Lascia la proposta o scegline uno tuo.',
          error: tried && codeError(),
        },
        h(
          'div',
          { class: 'row' },
          input({
            id: 'lobby-code',
            class: 'num code-text',
            value: code,
            onInput: (v) => (code = cleanCode(v)),
            autocapitalize: 'characters',
            autocomplete: 'off',
            spellcheck: 'false',
          }),
          button({ 'aria-label': 'Proponi un altro codice', onclick: newCode }, icon('refresh', 18)),
        ),
      ),
      field(
        {
          label: 'Il tuo nome (facoltativo)',
          for: 'dealer-name',
          hint: 'Compare ai giocatori e nel registro delle operazioni.',
        },
        input({
          id: 'dealer-name',
          value: dealerName,
          onInput: (v) => (dealerName = v),
          maxlength: 30,
          placeholder: 'Dealer',
          autocomplete: 'nickname',
        }),
      ),
    );

  const accessCard = () =>
    card(
      'pad',
      h('h2', { class: 'section' }, 'Accesso dei giocatori'),
      toggle({
        id: 'priv',
        label: 'Lobby privata',
        description: 'Entra solo chi approvi tu',
        checked: isPrivate,
        onChange: (v) => (isPrivate = v),
      }),
      toggle({
        id: 'appr',
        label: 'Approvo io ogni ingresso',
        checked: isPrivate || requireApproval,
        onChange: (v) => (requireApproval = v),
        disabled: isPrivate,
      }),
      toggle({
        id: 'open',
        label: 'Apri subito agli ingressi',
        description: 'I giocatori possono entrare con il codice',
        checked: openNow,
        onChange: (v) => (openNow = v),
      }),
    );

  function presetsCard() {
    const own = new Set(saved.map((p) => p.id));
    return card(
      'pad',
      h('h2', { class: 'section' }, `Regole di ${GAME_LABELS[gameType]}`),
      h('p', { class: 'muted' }, 'Parti da una configurazione pronta e modificala come vuoi.'),
      h(
        'div',
        { class: 'row wrap mt' },
        [...BUILTIN_PRESETS, ...saved]
          .filter((p) => p.gameType === gameType)
          .map((p) =>
            h(
              'span',
              { key: p.id, class: cx('preset', own.has(p.id) && 'preset-own') },
              button({ size: 'sm', onclick: () => usePreset(p) }, p.name),
              own.has(p.id)
                ? button(
                    {
                      size: 'sm',
                      'aria-label': `Elimina il preset ${p.name}`,
                      onclick: () => storePresets(saved.filter((x) => x.id !== p.id)),
                    },
                    icon('close', 16),
                  )
                : null,
            ),
          ),
      ),
    );
  }

  function view() {
    const onChange = (c) => (configs[gameType] = c);
    return shell(
      { title: 'Crea una lobby', back: ['/', 'Home'] },
      h(
        'div',
        { class: 'new-lobby' },
        h(
          'div',
          { class: 'stack' },
          lobbyCard(),
          accessCard(),
          button(
            {
              variant: 'primary',
              size: 'lg',
              block: true,
              loading: actions.busy === 'create',
              onclick: create,
            },
            'Crea lobby',
          ),
          h(
            'p',
            { class: 'small faint' },
            'Sarai l’unico dealer: la lobby si gestisce solo da questo dispositivo e da questo browser.',
          ),
        ),
        h(
          'div',
          { class: 'stack' },
          presetsCard(),
          h(
            'div',
            { key: gameType },
            gameType === 'POKER'
              ? pokerConfigForm(configs.POKER, onChange)
              : blackjackConfigForm(configs.BLACKJACK, onChange),
          ),
          card(
            'pad row wrap',
            h(
              'div',
              { class: 'grow' },
              field(
                {
                  label: 'Salva queste regole come preset',
                  for: 'preset',
                  hint: 'Resta su questo dispositivo.',
                },
                input({
                  id: 'preset',
                  value: presetName,
                  onInput: (v) => (presetName = v),
                  placeholder: 'Es. Venerdì 10/20',
                  maxlength: 60,
                }),
              ),
            ),
            button({ disabled: presetName.trim().length < 2, onclick: savePreset }, 'Salva preset'),
          ),
        ),
      ),
    );
  }
  return { title: 'Crea una lobby', view };
}

import { send } from '../../api.js';
import { refreshAuth } from '../../auth.js';
import { blackjackConfigForm, pokerConfigForm } from '../../components/config-form.js';
import { rulesList } from '../../components/rules.js';
import { h, refresh } from '../../dom.js';
import { button, card, createActions, field, input, sheet, toggle } from '../../ui.js';
import { isClosed } from './players.js';

/** Impostazioni della lobby: nome, accesso, regole. */
export function createSettings() {
  const actions = createActions();
  let f = null;

  const close = () => {
    f = null;
    refresh();
  };

  async function save(v, editable) {
    const ok = await actions.run(
      'save',
      async () => {
        await send(
          `/sessions/${v.id}/settings`,
          {
            name: f.name.trim(),
            dealerName: f.dealerName.trim(),
            isPrivate: f.isPrivate,
            requireApproval: f.isPrivate || f.requireApproval,
            ...(editable ? { config: f.config } : {}),
          },
          'PATCH',
        );
        await refreshAuth();
      },
      'Impostazioni aggiornate',
    );
    if (ok) close();
  }

  const lobbyCard = () =>
    card(
      'pad stack',
      field(
        { label: 'Nome della lobby', for: 'set-name' },
        input({ id: 'set-name', value: f.name, onInput: (s) => (f.name = s), maxlength: 40 }),
      ),
      field(
        { label: 'Nome del dealer', for: 'set-dealer' },
        input({ id: 'set-dealer', value: f.dealerName, onInput: (s) => (f.dealerName = s), maxlength: 30 }),
      ),
      toggle({
        id: 'set-priv',
        label: 'Lobby privata',
        checked: f.isPrivate,
        onChange: (on) => (f.isPrivate = on),
      }),
      toggle({
        id: 'set-appr',
        label: 'Approvo io ogni ingresso',
        checked: f.isPrivate || f.requireApproval,
        onChange: (on) => (f.requireApproval = on),
        disabled: f.isPrivate,
      }),
    );

  return {
    open(v) {
      f = {
        name: v.tableName,
        dealerName: v.dealerName,
        config: v.config,
        isPrivate: v.isPrivate,
        requireApproval: v.requireApproval,
      };
      refresh();
    },
    view(v, roundActive) {
      if (!f) return null;
      const closed = isClosed(v);
      const starting = v.status === 'DRAFT' || v.status === 'WAITING';
      const editable = starting || (v.status === 'PAUSED' && !roundActive);
      const onChange = (c) => (f.config = c);
      return sheet(
        {
          title: 'Impostazioni della lobby',
          wide: true,
          onClose: close,
          footer: closed
            ? null
            : [
                button({ block: true, onclick: close }, 'Annulla'),
                button(
                  {
                    block: true,
                    variant: 'primary',
                    loading: actions.busy === 'save',
                    disabled: f.name.trim().length < 2,
                    onclick: () => save(v, editable),
                  },
                  'Salva',
                ),
              ],
        },
        h(
          'div',
          { class: 'stack' },
          closed ? null : lobbyCard(),
          editable
            ? v.gameType === 'POKER'
              ? pokerConfigForm(f.config, onChange, { lockedMode: !starting })
              : blackjackConfigForm(f.config, onChange)
            : [
                closed
                  ? null
                  : h(
                      'p',
                      { class: 'muted' },
                      'Le regole si modificano prima dell’avvio, oppure a tavolo sospeso tra una mano e l’altra.',
                    ),
                rulesList(v),
              ],
        ),
      );
    },
  };
}

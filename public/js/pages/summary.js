// Riepilogo finale della lobby: classifica, risultati, verifica contabile ed esportazioni.
import { GAME_LABELS, PARTICIPANT_STATUS_LABELS, SESSION_STATUS_LABELS } from '../../shared/index.js';
import { api } from '../api.js';
import { rulesList } from '../components/rules.js';
import { meta, shell } from '../components/shell.js';
import { cx, h, refresh } from '../dom.js';
import { chips, dateTime, signed, toneOf } from '../format.js';
import { icon } from '../icons.js';
import { go } from '../router.js';
import { abbr, badge, button, card, loadingLine, pair, fact } from '../ui.js';

const download = (href, label) =>
  h('a', { class: 'btn btn-secondary btn-md', href }, icon('download', 18), label);

function resultsTable(s) {
  const players = new Map(s.players.map((p) => [p.participantId, p]));
  const cell = (value, className) => h('td', { class: cx('num right', className) }, value);
  return card(
    null,
    h('h2', { class: 'section card-head' }, 'Classifica'),
    h(
      'div',
      // Raggiungibile con Tab: chi usa solo la tastiera deve poterla scorrere di lato
      { class: 'scroll-x', role: 'region', 'aria-label': 'Classifica, tabella scorrevole', tabindex: 0 },
      h(
        'table',
        { class: 'data wide' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { scope: 'col' }, abbr('#', 'Posizione')),
            h('th', { scope: 'col' }, 'Giocatore'),
            // Prima ciò che conta: sul telefono il resto si raggiunge scorrendo di lato
            ['Finale', 'Risultato', 'Ricevute', 'Ritirate', 'Puntate', 'Vinte', 'Perse', 'Mani vinte'].map((t) =>
              h('th', { scope: 'col', class: 'right' }, t),
            ),
          ),
        ),
        h(
          'tbody',
          null,
          s.ranking.map((r) => {
            const p = players.get(r.participantId);
            return h(
              'tr',
              { key: r.participantId },
              h('td', { class: 'num faint' }, r.position ?? r.rank),
              h(
                'th',
                { scope: 'row' },
                h('span', { class: 'medium' }, r.nickname),
                p.status !== 'ACTIVE'
                  ? h('span', { class: 'small faint' }, ` · ${PARTICIPANT_STATUS_LABELS[p.status]}`)
                  : null,
                r.prize ? [' ', badge('accent', `${chips(r.prize)} punti`)] : null,
              ),
              cell(chips(r.final), 'strong'),
              cell(signed(r.result), `strong ${toneOf(r.result)}`),
              [p.received, p.withdrawn, p.wagered, p.won, p.lost].map((n) => cell(chips(n))),
              cell(`${p.handsWon} su ${p.hands}`),
            );
          }),
        ),
      ),
    ),
  );
}

function summaryView(s) {
  const settled = s.totals.rounds.SETTLED ?? 0;
  const voided = Object.values(s.totals.rounds).reduce((a, n) => a + n, 0) - settled;
  const { ok, issues } = s.integrity;
  return [
    h(
      'dl',
      { class: 'facts' },
      fact('Giocatori', s.players.filter((p) => p.status !== 'REJECTED').length),
      fact('Mani giocate', settled, voided ? `${voided} ${voided === 1 ? 'annullata' : 'annullate'}` : null),
      fact('Fiches assegnate', chips(s.totals.issued)),
      s.totals.withdrawn ? fact('Fiches ritirate', chips(s.totals.withdrawn)) : null,
      fact('Saldi finali', chips(s.totals.inPlay)),
    ),
    // La contabilità si controlla sempre: se torna non c'è niente da dire
    ok
      ? null
      : card(
          'pad row top edge-loss',
          icon('shield', 20, 'loss'),
          h(
            'div',
            null,
            h('p', { class: 'strong' }, 'Anomalie contabili'),
            h('p', { class: 'muted' }, issues.map((i) => i.message).join(' · ')),
          ),
        ),
    h(
      'div',
      { class: 'summary-grid' },
      resultsTable(s),
      h(
        'div',
        { class: 'stack' },
        card(
          'pad',
          h('h2', { class: 'section' }, 'Scarica'),
          h(
            'div',
            { class: 'stack-sm mt-sm' },
            download(`/api/export/${s.session.id}/summary.pdf`, 'Riepilogo PDF'),
            download(`/api/export/${s.session.id}/results.csv`, 'Risultati CSV'),
            download(`/api/export/${s.session.id}/ledger.csv`, 'Movimenti CSV'),
          ),
        ),
        card(
          'pad',
          h('h2', { class: 'section' }, 'Lobby'),
          h(
            'dl',
            { class: 'divided' },
            pair('Codice', s.session.code),
            pair('Dealer', s.session.dealer),
            pair('Creata', dateTime(s.session.createdAt)),
            pair('Avviata', dateTime(s.session.startedAt)),
            pair('Conclusa', dateTime(s.session.closedAt)),
          ),
        ),
        card('pad', h('h2', { class: 'section' }, 'Regole'), rulesList(s.session)),
      ),
    ),
  ];
}

export function SummaryPage(id) {
  let s = null;
  let error = null;
  api(`/sessions/${id}/summary`)
    .then(
      (r) => (s = r),
      (e) =>
        (error =
          e.status === 401 || e.status === 403
            ? 'Il riepilogo è visibile solo dal dispositivo che ha creato la lobby.'
            : e.message),
    )
    .finally(refresh);

  return {
    title: 'Riepilogo',
    view: () =>
      shell(
        {
          back: ['/', 'Home'],
          title: s ? `Riepilogo · ${s.session.table}` : 'Riepilogo',
          info: s ? meta(GAME_LABELS[s.session.gameType], SESSION_STATUS_LABELS[s.session.status]) : null,
          actions: s
            ? [
                button({ variant: 'ghost', onclick: () => go(`/dealer/s/${id}`) }, 'Rivedi il tavolo'),
                button({ variant: 'primary', onclick: () => go('/crea') }, icon('plus', 18), 'Crea nuova lobby'),
              ]
            : null,
        },
        error
          ? card('pad-lg muted', error)
          : s
            ? h('div', { class: 'stack' }, summaryView(s))
            : loadingLine('Caricamento…'),
      ),
  };
}

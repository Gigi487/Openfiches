// Esportazioni di una lobby (CSV e PDF), riservate al suo dealer.
import { GAME_LABELS, TX_LABELS } from '../../shared/index.js';
import { requireLobbyDealer } from '../auth/auth.js';
import { db } from '../db.js';
import { createRouter } from '../lib/http.js';
import { createPdf } from '../lib/pdf.js';
import { obj, oneOf, opt, parse, queryDate, uuid } from '../lib/validation.js';
import { ledgerEntries } from '../realtime/views.js';
import { buildSummary } from '../stats/summary.js';
import { dealerSession, TX_TYPES } from './helpers.js';

export const exportRouter = createRouter(requireLobbyDealer);

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralizza formule nei fogli di calcolo e applica le virgolette
  const safe = /^[=+\-@\t]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function download(res, name, type, body) {
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(body, type);
}

function sendCsv(res, name, header, rows) {
  const text = [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
  download(res, name, 'text/csv; charset=utf-8', '\uFEFF' + text); // BOM: Excel riconosce UTF-8
}

const ledgerFilters = obj({
  participantId: opt(uuid),
  type: opt(oneOf(TX_TYPES)),
  from: opt(queryDate),
  to: opt(queryDate),
});

exportRouter.get('/:id/ledger.csv', async (req, res) => {
  const session = await dealerSession(req, req.params.id);
  const { participantId = null, type = null, from = null, to = null } = parse(ledgerFilters, req.query);
  const rows = await db.sql`
    SELECT t.id, t.seq, t.created_at, t.type::text AS type, t.amount, t.description, t.operation_id,
           o.reason, o.actor_name, o.reverses_id, p.nickname
    FROM ledger_transactions t
    JOIN ledger_operations o ON o.id = t.operation_id
    LEFT JOIN participants p ON p.id = t.participant_id
    WHERE t.session_id = ${session.id}
      AND (${participantId}::uuid IS NULL OR t.participant_id = ${participantId}::uuid)
      AND (${type}::text IS NULL OR t.type::text = ${type}::text)
      AND (${from}::timestamp IS NULL OR t.created_at >= ${from}::timestamp)
      AND (${to}::timestamp IS NULL OR t.created_at <= ${to}::timestamp)
    ORDER BY t.seq LIMIT 50000`;
  sendCsv(
    res,
    `movimenti-${session.code}.csv`,
    [
      'seq',
      'id',
      'data',
      'lobby',
      'codice',
      'gioco',
      'giocatore',
      'tipo',
      'importo',
      'descrizione',
      'motivo',
      'eseguita_da',
      'operazione',
      'storno_di',
    ],
    rows.map((t) => [
      t.seq,
      t.id,
      t.createdAt.toISOString(),
      session.name,
      session.code,
      GAME_LABELS[session.gameType],
      t.nickname,
      TX_LABELS[t.type],
      t.amount,
      t.description,
      t.reason,
      t.actorName,
      t.operationId,
      t.reversesId,
    ]),
  );
});

exportRouter.get('/:id/results.csv', async (req, res) => {
  const session = await dealerSession(req, req.params.id);
  const { players } = await buildSummary(db, session.id);
  sendCsv(
    res,
    `risultati-${session.code}.csv`,
    [
      'giocatore',
      'stato',
      'saldo_iniziale',
      'ricevute',
      'ritirate',
      'rettifiche',
      'trasferimenti',
      'puntate',
      'vinte',
      'perse',
      'netto_gioco',
      'mani',
      'saldo_finale',
      'posizione',
      'premio_virtuale',
    ],
    players.map((p) => [
      p.nickname,
      p.status,
      p.initial,
      p.received,
      p.withdrawn,
      p.adjustments,
      p.transfers,
      p.wagered,
      p.won,
      p.lost,
      p.net,
      p.hands,
      p.final,
      p.finishPosition,
      p.prize,
    ]),
  );
});

exportRouter.get('/:id/summary.pdf', async (req, res) => {
  const session = await dealerSession(req, req.params.id);
  const summary = session.summary ?? (await buildSummary(db, session.id));
  const ledger = await ledgerEntries(session.id, { limit: 500 });
  const when = (d) => new Date(d).toLocaleString('it-IT');
  const s = summary.session;
  const doc = createPdf({ title: `Riepilogo lobby ${s.code}` });

  doc.heading(`Riepilogo lobby ${s.code}`, 20);
  doc.text(`Lobby: ${s.table} · Gioco: ${GAME_LABELS[s.gameType]} · Dealer: ${s.dealer}`);
  doc.text(`Creata: ${when(s.createdAt)}${s.closedAt ? ` · Conclusa: ${when(s.closedAt)}` : ''}`);
  doc.text(`Fiches virtuali esclusivamente ludiche · Generato il ${when(new Date())}`);

  doc.heading('Classifica finale');
  for (const r of summary.ranking) {
    const place = r.position ? `${r.position}° · ` : `${r.rank}. `;
    const result = `${r.result >= 0 ? '+' : ''}${r.result}`;
    const prize = r.prize ? ` · premio virtuale ${r.prize} punti` : '';
    doc.text(`${place}${r.nickname} — saldo finale ${r.final}, risultato ${result}${prize}`);
  }

  doc.heading('Risultati individuali');
  doc.table(
    [
      ['Giocatore', 125],
      ['Iniz.', 45],
      ['Ricev.', 50],
      ['Ritir.', 45],
      ['Puntate', 55],
      ['Vinte', 50],
      ['Perse', 50],
      ['Mani', 35],
      ['Finale', 55],
    ],
    summary.players.map((p) => [
      p.nickname,
      p.initial,
      p.received,
      p.withdrawn,
      p.wagered,
      p.won,
      p.lost,
      p.hands,
      p.final,
    ]),
  );

  const t = summary.totals;
  doc.heading('Totali');
  doc.text(
    `Fiches emesse: ${t.issued} · Ritirate: ${t.withdrawn} · In gioco a fine lobby: ${t.inPlay} · Movimenti registrati: ${t.movements}`,
  );
  const { ok, issues } = summary.integrity;
  doc.text(`Controllo di integrità: ${ok ? 'superato' : `${issues.length} anomalie`}`);

  doc.newPage();
  doc.heading('Registro dei movimenti (ultimi 500)');
  for (const e of ledger.reverse()) {
    const reversed = e.status === 'REVERSED' ? ' (stornata)' : '';
    doc.text(
      `#${e.seq} ${when(e.createdAt)} · ${TX_LABELS[e.type]} ${e.amount} · ${e.nickname ?? '—'} · ${e.description}${reversed}`,
      8,
    );
  }
  download(res, `riepilogo-${session.code}.pdf`, 'application/pdf', doc.end());
});

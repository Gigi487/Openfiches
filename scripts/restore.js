// Ripristino da backup JSON. SOSTITUISCE tutti i dati del database indicato da DATABASE_URL.
// Uso: npm run restore -- <file> --yes
// Le righe vengono reinserite così come erano (trigger di sola aggiunta e di saldo disattivati per la sola
// durata del ripristino tramite session_replication_role), poi si esegue il controllo di integrità completo.
import { readFile } from 'node:fs/promises';
import { db } from '../server/db.js';
import { BACKUP_TABLES } from '../server/stats/backup.js';
import { checkAllIntegrity } from '../server/ledger/integrity.js';

const [file, flag] = process.argv.slice(2);
if (!file || flag !== '--yes') {
  console.error('Uso: npm run restore -- <file-backup.json> --yes   (sostituisce tutti i dati)');
  process.exit(1);
}
const data = JSON.parse(await readFile(file, 'utf8'));
if (data.format !== 'fiches-backup' || data.version !== 1) throw new Error('File di backup non riconosciuto');

await db.transaction(
  async (tx) => {
    await tx.raw(`SET LOCAL session_replication_role = replica`);
    await tx.raw(`TRUNCATE ${BACKUP_TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    for (const t of BACKUP_TABLES) {
      const rows = data.tables[t] ?? [];
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = JSON.stringify(rows.slice(i, i + 500));
        await tx.raw(`INSERT INTO "${t}" SELECT * FROM json_populate_recordset(NULL::"${t}", $1::json)`, [
          chunk,
        ]);
      }
    }
    // Riallinea le sequenze delle chiavi numeriche
    for (const [table, col] of [
      ['ledger_transactions', 'seq'],
      ['ledger_postings', 'id'],
      ['audit_logs', 'id'],
    ]) {
      await tx.raw(
        `SELECT setval(pg_get_serial_sequence('"${table}"', '${col}'), COALESCE((SELECT MAX("${col}") FROM "${table}"), 0) + 1, false)`,
      );
    }
  },
  { timeoutMs: 600_000 },
);
const integrity = await checkAllIntegrity();
console.log(`Ripristino completato. Sessioni: ${integrity.sessions}. Anomalie: ${integrity.issues.length}.`);
if (integrity.issues.length) console.table(integrity.issues);
await db.close();

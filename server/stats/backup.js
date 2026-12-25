// Backup logico in JSON di tutte le tabelle (portabile, verificabile). In produzione affiancare pg_dump.
import { db } from '../db.js';

export const BACKUP_TABLES = [
  'game_sessions',
  'participants',
  'auth_sessions',
  'dealer_grants',
  'accounts',
  'rounds',
  'ledger_operations',
  'ledger_transactions',
  'ledger_postings',
  'round_results',
  'idempotency_keys',
  'audit_logs',
];

export async function exportBackup() {
  const tables = {};
  await db.transaction(
    async (tx) => {
      for (const t of BACKUP_TABLES) {
        tables[t] = await tx
          .raw(`SELECT row_to_json(x) AS r FROM "${t}" x`)
          .then((rows) => rows.map((r) => r.r));
      }
    },
    { isolation: 'repeatable read', timeoutMs: 120_000 },
  );
  return { format: 'fiches-backup', version: 1, createdAt: new Date().toISOString(), tables };
}

// Applica in ordine i file di sql/ non ancora applicati, ognuno in una transazione.
// Uso: npm run db:migrate   (oppure migrate() dagli altri script)
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../server/config.js';
import { db } from '../server/db.js';

export async function migrate() {
  const dir = path.join(ROOT, 'sql');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied = await db.transaction(
    async (tx) => {
      await tx.raw('SELECT pg_advisory_xact_lock(727001)'); // un solo processo alla volta
      await tx.raw(
        'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)',
      );
      const done = new Set((await tx.raw('SELECT name FROM schema_migrations')).map((r) => r.name));
      const todo = files.filter((f) => !done.has(f));
      for (const name of todo) {
        await tx.raw(await readFile(path.join(dir, name), 'utf8'));
        await tx.raw('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      }
      return todo;
    },
    { timeoutMs: 120_000 },
  );
  return applied;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const applied = await migrate();
    console.log(applied.length ? `Applicati: ${applied.join(', ')}` : 'Database già aggiornato');
  } catch (e) {
    console.error('Aggiornamento del database non riuscito:', e.message || e.code);
    process.exitCode = 1;
  }
  await db.close();
}

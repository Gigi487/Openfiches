// Esegue tutti i test con node:test. Ogni file che usa il database ne ha uno proprio, copiato dallo schema
// aggiornato di fiches_test ed eliminato alla fine: i file girano in parallelo senza influenzarsi.
// Uso: npm test [-- percorso/del/file.test.js …]
import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NODE_ENV = 'test';
const { config, ROOT } = await import('../server/config.js');
const { db } = await import('../server/db.js');
const { migrate } = await import('./migrate.js');
const { default: pg } = await import('pg');

const base = new URL(config.databaseUrl).pathname.slice(1);
if (base !== 'fiches_test') {
  console.error('TEST_DATABASE_URL deve indicare il database fiches_test');
  process.exit(1);
}
const files = (
  process.argv.length > 2 ? process.argv.slice(2) : globSync('test/**/*.test.js', { cwd: ROOT })
).sort();
const databases = files
  .filter((f) => !f.includes('unit'))
  .map((f) => `${base}_${path.basename(f, '.test.js').replace(/-/g, '_')}`);

try {
  await migrate();
} catch (e) {
  console.error(`Database di test non raggiungibile (${e.message || e.code}). Avvialo con: npm run db:start`);
  process.exit(1);
}
await db.close(); // il database modello non deve avere connessioni aperte

async function admin(statements) {
  const url = new URL(config.databaseUrl);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  for (const s of statements) await client.query(s);
  await client.end();
}
const drop = databases.map((d) => `DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`);
await admin([...drop, ...databases.map((d) => `CREATE DATABASE "${d}" TEMPLATE "${base}"`)]);

const preload = pathToFileURL(path.join(ROOT, 'test/own-database.js')).href;
const child = spawn(
  process.execPath,
  ['--import', preload, '--test', '--test-concurrency=4', '--test-timeout=60000', ...files],
  { cwd: ROOT, stdio: 'inherit' },
);
child.on('exit', async (code) => {
  await admin(drop);
  process.exit(code ?? 1);
});

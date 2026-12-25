// Avvia un'istanza PostgreSQL locale (binari ufficiali distribuiti via npm) per lo sviluppo.
// In produzione usare un PostgreSQL gestito e impostare DATABASE_URL.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/config.js';

const port = Number(process.env.EMBEDDED_PG_PORT ?? 54330);
const dataDir = path.join(ROOT, '.pgdata');

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'fiches',
  password: 'fiches',
  port,
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  onLog: () => {},
});

if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
  console.log('Inizializzo il cluster PostgreSQL in', dataDir);
  await pg.initialise();
}
await pg.start();
for (const db of ['fiches', 'fiches_test']) {
  try {
    await pg.createDatabase(db);
    console.log(`Database "${db}" creato`);
  } catch {
    /* esiste già */
  }
}
console.log(`PostgreSQL pronto su localhost:${port} (Ctrl+C per fermarlo)`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  console.log('\nArresto PostgreSQL…');
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// Avviato da scripts/dev.js: segnala che è pronto e si ferma insieme a lui
process.send?.('pronto');
process.on('disconnect', stop);
setInterval(() => {}, 1 << 30);

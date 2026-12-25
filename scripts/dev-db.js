// Avvia un'istanza PostgreSQL locale (binari ufficiali distribuiti via npm) per lo sviluppo.
// In produzione usare un PostgreSQL gestito e impostare DATABASE_URL.
import EmbeddedPostgres from 'embedded-postgres';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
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

// Su Windows la libreria ferma PostgreSQL di forza (taskkill /f). Qui si usa pg_ctl, che chiude i file in ordine.
// Si sostituisce pg.stop perché con Ctrl+C lo chiama anche la libreria, oltre a questo script.
if (process.platform === 'win32') {
  const postgres = pg.process; // il processo postgres.exe avviato dalla libreria
  const pgCtl = path.join(path.dirname(postgres.spawnfile), 'pg_ctl.exe');
  const forceStop = pg.stop.bind(pg);
  const cleanStop = async () => {
    try {
      await promisify(execFile)(pgCtl, ['stop', '-D', dataDir, '-m', 'fast', '-w']);
    } catch (e) {
      if (postgres.exitCode !== null) return; // si era già chiuso da solo
      console.error('Chiusura regolare non riuscita, fermo PostgreSQL di forza:', e.message);
      await forceStop();
    }
  };
  let stopped = null;
  pg.stop = () => (stopped ??= cleanStop());
}

const client = pg.getPgClient();
await client.connect();
const { rows } = await client.query('SELECT datname FROM pg_database');
await client.end();
for (const db of ['fiches', 'fiches_test']) {
  if (rows.some((r) => r.datname === db)) continue;
  await pg.createDatabase(db);
  console.log(`Database "${db}" creato`);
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
// Avviato da scripts/dev.js: segnala che è pronto e si ferma insieme a lui, come se arrivasse un Ctrl+C.
// Se dev.js non c'è più, scrivere sul terminale dà errore: va ignorato, altrimenti la chiusura si interrompe.
process.send?.('pronto');
process.on('disconnect', () => process.emit('SIGINT'));
for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
setInterval(() => {}, 1 << 30);

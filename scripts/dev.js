// Avvio completo per lo sviluppo: database locale, aggiornamento dello schema e server che si riavvia a ogni modifica.
// Uso: npm run dev
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { config, ROOT } from '../server/config.js';

const LOCAL_PORT = Number(process.env.EMBEDDED_PG_PORT ?? 54330);
const database = new URL(config.databaseUrl || `postgresql://fiches:fiches@localhost:${LOCAL_PORT}/fiches`);

const node = (args, stdio = 'inherit') => spawn(process.execPath, args, { cwd: ROOT, stdio });
const exit = (child) => new Promise((resolve) => child.once('exit', resolve));

const answers = () =>
  new Promise((resolve) => {
    const socket = net.connect(Number(database.port || 5432), database.hostname);
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });

// Ctrl+C (SIGINT) e chiusura della finestra (SIGHUP) fermano il server da soli:
// qui basta restare vivi quanto serve per chiudere il database, in fondo al file.
process.on('SIGINT', () => {});
process.on('SIGHUP', () => {});

let localDb = null;
if (Number(database.port) === LOCAL_PORT && !(await answers())) {
  // windowsHide separa il database da questa finestra: altrimenti la X lo spegnerebbe di colpo.
  // Funziona solo se l'output passa da "pipe" e non da "inherit".
  localDb = spawn(process.execPath, ['scripts/dev-db.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  localDb.stdout.pipe(process.stdout);
  localDb.stderr.pipe(process.stderr);
  await Promise.race([new Promise((resolve) => localDb.once('message', resolve)), exit(localDb)]);
}

if ((await exit(node(['scripts/migrate.js']))) === 0)
  await exit(
    node([
      '--watch-path=server',
      '--watch-path=shared',
      '--watch-preserve-output',
      path.join('server', 'index.js'),
    ]),
  );

if (localDb?.connected) {
  localDb.disconnect(); // il database si ferma in modo pulito
  await exit(localDb);
}

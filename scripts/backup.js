// Backup logico JSON di tutte le tabelle. Uso: npm run backup -- [file]
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { db } from '../server/db.js';
import { exportBackup } from '../server/stats/backup.js';

const target =
  process.argv[2] ?? path.join('backups', `fiches-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await mkdir(path.dirname(path.resolve(target)), { recursive: true });
const data = await exportBackup();
await writeFile(target, JSON.stringify(data));
const rows = Object.values(data.tables).reduce((n, t) => n + t.length, 0);
console.log(`Backup scritto in ${target} (${rows} righe).`);
await db.close();

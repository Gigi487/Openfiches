// Solo sviluppo: svuota il database di sviluppo. Rifiuta di agire senza --yes.
import { db } from '../server/db.js';
import { BACKUP_TABLES } from '../server/stats/backup.js';

if (!process.argv.includes('--yes')) {
  console.error('Uso: npm run db:reset -- --yes   (cancella TUTTI i dati del database di sviluppo)');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') throw new Error('Reset non consentito in produzione');
await db.transaction(async (tx) => {
  await tx.raw(`SET LOCAL session_replication_role = replica`);
  await tx.raw(`TRUNCATE ${BACKUP_TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
});
await db.close();
console.log('Database svuotato');

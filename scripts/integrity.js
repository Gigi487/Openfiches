// Verifica l'integrità contabile di tutte le sessioni. Esce con codice 2 se trova anomalie.
import { db } from '../server/db.js';
import { checkAllIntegrity } from '../server/ledger/integrity.js';

const result = await checkAllIntegrity();
if (result.issues.length === 0) {
  console.log(`Integrità verificata: ${result.sessions} sessioni, nessuna anomalia.`);
} else {
  console.error(`${result.issues.length} anomalie su ${result.sessions} sessioni:`);
  console.table(result.issues);
  process.exitCode = 2;
}
await db.close();

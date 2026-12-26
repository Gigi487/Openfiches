import { createAppServer } from './app.js';
import { config } from './config.js';
import { db } from './db.js';
import { checkAllIntegrity } from './ledger/integrity.js';
import { attachRealtime, closeRealtime } from './realtime/hub.js';
import { restoreTimers } from './realtime/timers.js';
import { startMaintenance, stopMaintenance } from './sessions/maintenance.js';

try {
  const server = createAppServer();
  attachRealtime(server);
  // Ripristino dopo un riavvio: tutto lo stato è nel database, si ricreano solo i timer
  const restored = await restoreTimers();
  startMaintenance();
  const integrity = await checkAllIntegrity();
  if (integrity.issues.length)
    console.warn(
      `⚠ Controllo di integrità: ${integrity.issues.length} anomalie`,
      integrity.issues.slice(0, 5),
    );
  server.on('error', (e) => {
    console.error('Avvio fallito:', e.message);
    process.exit(1);
  });
  server.listen(config.port, '0.0.0.0', () => {
    console.log(
      `Fiches in ascolto su http://localhost:${config.port} e tutte le porte lan · lobby in corso ripristinate: ${restored}`,
    );
  });
  const shutdown = async () => {
    stopMaintenance();
    closeRealtime();
    server.close();
    server.closeAllConnections();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (e) {
  console.error('Avvio fallito:', e);
  process.exit(1);
}

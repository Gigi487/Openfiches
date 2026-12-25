import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Le variabili già presenti nell'ambiente hanno la precedenza sul file .env
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* nessun file .env: valgono le variabili d'ambiente */
}

function num(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Variabile ${name} non numerica`);
  return n;
}

const isTest = process.env.NODE_ENV === 'test';
const isProduction = process.env.NODE_ENV === 'production';

export const config = {
  port: num('PORT', 3000),
  databaseUrl: (isTest ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL) ?? '',
  /** Origini aggiuntive autorizzate al WebSocket (la stessa origine è sempre ammessa) */
  allowedOrigins: (process.env.APP_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  /** Durata dell'accesso dealer (rinnovata a ogni nuova lobby). Senza password è l'unico modo di gestirla: 30 giorni */
  dealerSessionHours: num('DEALER_SESSION_HOURS', 720),
  deviceSessionHours: num('DEVICE_SESSION_HOURS', 48),
  isTest,
  isProduction,
  /** Importo massimo per singola operazione (protezione da errori di battitura) */
  maxAmount: 100_000_000,
};

export const COOKIE_DEALER = 'fiches_dealer';
export const COOKIE_DEVICE = 'fiches_device';

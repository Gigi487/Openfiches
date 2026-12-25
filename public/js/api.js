// Client HTTP: il server è l'unica fonte di verità. Il client invia intenzioni, mai saldi.
import { uuid } from './format.js';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

const TIMEOUT = 10_000; // oltre, la rete si considera caduta: i pulsanti non restano bloccati per sempre

/** `key` è la chiave di idempotenza: la stessa intenzione inviata due volte produce un solo effetto. */
export async function api(path, { method, body, key } = {}) {
  method ??= body !== undefined ? 'POST' : 'GET';
  const headers = { 'X-Requested-With': 'fiches' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = key ?? uuid();
  let res;
  let text;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    text = await res.text();
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      method === 'GET'
        ? 'Connessione assente. Riprova tra poco.'
        : 'Connessione assente: non so se l’operazione è arrivata. Riprova: non verrà registrata due volte.',
    );
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* risposta senza JSON (es. un proxy): resta l'errore generico */
  }
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Errore imprevisto',
      e?.details,
    );
  }
  return data;
}

let unsure = null; // l'ultimo invio di cui non si conosce l'esito: { intent, key, at }

/**
 * Invio con un nuovo tentativo automatico in caso di rete instabile, riusando la stessa chiave:
 * se la prima richiesta era arrivata, il server restituisce la risposta già registrata (nessun doppio addebito).
 * Vale anche per chi, dopo l'errore di rete, ripreme lo stesso pulsante entro un minuto.
 */
export async function send(path, body = {}, method = 'POST') {
  const intent = JSON.stringify([method, path, body]);
  const again = unsure?.intent === intent && Date.now() - unsure.at < 60_000;
  const key = again ? unsure.key : uuid();
  unsure = null;
  try {
    return await api(path, { method, body, key });
  } catch (e) {
    if (e.code !== 'NETWORK') throw e;
  }
  await new Promise((r) => setTimeout(r, 700));
  try {
    return await api(path, { method, body, key });
  } catch (e) {
    if (e.code === 'NETWORK') unsure = { intent, key, at: Date.now() };
    throw e;
  }
}

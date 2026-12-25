// Validazione degli input. Uno schema è una funzione (valore, percorso) → valore pulito, che solleva
// un errore con un messaggio in italiano. Gli oggetti restituiscono solo i campi dichiarati.
import { AppError } from './errors.js';
import { config } from '../config.js';
import { LOBBY_CODE_RE } from '../../shared/index.js';

function invalid(path, message) {
  const where = path.length ? `${path.join('.')}: ` : '';
  throw new AppError('VALIDATION', where + message, [{ path, message }]);
}

export const parse = (schema, data) => schema(data, []);

export const any = (v) => v;

export const str =
  ({ trim = true, upper = false, min = 0, max = 10_000, re, tooShort, tooLong, bad } = {}) =>
  (v, path) => {
    if (typeof v !== 'string') invalid(path, v === undefined ? 'campo obbligatorio' : 'testo non valido');
    let s = trim ? v.trim() : v;
    if (upper) s = s.toUpperCase();
    if (s.length < min) invalid(path, tooShort ?? `almeno ${min} caratteri`);
    if (s.length > max) invalid(path, tooLong ?? `al massimo ${max} caratteri`);
    if (re && !re.test(s)) invalid(path, bad ?? 'formato non valido');
    return s;
  };

export const num =
  ({
    int = false,
    min = -Infinity,
    max = Infinity,
    above = -Infinity,
    type = 'numero non valido',
    notInt,
    low,
    high,
  } = {}) =>
  (v, path) => {
    if (typeof v !== 'number' || !Number.isFinite(v))
      invalid(path, v === undefined ? 'campo obbligatorio' : type);
    if (int && !Number.isSafeInteger(v)) invalid(path, notInt ?? 'serve un numero intero');
    if (v < min || v <= above)
      invalid(path, low ?? (v < min ? `il minimo è ${min}` : `deve essere maggiore di ${above}`));
    if (v > max) invalid(path, high ?? `il massimo è ${max}`);
    return v;
  };

export const int = (min, max, more = {}) => num({ int: true, min, max, ...more });

export const bool = (v, path) => (typeof v === 'boolean' ? v : invalid(path, 'valore vero/falso atteso'));

export const oneOf = (values) => (v, path) =>
  values.includes(v) ? v : invalid(path, `valore non ammesso (attesi: ${values.join(', ')})`);

export const list =
  (item, { min = 0, max = 1000, tooShort } = {}) =>
  (v, path) => {
    if (!Array.isArray(v)) invalid(path, 'elenco non valido');
    if (v.length < min) invalid(path, tooShort ?? `servono almeno ${min} elementi`);
    if (v.length > max) invalid(path, `al massimo ${max} elementi`);
    return v.map((x, i) => item(x, [...path, i]));
  };

const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export const obj = (fields, check) => (v, path) => {
  if (!isPlain(v)) invalid(path, 'dati non validi');
  const out = {};
  for (const k in fields) {
    const r = fields[k](Object.hasOwn(v, k) ? v[k] : undefined, [...path, k]);
    if (r !== undefined) out[k] = r;
  }
  // Controlli tra campi: `check` restituisce il messaggio d'errore, oppure niente
  const problem = check?.(out);
  if (problem) invalid(path, problem);
  return out;
};

/** Oggetto con chiavi libere */
export const dict =
  (item = any) =>
  (v, path) => {
    if (!isPlain(v)) invalid(path, 'dati non validi');
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, item(x, [...path, k])]));
  };

export const opt = (schema) => (v, path) => (v === undefined ? undefined : schema(v, path));
export const nullable = (schema) => (v, path) => (v === null ? null : schema(v, path));
export const def = (schema, fallback) => (v, path) => (v === undefined ? fallback : schema(v, path));

// I parametri di query sono sempre testo
export const queryInt = (min, max) => (v, path) => {
  const n = Number(v);
  if (typeof v !== 'string' || v === '') invalid(path, 'numero non valido');
  return int(min, max)(n, path);
};
export const queryDate = (v, path) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? invalid(path, 'data non valida') : d;
};

// ───────────────────────────── Campi ricorrenti ─────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const uuid = (v, path) => (isUuid(v) ? v.toLowerCase() : invalid(path, 'Identificativo non valido'));
export const amount = num({
  int: true,
  above: 0,
  max: config.maxAmount,
  type: 'Importo non valido',
  notInt: 'Le fiches sono intere',
  low: 'L’importo deve essere positivo',
  high: 'Importo troppo elevato',
});
export const reason = str({ min: 3, max: 300, tooShort: 'Indica il motivo (almeno 3 caratteri)' });
export const nickname = str({
  min: 2,
  max: 24,
  tooShort: 'Il nickname deve avere almeno 2 caratteri',
  tooLong: 'Massimo 24 caratteri',
  re: /^[\p{L}\p{N} ._'-]+$/u,
  bad: "Il nickname può contenere solo lettere, numeri, spazi e . _ ' -",
});
export const lobbyName = str({
  min: 2,
  max: 40,
  tooShort: 'Il nome della lobby deve avere almeno 2 caratteri',
  tooLong: 'Nome della lobby troppo lungo',
});
export const lobbyCode = str({
  upper: true,
  re: LOBBY_CODE_RE,
  bad: 'Il codice deve avere da 4 a 10 lettere o cifre, senza spazi',
});

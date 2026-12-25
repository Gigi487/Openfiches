// Accesso a PostgreSQL con il solo driver `pg`.
//
// Ogni tabella ha un piccolo accesso (find, one, insert, update, remove, count) che traduce i nomi
// camelCase in snake_case e usa sempre parametri: nessun valore finisce mai nel testo SQL.
// Per tutto il resto c'è db.sql`…`, un template che trasforma le interpolazioni in parametri.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { config } from './config.js';

// int8 e numeric arrivano come testo: qui stanno sempre sotto 2^53
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);
// Le colonne sono TIMESTAMP senza fuso e contengono sempre UTC
pg.types.setTypeParser(1114, (s) => new Date(s.replace(' ', 'T') + 'Z'));

const TABLES = {
  sessions: 'game_sessions',
  participants: 'participants',
  authSessions: 'auth_sessions',
  dealerGrants: 'dealer_grants',
  accounts: 'accounts',
  rounds: 'rounds',
  operations: 'ledger_operations',
  transactions: 'ledger_transactions',
  postings: 'ledger_postings',
  results: 'round_results',
  idempotency: 'idempotency_keys',
  audit: 'audit_logs',
};
/** Tabelle la cui chiave non è un UUID generato dall'applicazione */
const NO_UUID = new Set(['ledger_postings', 'idempotency_keys', 'audit_logs']);
const JSON_COLUMNS = new Set([
  'config',
  'denominations',
  'runtime',
  'summary',
  'state',
  'history',
  'details',
  'metadata',
  'response',
]);

const snakeCache = new Map();
function snake(name) {
  let s = snakeCache.get(name);
  if (!s) {
    if (!/^[a-zA-Z]+$/.test(name)) throw new Error(`Nome di colonna non valido: ${name}`);
    s = name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    snakeCache.set(name, s);
  }
  return s;
}
const camelCache = new Map();
function camel(name) {
  let c = camelCache.get(name);
  if (!c) camelCache.set(name, (c = name.replace(/_([a-z])/g, (_, x) => x.toUpperCase())));
  return c;
}
export function toCamel(row) {
  const out = {};
  for (const k in row) out[camel(k)] = row[k];
  return out;
}

function encode(column, v) {
  if (v === undefined) throw new Error(`Valore mancante per ${column}`);
  if (v === null) return null;
  if (JSON_COLUMNS.has(column)) return JSON.stringify(v);
  return v instanceof Date ? v.toISOString() : v;
}

const COMPARE = { lt: '<', lte: '<=', gte: '>=' };

/**
 * Condizioni in AND. Valori ammessi: scalare (=), null (IS NULL), array (= ANY), { not }, { lt, lte, gte }.
 * Un valore undefined è un errore, non una condizione ignorata.
 */
function whereSql(where, params) {
  const parts = [];
  const bind = (c, v) => `$${params.push(encode(c, v))}`;
  for (const key in where) {
    const c = snake(key);
    const v = where[key];
    if (v === null) parts.push(`${c} IS NULL`);
    else if (Array.isArray(v)) parts.push(`${c} = ANY($${params.push(v)})`);
    else if (typeof v === 'object' && !(v instanceof Date)) {
      for (const op in v) {
        if (op === 'not')
          parts.push(v.not === null ? `${c} IS NOT NULL` : `${c} IS DISTINCT FROM ${bind(c, v.not)}`);
        else if (COMPARE[op]) parts.push(`${c} ${COMPARE[op]} ${bind(c, v[op])}`);
        else throw new Error(`Confronto non ammesso: ${op}`);
      }
    } else parts.push(`${c} = ${bind(c, v)}`);
  }
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
}

/** order: 'seat' · '-number' (decrescente) · ['seat', 'joinedAt'] */
function orderSql(order) {
  if (!order) return '';
  const cols = [order].flat().map((o) => (o[0] === '-' ? `${snake(o.slice(1))} DESC` : snake(o)));
  return ` ORDER BY ${cols.join(', ')}`;
}

function tableAccess(query, table) {
  const find = async (where = {}, { order, limit } = {}) => {
    const params = [];
    let text = `SELECT * FROM ${table}${whereSql(where, params)}${orderSql(order)}`;
    if (limit) text += ` LIMIT $${params.push(limit)}`;
    return (await query(text, params)).rows.map(toCamel);
  };
  const insertMany = async (items) => {
    if (!items.length) return [];
    const rows = items.map((d) => (NO_UUID.has(table) ? d : { id: randomUUID(), ...d }));
    const keys = Object.keys(rows[0]);
    const params = [];
    const values = rows.map(
      (r) => `(${keys.map((k) => `$${params.push(encode(snake(k), r[k]))}`).join(', ')})`,
    );
    const text = `INSERT INTO ${table} (${keys.map(snake).join(', ')}) VALUES ${values.join(', ')} RETURNING *`;
    return (await query(text, params)).rows.map(toCamel);
  };
  return {
    find,
    insertMany,
    one: async (where, opts = {}) => (await find(where, { ...opts, limit: 1 }))[0] ?? null,
    insert: async (data) => (await insertMany([data]))[0],
    /** { inc: n } somma al valore attuale. Restituisce il numero di righe modificate. */
    update: async (where, data) => {
      const params = [];
      const set = Object.keys(data).map((k) => {
        const c = snake(k);
        const inc = data[k]?.inc;
        return typeof inc === 'number' && !JSON_COLUMNS.has(c)
          ? `${c} = ${c} + $${params.push(inc)}`
          : `${c} = $${params.push(encode(c, data[k]))}`;
      });
      if (!set.length) return 0;
      return (await query(`UPDATE ${table} SET ${set.join(', ')}${whereSql(where, params)}`, params))
        .rowCount;
    },
    remove: async (where) => {
      const params = [];
      const w = whereSql(where, params);
      if (!w) throw new Error('Cancellazione senza condizioni non ammessa');
      return (await query(`DELETE FROM ${table}${w}`, params)).rowCount;
    },
    count: async (where = {}) => {
      const params = [];
      return (await query(`SELECT COUNT(*) AS n FROM ${table}${whereSql(where, params)}`, params)).rows[0].n;
    },
  };
}

function connect(query) {
  const db = {
    /** SQL con testo fisso (script e amministrazione): mai comporre il testo con dati esterni */
    raw: async (text, params = []) => (await query(text, params)).rows,
    sql: async (strings, ...values) => {
      const text = strings.reduce((a, s, i) => a + s + (i < values.length ? `$${i + 1}` : ''), '');
      const params = values.map((v) => (v instanceof Date ? v.toISOString() : v));
      return (await query(text, params)).rows.map(toCamel);
    },
  };
  for (const name in TABLES) db[name] = tableAccess(query, TABLES[name]);
  return db;
}

const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  options: '-c timezone=UTC',
  max: 12,
  connectionTimeoutMillis: 15_000,
});
pool.on('error', (e) => console.error('Connessione al database interrotta:', e.message));

export const db = connect((text, params) => pool.query(text, params));

/** Esegue `fn` in una transazione: commit se termina, rollback completo se solleva un errore. */
db.transaction = async (fn, { isolation, timeoutMs = 30_000 } = {}) => {
  const client = await pool.connect();
  let broken;
  try {
    await client.query(isolation === 'repeatable read' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
    await client.query(`SELECT set_config('statement_timeout', $1, true)`, [String(timeoutMs)]);
    const result = await fn(connect((text, params) => client.query(text, params)));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((err) => (broken = err));
    throw e;
  } finally {
    client.release(broken);
  }
};
db.close = () => pool.end();

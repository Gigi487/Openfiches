/**
 * Coda per chiave: serializza i comandi di una stessa sessione all'interno del processo,
 * così le transazioni non si contendono il lock di riga occupando connessioni del pool.
 * La correttezza resta garantita dal lock `SELECT … FOR UPDATE` anche con più istanze.
 */
export class KeyedMutex {
  tails = new Map();

  async run(key, fn) {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((r) => (release = r));
    const tail = prev.then(() => gate);
    this.tails.set(key, tail);
    try {
      await prev.catch(() => {});
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

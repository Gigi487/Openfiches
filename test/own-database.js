// Caricato prima di ogni file di test (vedi scripts/test.js): ogni file usa un database proprio,
// così i file possono girare in parallelo senza pestarsi i piedi.
import path from 'node:path';

const file = path.basename(process.argv[1] ?? '', '.test.js');
if (process.env.TEST_DATABASE_URL && /^[a-z-]+$/.test(file) && process.argv[1].endsWith('.test.js'))
  process.env.TEST_DATABASE_URL += `_${file.replace(/-/g, '_')}`;

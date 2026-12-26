// File dell'interfaccia: serviti così come sono, senza compilazione.
//
// In sviluppo gli indirizzi sono quelli dei file (/js/main.js) e il browser controlla sempre se sono cambiati.
// In produzione (NODE_ENV=production) la pagina punta a /v/<versione>/js/main.js: il telefono conserva quei file
// e non li richiede più. Quando un file cambia, al riavvio del server cambia la versione e con essa gli indirizzi.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config, ROOT } from '../config.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');

/** Impronta di tutti i file dell'interfaccia: cambia se ne cambia anche uno solo. */
function filesVersion() {
  const hash = createHash('sha1');
  for (const dir of [PUBLIC, SHARED])
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true }))
      if (file.isFile()) hash.update(readFileSync(path.join(file.parentPath, file.name)));
  return hash.digest('hex').slice(0, 10);
}
const VERSION = config.isProduction ? filesVersion() : null;

async function read(base, relative) {
  const file = path.resolve(base, '.' + path.posix.normalize('/' + relative));
  // Mai fuori dalla cartella, né file nascosti o di tipo sconosciuto
  if (!file.startsWith(base + path.sep) || path.basename(file).startsWith('.') || !TYPES[path.extname(file)])
    return null;
  return readFile(file).then(
    (data) => ({ data, type: TYPES[path.extname(file)] }),
    () => null,
  );
}

/** Restituisce false se il percorso non corrisponde a niente da servire. */
export async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  // /v/<versione>/js/main.js → /js/main.js
  const [, version, file] = /^\/v\/(\w+)(\/.+)$/.exec(pathname) ?? [];
  if (file) pathname = file;
  let found = pathname.startsWith('/shared/')
    ? await read(SHARED, pathname.slice(8))
    : pathname === '/'
      ? null
      : await read(PUBLIC, pathname);
  if (!found) {
    // Le pagine dell'app (/gioca, /dealer/…) sono gestite nel browser: ricevono tutte index.html
    if (path.extname(pathname)) return false;
    found = await read(PUBLIC, 'index.html');
    if (!found) return false;
    if (VERSION)
      found.data = Buffer.from(
        found.data.toString().replace(/(href|src)="\/(?=js\/|css\/|favicon)/g, `$1="/v/${VERSION}/`),
      );
  } else if (version && version === VERSION) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(found.data, found.type);
    return true;
  }
  const etag = `"${createHash('sha1').update(found.data).digest('base64url')}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache'); // il browser conserva i file ma verifica sempre se sono cambiati
  if (req.header('if-none-match') === etag) res.status(304).end();
  else res.send(found.data, found.type);
  return true;
}

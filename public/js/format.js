const nf = new Intl.NumberFormat('it-IT', { useGrouping: 'always' });
export const chips = (n) => (n === null || n === undefined ? '—' : nf.format(n));
export const signed = (n) => (n > 0 ? `+${nf.format(n)}` : n < 0 ? `−${nf.format(-n)}` : '0');
/** Classe per colorare un risultato: verde se positivo, rosso se negativo */
export const toneOf = (n) => (n > 0 ? 'win' : n < 0 ? 'loss' : 'muted');

const dtf = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const tf = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const dateTime = (d) => (d ? dtf.format(new Date(d)) : '—');
export const time = (d) => tf.format(new Date(d));

export function countdown(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** Breve vibrazione come conferma tattile (solo dove supportata). */
export function haptic(pattern = 12) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* non supportato */
  }
}

/** crypto.randomUUID esiste solo in HTTPS o su localhost: in rete locale (http://192.168…) serve questa versione. */
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** Copia negli appunti anche fuori da HTTPS. Restituisce false se il browser non lo permette. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.className = 'sr-only';
    // Dentro la finestra aperta: fuori sarebbe inerte e non selezionabile
    const before = document.activeElement;
    ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    before?.focus({ preventScroll: true }); // il fuoco torna sul pulsante premuto
    return ok;
  }
}

/** Codice di una lobby mentre lo si scrive: solo lettere maiuscole e cifre. */
export const cleanCode = (s) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);

const SYSTEMS = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'computer Windows'],
  [/Macintosh/, 'Mac o iPad'], // l'iPad si presenta come un Mac
  [/Linux|CrOS/, 'computer'],
];
/** Nome leggibile del dispositivo, ricavato da ciò che il browser dichiara: aiuta a riconoscerlo, non è una prova */
export const deviceName = (userAgent) =>
  SYSTEMS.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1] ?? 'dispositivo sconosciuto';

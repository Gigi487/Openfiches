// QR code generato sul dispositivo (nessun servizio esterno), secondo ISO/IEC 18004.
// Solo ciò che serve a un indirizzo web: modalità byte, correzione M, versioni 1–10 (fino a 213 byte).
import { h } from '../dom.js';

// Per versione, livello M: [codici di correzione per blocco, [blocchi, byte di dati], …]
const BLOCKS = [
  null,
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
];
const ALIGN = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Aritmetica in GF(256) con polinomio 0x11D
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorCorrection(data, count) {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array(generator.length + 1).fill(0);
    generator.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= mul(g, EXP[i]);
    });
    generator = next;
  }
  const rest = [...data, ...new Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    if (lead) generator.forEach((g, j) => (rest[i + j] ^= mul(g, lead)));
  }
  return rest.slice(data.length);
}

function codewords(bytes, version) {
  const [ecCount, ...groups] = BLOCKS[version];
  const capacity = groups.reduce((a, [n, k]) => a + n * k, 0);
  const bits = [];
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(0b0100, 4); // modalità byte
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const blocks = [];
  let at = 0;
  for (const [n, k] of groups)
    for (let i = 0; i < n; i++) {
      const d = data.slice(at, (at += k));
      blocks.push({ d, e: errorCorrection(d, ecCount) });
    }
  const out = [];
  const longest = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ecCount; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Codice BCH per le informazioni di formato e di versione. */
function bch(value, polynomial, bits) {
  let v = value << bits;
  const degree = 31 - Math.clz32(polynomial);
  while (v && 31 - Math.clz32(v) >= degree) v ^= polynomial << (31 - Math.clz32(v) - degree);
  return (value << bits) | v;
}

function build(version, data, mask) {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (r, c, v) => {
    if (r >= 0 && c >= 0 && r < size && c < size) grid[r][c] = v ? 1 : 0;
  };
  for (const [r0, c0] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ])
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(r0 + r, c0 + c, ring !== 2 && ring !== 4);
      }
  const align = ALIGN[version];
  for (const r0 of align)
    for (const c0 of align) {
      if (grid[r0][c0] !== null) continue; // sopra i tre riquadri di posizione non va disegnato
      for (let r = -2; r <= 2; r++)
        for (let c = -2; c <= 2; c++) set(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const format = bch(mask, 0x537, 10) ^ 0x5412; // livello M = 00
  for (let i = 0; i < 15; i++) {
    const bit = (format >> i) & 1;
    set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, bit);
    set(8, i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, bit);
  }
  set(size - 8, 8, 1);
  if (version >= 7) {
    const info = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const bit = (info >> i) & 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), bit);
      set(size - 11 + (i % 3), Math.floor(i / 3), bit);
    }
  }
  let i = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--; // colonna dei segnali di sincronismo
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const c of [right, right - 1]) {
        if (grid[r][c] !== null) continue;
        const bit = i < data.length * 8 ? (data[i >> 3] >> (7 - (i & 7))) & 1 : 0;
        i++;
        grid[r][c] = bit ^ (MASKS[mask](r, c) ? 1 : 0);
      }
    }
  }
  return grid;
}

function penalty(grid) {
  const size = grid.length;
  let score = 0;
  for (const lines of [grid, grid[0].map((_, c) => grid.map((row) => row[c]))])
    for (const line of lines) {
      let run = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && line[i] === line[i - 1]) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      const text = line.join('');
      for (const p of ['10111010000', '00001011101'])
        for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + 1)) score += 40;
    }
  for (let r = 1; r < size; r++)
    for (let c = 1; c < size; c++) {
      const v = grid[r][c];
      if (v === grid[r - 1][c] && v === grid[r][c - 1] && v === grid[r - 1][c - 1]) score += 3;
    }
  const dark = grid.flat().reduce((a, b) => a + b, 0) / (size * size);
  return score + Math.floor(Math.abs(dark * 100 - 50) / 5) * 10;
}

/** Matrice di 0 e 1 del QR code. `mask` si indica solo nei test. */
export function qrMatrix(text, mask) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = BLOCKS.findIndex((b, v) => {
    if (!b) return false;
    const capacity = b.slice(1).reduce((a, [n, k]) => a + n * k, 0);
    return bytes.length * 8 + 4 + (v < 10 ? 8 : 16) <= capacity * 8;
  });
  if (version < 0) throw new Error('Testo troppo lungo per il QR code');
  const data = codewords(bytes, version);
  if (mask !== undefined) return build(version, data, mask);
  return MASKS.map((_, m) => build(version, data, m)).reduce((best, g) =>
    penalty(g) < penalty(best) ? g : best,
  );
}

export function qrCode(text, label) {
  const grid = qrMatrix(text);
  const size = grid.length + 8; // margine chiaro di 4 moduli
  let d = '';
  grid.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      let n = 1;
      while (row[c + n]) n++;
      d += `M${c + 4} ${r + 4}h${n}v1h${-n}z`;
      c += n;
    }
  });
  return h(
    'svg',
    {
      class: 'qr',
      viewBox: `0 0 ${size} ${size}`,
      role: 'img',
      'aria-label': label,
      'shape-rendering': 'crispEdges',
    },
    h('path', { d }),
  );
}

export const joinUrl = (code) => `${location.origin}/j/${code}`;

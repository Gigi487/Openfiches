// Generatore PDF essenziale: testo in Helvetica su pagine A4, titoli, tabelle, ritorno a capo e numeri di pagina.
// Usa i caratteri standard del formato (codifica WinAnsi), quindi non incorpora nessun font.
import { deflateSync } from 'node:zlib';

const PAGE = { width: 595.28, height: 841.89, margin: 40 };
const GREEN = '0.055 0.231 0.173';

// Larghezze di Helvetica in millesimi di corpo, da 32 (spazio) a 126 (~)
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556,
  556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278,
  500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469,
  556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
  278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
// Caratteri della fascia 0x80–0x9F di WinAnsi (gli altri coincidono con Latin-1)
const WIN_ANSI = {
  '€': 0x80,
  '‚': 0x82,
  '„': 0x84,
  '…': 0x85,
  '†': 0x86,
  '‰': 0x89,
  Š: 0x8a,
  Œ: 0x8c,
  Ž: 0x8e,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '™': 0x99,
  š: 0x9a,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};

/** Testo → byte WinAnsi. Lettere accentate non previste perdono l'accento; il resto diventa «?». */
function encode(text) {
  const out = [];
  for (const ch of String(text).normalize('NFC').replace(/\s/g, ' ').replace(/→/g, '>')) {
    const code = ch.codePointAt(0);
    if ((code >= 32 && code < 127) || (code > 160 && code < 256)) out.push(code);
    else if (WIN_ANSI[ch]) out.push(WIN_ANSI[ch]);
    else {
      const base = ch.normalize('NFD').charCodeAt(0);
      out.push(base >= 32 && base < 127 ? base : 63);
    }
  }
  return out;
}

const width = (bytes, size) => bytes.reduce((a, b) => a + (WIDTHS[b - 32] ?? 556), 0) * (size / 1000);
const literal = (bytes) =>
  '(' +
  bytes
    .map((b) =>
      b < 127 && b !== 40 && b !== 41 && b !== 92
        ? String.fromCharCode(b)
        : `\\${b.toString(8).padStart(3, '0')}`,
    )
    .join('') +
  ')';

/** Divide in righe che stanno nella larghezza; una parola più lunga della riga viene spezzata. */
function wrap(text, size, max) {
  const lines = [];
  let line = '';
  const fits = (s) => width(encode(s), size) <= max;
  for (let word of String(text).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    while (!fits(word)) {
      let n = word.length - 1;
      while (n > 1 && !fits(word.slice(0, n))) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

export function createPdf({ title }) {
  const pages = [];
  let y;
  const newPage = () => {
    pages.push([]);
    y = PAGE.margin;
  };
  const put = (text, x, top, size, { bold = false, color = '0 0 0' } = {}) =>
    pages
      .at(-1)
      .push(
        `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x.toFixed(2)} ${(PAGE.height - top - size).toFixed(2)} Td ${literal(encode(text))} Tj ET`,
      );
  const need = (h) => {
    if (y + h > PAGE.height - PAGE.margin - 14) newPage();
  };
  newPage();

  return {
    newPage,
    heading(text, size = 13) {
      if (y > PAGE.margin) y += 10;
      need(size * 1.4 + 24); // un titolo non resta mai da solo in fondo alla pagina
      put(text, PAGE.margin, y, size, { bold: true, color: GREEN });
      y += size * 1.4 + 2;
    },
    text(text, size = 10) {
      for (const line of wrap(text, size, PAGE.width - 2 * PAGE.margin)) {
        need(size * 1.35);
        put(line, PAGE.margin, y, size);
        y += size * 1.35;
      }
    },
    /** columns: [titolo, larghezza]; la prima colonna è testo, le altre sono numeri allineati a destra */
    table(columns, rows, size = 9) {
      const row = (cells, bold) => {
        need(size * 1.6);
        let x = PAGE.margin;
        cells.forEach((v, i) => {
          const w = columns[i][1];
          let text = String(v ?? '');
          while (text.length > 1 && width(encode(text), size) > w - 6) text = text.slice(0, -1);
          put(text, i ? x + w - 4 - width(encode(text), size) : x, y, size, { bold });
          x += w;
        });
        y += size * 1.6;
      };
      row(
        columns.map((c) => c[0]),
        true,
      );
      for (const r of rows) row(r, false);
    },
    end() {
      const objects = [];
      const add = (body) => objects.push(body); // restituisce il numero dell'oggetto
      const catalog = add('');
      const tree = add('');
      const fonts = ['Helvetica', 'Helvetica-Bold'].map((f) =>
        add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`),
      );
      const info = add(`<< /Title ${literal(encode(title))} /Producer (Fiches) >>`);
      const kids = pages.map((ops, i) => {
        const label = `${i + 1} / ${pages.length}`;
        const footer = `BT /F1 8 Tf 0.4 0.4 0.4 rg ${(PAGE.width - PAGE.margin - width(encode(label), 8)).toFixed(2)} 24 Td ${literal(encode(label))} Tj ET`;
        const data = deflateSync(Buffer.from([...ops, footer].join('\n'), 'latin1'));
        const content = add(
          Buffer.concat([
            Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`),
            data,
            Buffer.from('\nendstream'),
          ]),
        );
        return add(
          `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${content} 0 R ` +
            `/Resources << /Font << /F1 ${fonts[0]} 0 R /F2 ${fonts[1]} 0 R >> >> >>`,
        );
      });
      objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R /Lang (it-IT) >>`;
      objects[tree - 1] =
        `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`;

      const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
      let size = chunks[0].length;
      const push = (b) => {
        const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1');
        chunks.push(buf);
        size += buf.length;
      };
      const offsets = objects.map((body, i) => {
        const at = size;
        push(`${i + 1} 0 obj\n`);
        push(body);
        push('\nendobj\n');
        return at;
      });
      const xref = size;
      push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
      for (const o of offsets) push(`${String(o).padStart(10, '0')} 00000 n \n`);
      push(
        `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
      );
      return Buffer.concat(chunks);
    },
  };
}

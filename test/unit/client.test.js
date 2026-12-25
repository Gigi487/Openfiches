// Parti del client che si possono controllare senza browser: invii ripetuti e contrasti.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { send } from '../../public/js/api.js';
import { chip } from '../../public/js/components/chip.js';
import { DEFAULT_DENOMINATIONS } from '../../shared/index.js';

describe('Invii dal browser', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Rete finta: le prime `lost` risposte si perdono. Restituisce le chiavi ricevute dal server. */
  function network(lost) {
    const keys = [];
    globalThis.fetch = async (url, { headers }) => {
      keys.push(headers['Idempotency-Key']);
      if (lost-- > 0) throw new TypeError('rete caduta');
      return new Response('{}');
    };
    return keys;
  }

  it('ripremere dopo un errore di rete riusa la stessa chiave: nessuna doppia operazione', async () => {
    const keys = network(2);
    await assert.rejects(send('/credito', { amount: 100 }), { code: 'NETWORK' });
    await send('/credito', { amount: 100 });
    assert.equal(keys.length, 3);
    assert.equal(new Set(keys).size, 1);
  });

  it('un’operazione diversa, o ripetuta dopo una riuscita, ha una chiave nuova', async () => {
    const keys = network(2);
    await assert.rejects(send('/credito', { amount: 100 }), { code: 'NETWORK' });
    await send('/credito', { amount: 200 });
    await send('/credito', { amount: 100 });
    await send('/credito', { amount: 100 });
    assert.equal(new Set(keys).size, 4);
  });
});

describe('Contrasto dei colori (WCAG AA)', () => {
  const css = readFileSync(new URL('../../public/css/base.css', import.meta.url), 'utf8');
  const token = (name) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)[1];
  const luminance = (hex, shade = 1) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => (parseInt(hex.slice(i, i + 2), 16) * shade) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

  for (const back of ['base', 'raised', 'raised-2'])
    it(`testi e bordi dei campi su --${back}`, () => {
      for (const ink of ['ink', 'ink-2', 'ink-3', 'brass', 'win', 'loss', 'info', 'warn'])
        assert.ok(contrast(luminance(token(ink)), luminance(token(back))) >= 4.5, `--${ink} su --${back}`);
      assert.ok(contrast(luminance(token('field-line')), luminance(token(back))) >= 3, `bordo su --${back}`);
    });

  it('il valore si legge su ogni fiche', () => {
    for (const d of DEFAULT_DENOMINATIONS) {
      const text = chip(d).children.find((c) => c.tag === 'text');
      const ratio = contrast(luminance(text.props.fill), luminance(d.color, 0.86)); // il disco centrale è più scuro
      assert.ok(ratio >= 4.5, `${d.name}: ${ratio.toFixed(2)}`);
    }
  });
});

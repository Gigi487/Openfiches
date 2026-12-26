// Parti del client che si possono controllare senza browser: invii ripetuti, azioni del Poker,
// che cosa cambia tra telefono e PC, contrasti.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { send } from '../../public/js/api.js';
import { chip } from '../../public/js/components/chip.js';
import { DEFAULT_DENOMINATIONS, POKER_ACTION_LABELS } from '../../shared/index.js';

// Il minimo che le pagine chiedono al browser. `width` è la larghezza della finestra: decide tra telefono e PC.
let width = 390;
globalThis.addEventListener = () => {}; // ui.js ascolta la tastiera: qui non c'è una finestra
// Una pagina che accetta tutto e non disegna niente: serve alle notifiche ("Piatto assegnato")
const nothing = new Proxy(() => {}, {
  get(_, key) {
    if (key === Symbol.toPrimitive) return () => 0;
    return String(key).startsWith('$') ? undefined : nothing; // $leaving e simili sono i segni di dom.js: qui non ce ne sono
  },
  set: () => true,
  apply: () => nothing,
});
globalThis.document = new Proxy({ hidden: true, querySelector: () => null }, { get: (page, key) => page[key] ?? nothing });
globalThis.window = { theme: { choice: 'auto' } };
globalThis.location = { origin: 'http://192.168.1.20:3000', host: '192.168.1.20:3000', hostname: '192.168.1.20' };
globalThis.matchMedia = (rule) => ({
  get matches() {
    return width >= Number(/^\(min-width: (\d+)px\)$/.exec(rule)[1]);
  },
  addEventListener() {},
});
// Nel browser ../../shared/ è servito dal server: qui si porta alla cartella vera
const shared = JSON.stringify(new URL('../../shared/', import.meta.url).href);
const resolve = `export const resolve = (s, c, next) => next(s.replace(/^(\\.\\.\\/)+shared\\//, ${shared}), c);`;
register(`data:text/javascript,${encodeURIComponent(resolve)}`);

// Le viste sono semplici oggetti { tag, props, children }: si leggono senza disegnarle
const nodes = (x) => (Array.isArray(x) ? x.flatMap(nodes) : x?.children ? [x, ...nodes(x.children)] : []);
const text = (x) => (Array.isArray(x) ? x.map(text).join('') : typeof x === 'object' ? text(x?.children ?? '') : String(x ?? ''));
const dialog = (tree) => nodes(tree).find((n) => n.tag === 'dialog');
const withClass = (tree, name) => nodes(tree).find((n) => ` ${n.props?.class} `.includes(` ${name} `));
const buttons = (tree) => nodes(tree).filter((n) => n.tag === 'button').map((n) => text(n));
const filled = (tree) => nodes(tree).filter((n) => n.tag === 'button' && /btn-primary/.test(n.props.class)).map((n) => text(n));
const press = (tree, label) => {
  const b = nodes(tree).find((n) => n.tag === 'button' && text(n) === label);
  assert.ok(b, `manca il pulsante "${label}"`);
  assert.ok(!b.props.disabled, `"${label}" è spento`);
  return b.props.onclick();
};
const settled = () => new Promise((r) => setTimeout(r, 5));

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

describe('Azioni del giocatore di Poker', () => {
  const realFetch = globalThis.fetch;
  let createPokerPlayer;
  let sent;
  before(async () => {
    ({ createPokerPlayer } = await import('../../public/js/pages/player/poker.js'));
  });
  beforeEach(() => {
    sent = [];
    globalThis.fetch = async (url, { body }) => {
      sent.push(JSON.parse(body));
      return new Response('{}');
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Quello che il server manda al giocatore "io" quando sono possibili le azioni `allowed`. */
  const table = (allowed, isMyTurn = true) => ({
    me: { id: 'io' },
    poker: { allowed: isMyTurn ? allowed : [], isMyTurn, toCall: 0 },
    session: {
      config: { moveTimeSeconds: 60 },
      denominations: DEFAULT_DENOMINATIONS,
      poker: {
        status: 'ACTIVE',
        street: 'FLOP',
        handNumber: 1,
        smallBlind: 5,
        bigBlind: 10,
        potTotal: 100,
        pots: [],
        turnDeadline: null,
        toActParticipantId: isMyTurn ? 'io' : 'altro',
        seats: [
          { participantId: 'io', nickname: 'Anna', stack: 1000, roundBet: 0 },
          { participantId: 'altro', nickname: 'Bruno', stack: 1000, roundBet: 0 },
        ],
      },
    },
  });
  const FREE = [{ type: 'FOLD' }, { type: 'CHECK' }, { type: 'BET', min: 10, max: 1000 }, { type: 'ALL_IN', amount: 1000 }];
  const TO_CALL = [{ type: 'FOLD' }, { type: 'CALL', amount: 120 }, { type: 'RAISE', min: 240, max: 1000 }, { type: 'ALL_IN', amount: 1000 }];

  it('i pulsanti hanno le stesse parole dello storico e del dealer', () => {
    const words = (allowed) =>
      nodes(createPokerPlayer().view(table(allowed)))
        .filter((n) => n.tag === 'button')
        .map((n) => text(n));
    const { FOLD, CHECK, CALL, BET, RAISE } = POKER_ACTION_LABELS;
    assert.deepEqual(words(FREE), [FOLD, CHECK, BET]);
    assert.deepEqual(words(TO_CALL), [FOLD, `${CALL}120`, RAISE]);
  });

  it('con il check gratis il fold chiede conferma e propone il check', async () => {
    const player = createPokerPlayer();
    press(player.view(table(FREE)), 'Fold');
    await settled();
    assert.deepEqual(sent, [], 'il primo tocco non lascia la mano');
    press(dialog(player.view(table(FREE))), 'Check');
    await settled();
    assert.deepEqual(sent, [{ type: 'CHECK' }]);

    press(player.view(table(FREE)), 'Fold');
    press(dialog(player.view(table(FREE))), 'Fold');
    await settled();
    assert.deepEqual(sent.at(-1), { type: 'FOLD' });
  });

  it('davanti a una puntata il fold è immediato', async () => {
    const player = createPokerPlayer();
    press(player.view(table(TO_CALL)), 'Fold');
    await settled();
    assert.deepEqual(sent, [{ type: 'FOLD' }]);
  });

  it('il rilancio si può scrivere: fuori dai limiti il pulsante è spento e l’importo non cambia da solo', async () => {
    const player = createPokerPlayer();
    press(player.view(table(TO_CALL)), 'Raise');
    const write = (value) => {
      const field = nodes(dialog(player.view(table(TO_CALL)))).find((n) => n.props?.inputmode === 'numeric');
      field.props.oninput({ target: { value } });
      const open = dialog(player.view(table(TO_CALL)));
      const main = nodes(open).find((n) => n.tag === 'button' && /btn-primary/.test(n.props.class));
      const again = nodes(open).find((n) => n.props?.inputmode === 'numeric');
      return [again.props.draft, text(main), main.props.disabled, again.props['aria-invalid'] ?? null];
    };
    assert.deepEqual(write('24'), ['24', 'Minimo 240', true, null], 'sta ancora scrivendo: nessun errore');
    assert.deepEqual(write('239'), ['239', 'Minimo 240', true, 'true']);
    assert.deepEqual(write('1001'), ['1001', 'Massimo 1.000', true, 'true']);
    assert.deepEqual(write('1000'), ['1000', 'All-in 1.000', false, null]);
    assert.deepEqual(write('300'), ['300', 'Raise a 300', false, null]);
    press(dialog(player.view(table(TO_CALL))), 'Raise a 300');
    await settled();
    assert.deepEqual(sent, [{ type: 'RAISE', amount: 300 }]);
  });

  it('se il turno passa la finestra si chiude e non si riapre al turno dopo', () => {
    const player = createPokerPlayer();
    press(player.view(table(TO_CALL)), 'Raise');
    assert.ok(dialog(player.view(table(TO_CALL))));
    assert.equal(dialog(player.view(table(TO_CALL, false))), undefined);
    assert.equal(dialog(player.view(table(TO_CALL))), undefined);
  });
});

describe('Telefono e PC', () => {
  const realFetch = globalThis.fetch;
  const PHONE = 390;
  const PC = 1200;
  let Home, auth, createPokerControl, createBlackjackControl, entrance;
  let sent;
  before(async () => {
    ({ Home } = await import('../../public/js/pages/home.js'));
    ({ auth } = await import('../../public/js/auth.js'));
    ({ createPokerControl } = await import('../../public/js/pages/dealer/poker.js'));
    ({ createBlackjackControl } = await import('../../public/js/pages/dealer/blackjack.js'));
    ({ entrance } = await import('../../public/js/pages/dealer/entrance.js'));
  });
  beforeEach(() => {
    sent = [];
    globalThis.fetch = async (url, { body }) => {
      sent.push(JSON.parse(body));
      return new Response('{}');
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    width = PHONE;
    mock.timers.reset();
  });

  const names = { a: 'Anna', b: 'Bruno', c: 'Carla' };
  /** Showdown con un piatto principale per tre e un side pot per due. */
  const showdown = {
    id: 'lobby',
    status: 'RUNNING',
    denominations: DEFAULT_DENOMINATIONS,
    participants: Object.keys(names).map((id) => ({ id, status: 'ACTIVE', connected: true })),
    poker: {
      status: 'ACTIVE',
      street: 'SHOWDOWN',
      roundId: 'mano',
      handNumber: 1,
      potTotal: 600,
      pots: [
        { label: 'Piatto principale', amount: 300, eligible: ['a', 'b', 'c'] },
        { label: 'Side pot 1', amount: 300, eligible: ['b', 'c'] },
      ],
      refunds: [],
      seats: Object.entries(names).map(([participantId, nickname]) => ({ participantId, nickname, stack: 0, roundBet: 0, totalBet: 200, allIn: true })),
      log: [],
    },
  };

  it('showdown: su PC i vincitori si scelgono nel riquadro del tavolo, sul telefono sotto', async () => {
    for (const [size, inFelt] of [
      [PC, true],
      [PHONE, false],
    ]) {
      width = size;
      sent = [];
      const control = createPokerControl({});
      const draw = () => control.view(showdown);
      const inside = buttons(withClass(draw(), 'felt'));
      assert.equal(inside.includes('Conferma risultato'), inFelt, `${size}px`);
      assert.equal(inside.includes('Bruno'), inFelt, `${size}px`);
      assert.deepEqual(filled(draw()), ['Conferma risultato'], 'un solo pulsante pieno, una volta sola');
      assert.throws(() => press(draw(), 'Conferma risultato'), /spento/);
      press(draw(), 'Bruno');
      press(draw(), 'Stessi vincitori nei side pot');
      press(draw(), 'Conferma risultato');
      await settled();
      assert.deepEqual(sent, [{ pots: [{ winners: ['b'] }, { winners: ['b'] }] }], `${size}px`);
    }
  });

  it('Blackjack: chiuse le puntate si incassa o si paga, senza passaggi in mezzo', async () => {
    mock.timers.enable({ apis: ['Date'], now: 10_000 });
    const table = (phase) => ({
      id: 'lobby',
      status: 'RUNNING',
      config: { blackjackPayout: '3:2' },
      denominations: DEFAULT_DENOMINATIONS,
      participants: [{ id: 'a', nickname: 'Anna', status: 'ACTIVE', seat: 1, connected: true }],
      bjOutcomes: {},
      blackjack: { phase, roundNumber: 1, dealer: {}, hands: [{ id: 'm', participantId: 'a', nickname: 'Anna', bet: 100, status: 'ACTIVE' }] },
    });
    const control = createBlackjackControl({});
    const commands = (phase) => buttons(withClass(control.view(table(phase)), 'table-actions'));
    assert.deepEqual(commands('BETTING'), ['Chiudi le puntate']);
    assert.deepEqual(commands('PLAYING'), ['Incassa tutti', 'Paga tutti']);
    assert.deepEqual(commands('SETTLEMENT'), ['Incassa tutti', 'Paga tutti']);

    await settled();
    press(control.view(table('PLAYING')), 'Incassa tutti');
    await settled();
    assert.deepEqual(sent, [], 'il secondo clic di un doppio clic non incassa');
    mock.timers.tick(1000);
    press(control.view(table('PLAYING')), 'Incassa tutti');
    await settled();
    assert.deepEqual(sent, [{ outcome: 'LOSS' }]);
  });

  it('premendo il codice della lobby lo si copia', async () => {
    const copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => copied.push(t) } });
    const { copyCode } = await import('../../public/js/ui.js');
    mock.timers.enable({ apis: ['setTimeout'] });
    assert.equal(copyCode('TEXAS7').props['aria-label'], 'Copia il codice TEXAS7');
    await press(copyCode('TEXAS7'), 'TEXAS7');
    assert.deepEqual(copied, ['TEXAS7']);
    assert.ok(withClass(copyCode('TEXAS7'), 'win'), 'la spunta conferma');
    assert.ok(!withClass(copyCode('ALTRO1'), 'win'), 'ma solo sul codice copiato');
    mock.timers.tick(2000);
    assert.ok(!withClass(copyCode('TEXAS7'), 'win'), 'poi torna il simbolo della copia');
    delete navigator.clipboard;
  });

  describe('attesa dei giocatori', () => {
    const lobby = (participants, more) => ({
      status: 'WAITING',
      code: 'TEXAS7',
      config: { mode: 'CASH' },
      participants: participants.map(([nickname, total, status = 'ACTIVE']) => ({ id: nickname, nickname, status, balances: { total } })),
      ...more,
    });
    const see = (v) => text(entrance(v, { next: null, onCopy() {} }));

    it('mostra QR, indirizzo e codice da copiare: chi è seduto si legge già nell’elenco accanto', () => {
      const v = lobby([['Anna', 500], ['Bruno', 500], ['Carla', 0, 'PENDING']]);
      const page = entrance(v, { next: null, onCopy() {} });
      assert.match(text(page), /192\.168\.1\.20:3000.*TEXAS7/);
      assert.doesNotMatch(text(page), /Anna|Carla|Senza fiches|localhost/);
      assert.ok(withClass(page, 'qr'));
      assert.equal(text(withClass(page, 'code-btn')), 'TEXAS7');
    });

    it('dice chi non ha fiches, salvo nei tornei dove arrivano all’avvio', () => {
      assert.match(see(lobby([['Anna', 500], ['Bruno', 0]])), /Senza fiches: Bruno$/);
      const tournament = { config: { mode: 'TOURNAMENT', startingStack: 5000 } };
      assert.doesNotMatch(see(lobby([['Anna', 0]], tournament)), /Senza fiches/);
      assert.match(see(lobby([], { status: 'DRAFT' })), /ancora chiusa/);
    });

    it('avvisa se il QR porterebbe i telefoni a "localhost"', () => {
      const real = location.hostname;
      location.hostname = 'localhost';
      assert.match(see(lobby([])), /I telefoni non raggiungono/);
      location.hostname = real;
    });
  });

  it('home: su PC si propone di creare una lobby, sul telefono di entrare', () => {
    auth.loading = true; // così la pagina non chiede niente al server
    const home = Home();
    const at = (size, device) => {
      width = size;
      auth.device = device;
      return home.view();
    };
    assert.deepEqual(filled(at(PC, null)), ['Crea lobby']);
    assert.deepEqual(filled(at(PHONE, null)), ['Entra']);
    assert.deepEqual(filled(at(PC, { nickname: 'Anna' })), ['Torna al tavolo']);
    for (const size of [PC, PHONE])
      assert.equal(buttons(at(size, null)).filter((b) => b === 'Crea lobby').length, 1, `${size}px`);
    home.destroy();
  });

  it('le soglie in JavaScript sono le stesse del CSS', () => {
    const read = (f) => readFileSync(new URL(`../../public/${f}`, import.meta.url), 'utf8');
    const used = [...read('js/dom.js').matchAll(/media\('(\(min-width: \d+px\))'\)/g)].map((m) => m[1]);
    assert.equal(used.length, 2);
    for (const rule of used) assert.ok(read('css/pages.css').includes(`@media ${rule}`), rule);
  });
});

describe('Contrasto dei colori (WCAG AA)', () => {
  const css = readFileSync(new URL('../../public/css/base.css', import.meta.url), 'utf8');
  // I colori di un aspetto: dalla sua riga di apertura alla prima graffa chiusa
  const palette = (start) => {
    const block = css.slice(css.indexOf(start)).split('}')[0];
    return (name) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block)?.[1];
  };
  const felt = /--felt: (#[0-9a-f]{6});/.exec(css)[1];
  const feltDeep = /--felt-deep: (#[0-9a-f]{6});/.exec(css)[1];
  const luminance = (hex, shade = 1) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => (parseInt(hex.slice(i, i + 2), 16) * shade) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

  const themes = [
    ['Sera', palette('/* ── Sera'), ['base', 'raised', 'raised-2', 'raised-3']],
    ['Luce', palette('/* ── Luce'), ['base', 'raised', 'raised-2', 'raised-3']],
    ['Sul tavolo', palette('.felt {'), [felt, feltDeep]],
  ];
  for (const [name, token, backs] of themes)
    it(`${name}: testi, pulsanti e bordi dei campi`, () => {
      for (const back of backs) {
        const color = back.startsWith('#') ? back : token(back);
        // --raised-3 è il fondo di pulsanti ed etichette: niente campi né testi attenuati
        const inks = ['ink', 'ink-2', 'accent', 'win', 'loss', 'info', 'warn'];
        for (const ink of back === 'raised-3' ? inks : [...inks, 'ink-3'])
          assert.ok(contrast(luminance(token(ink)), luminance(color)) >= 4.5, `--${ink} su ${back}`);
        if (back !== 'raised-3')
          assert.ok(contrast(luminance(token('field-line')), luminance(color)) >= 3, `bordo su ${back}`);
      }
      assert.ok(contrast(luminance(token('action')), luminance(token('action-ink'))) >= 4.5, 'pulsante pieno');
    });

  it('tra Sera e Luce cambiano solo i colori, mai misure o posizioni', () => {
    const read = (f) => readFileSync(new URL(`../../public/css/${f}.css`, import.meta.url), 'utf8');
    const all = ['base', 'components', 'pages'].map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(all.split('data-theme').length - 1, 1, 'una sola regola può dipendere dall’aspetto');
    assert.doesNotMatch(all, /prefers-color-scheme/);
    const names = (start) => [...css.slice(css.indexOf(start)).split('}')[0].matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
    const luce = names('/* ── Luce');
    assert.deepEqual(luce, names('/* ── Sera'), 'gli stessi colori in entrambi');
    // Questi valori non devono mai decidere una misura
    const sizes = /(?:^|[;{])\s*(?:font|width|height|padding|margin|gap|inset|top|left|border-width)[\w-]*:[^;}]*var\(--([\w-]+)\)/g;
    for (const [rule, name] of all.matchAll(sizes)) assert.ok(!luce.includes(`--${name}`), rule);
  });

  it('il valore si legge su ogni fiche', () => {
    for (const d of DEFAULT_DENOMINATIONS) {
      const text = chip(d).children.find((c) => c.tag === 'text');
      const ratio = contrast(luminance(text.props.fill), luminance(d.color, 0.86)); // il disco centrale è più scuro
      assert.ok(ratio >= 4.5, `${d.name}: ${ratio.toFixed(2)}`);
    }
  });
});

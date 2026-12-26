# Fiches — gestione digitale delle fiches per Poker e Blackjack

Applicazione web completa per gestire le fiches di un tavolo da gioco: il dealer crea una **lobby** con un codice, i giocatori entrano dal telefono con il codice (o il QR code) e il proprio nome, e ogni movimento di fiches passa da un registro centrale a partita doppia, verificabile e non modificabile. Non esistono account né password.

Scritta in **HTML, CSS e JavaScript puri**, sia l'interfaccia sia il server: niente TypeScript, framework o compilazione. L'unica dipendenza in esecuzione è `pg`, il driver di PostgreSQL.

> Le fiches sono **crediti virtuali esclusivamente ludici**: non si acquistano, non si convertono e non si riscattano in denaro.

- **Dealer** (tablet o PC): crea la lobby scegliendo nome, gioco, regole e fiches; assegna fiches a uno o a tutti, conduce le mani di Poker (Texas Hold'em, Omaha, cash e torneo) e di Blackjack (incassa, push, paga), corregge e storna gli errori, esporta CSV e PDF.
- **Giocatore** (smartphone): entra con codice e nome, vede saldo e fiches, punta, agisce nel proprio turno, consulta storico e risultati. Gli aggiornamenti arrivano in tempo reale.
- **Un solo dealer**: la lobby si gestisce soltanto dal dispositivo che l'ha creata. Le carte restano al tavolo: l'app tiene i conti delle fiches.

Il server è l'unica fonte autorevole per saldi, puntate, piatti, vincite e stato delle partite. L'interfaccia mostra ciò che il server invia e non calcola mai un saldo.

## Requisiti

- Node.js 22.4 o superiore (sviluppato e provato con Node 24).
- PostgreSQL 14 o superiore. **In sviluppo non serve installarlo**: un PostgreSQL locale (pacchetto `embedded-postgres`) parte da solo sulla porta 54330.

## Installazione

Da questa cartella:

```powershell
npm install
```

```powershell
Copy-Item .env.example .env
```

Con un PostgreSQL già esistente basta impostare `DATABASE_URL` (e `TEST_DATABASE_URL` per i test) in `.env`.

## Avvio

Un solo comando avvia database locale, aggiornamento dello schema e server, che si riavvia a ogni modifica del codice:

```powershell
npm run dev
```

Apri **http://localhost:3000**. API, WebSocket e interfaccia stanno sulla stessa porta.

Al primo avvio il database è vuoto: crea una lobby dalla home.

Per provare dal telefono sulla stessa rete Wi-Fi, apri `http://<indirizzo-del-PC>:3000`. Il QR code della lobby punta all'indirizzo da cui il dealer ha aperto la pagina: perché funzioni dal telefono, anche il dealer deve aprire l'indirizzo di rete, non `localhost`.

### In produzione

```powershell
npm run db:migrate
```

```powershell
npm start
```

Non c'è nulla da compilare. Con `NODE_ENV=production` i telefoni conservano i file dell'interfaccia e non li richiedono a ogni visita: **dopo aver modificato un file in `public/` o `shared/` riavvia il server**, così gli indirizzi cambiano e tutti ricevono la versione nuova. In sviluppo (`npm run dev`) questo non succede: basta ricaricare la pagina.

Dietro HTTPS imposta `NODE_ENV=production`, `COOKIE_SECURE=true` e un PostgreSQL gestito in `DATABASE_URL`. Se un proxy cambia l'intestazione `Host`, indica l'origine pubblica in `APP_ORIGIN`.

## Come funziona una lobby

1. **Crea lobby** (dalla home): nome, gioco, regole (con preset pronti) e codice per i giocatori (proposto, modificabile). Il dispositivo che la crea ne è l'unico dealer.
2. **Entra** (dalla home, o con il QR code): i giocatori inseriscono codice e nome. Se il nome è già stato usato nella lobby, da chi è seduto o da chi è uscito, il nuovo dispositivo resta in attesa finché il dealer non lo autorizza: il nome da solo non dà accesso al saldo di nessuno.
3. **Avvia partita**: su PC, mentre si aspetta, lo schermo del dealer mostra in grande QR e codice e il pulsante per iniziare. Su telefono il QR si apre dall'icona in alto. Il codice, ovunque compaia, si copia premendolo.
4. **Fiches a tutti**: assegna lo stesso importo a tutti i giocatori in una volta. Per un giocatore solo c'è il pulsante *Fiches* accanto al suo nome.
5. Una lobby dimenticata si chiude da sola: dopo **30 minuti** senza attività se la partita è in corso (con un avviso 5 minuti prima), dopo **3 ore** se è sospesa o non è mai iniziata. Le puntate in corso vengono restituite.

> Il dealer è riconosciuto da un cookie che dura 30 giorni (`DEALER_SESSION_HOURS`). Se cancella i dati del browser o cambia dispositivo, **non può più gestire la lobby**: si chiuderà da sola per inattività.

### Una mano di Blackjack

1. Le puntate sono già aperte. Ogni giocatore punta dal telefono e può ritirare la puntata finché il dealer non preme **Chiudi le puntate**.
2. **Offri assicurazione?** Se il banco mostra un asso, il dealer la offre e i giocatori scelgono. Poi il dealer dice se ha Blackjack.
3. Il dealer serve le carte. **Carta** e **stai** si dicono a voce: il telefono serve solo a chi vuole raddoppiare, dividere o arrendersi, perché cambia la puntata.
4. Il dealer segna l'esito di ogni puntata, quando vuole: **Incassa**, **Push**, **Paga**, oppure **BJ 3:2** per un Blackjack naturale. **Paga tutti** e **Incassa tutti** valgono per chi non ha ancora un esito.
5. Con l'ultimo esito le fiches vengono pagate e le puntate si riaprono. Se c'è un errore: **Correggi**.

### Il tempo nel Poker

Ogni giocatore ha 60 secondi (modificabili tra le regole). Allo scadere il server fa check se è possibile, altrimenti fold.

### Più giocatori sullo stesso computer

Nello stesso browser il tavolo resta attivo in una scheda sola. Per simulare più giocatori usa finestre in incognito, browser diversi, oppure indirizzi diversi come `http://anna.localhost:3000` e `http://bruno.localhost:3000`.

## Test automatici

Con il database avviato (`npm run dev` oppure `npm run db:start`):

```powershell
npm test
```

I motori di gioco si provano anche da soli, senza database:

```powershell
npm run test:unit
```

La suite avvia il server vero e gli parla via HTTP e WebSocket. Ogni file usa un proprio database temporaneo, quindi i dati di sviluppo non vengono toccati. Stato attuale: **9 file, 155 test, tutti superati**.

| File | Cosa verifica |
|---|---|
| `test/unit/poker-engine.test.js` | turni, limiti di puntata e rilancio, side pot, piatti divisi, resti indivisibili, all-in corti |
| `test/unit/blackjack-engine.test.js` | fasi della mano, puntata ritirata, azioni consentite, split e resplit, double, assicurazione, resa, esiti uno per uno e per tutti, pagamenti 3:2, 6:5 e 1:1 |
| `test/unit/client.test.js` | nessuna doppia operazione ripremendo dopo un errore di rete, azioni del Poker sul telefono (conferma del fold, importo del rilancio), che cosa cambia tra telefono e PC (scelta dei vincitori, attesa dei giocatori, home), esiti del Blackjack subito dopo le puntate, copia del codice, contrasti dei colori e delle fiches |
| `test/integration/ledger.test.js` | assegnazione per denominazioni e a tutti, prelievi, rettifiche, trasferimenti, storni, doppio clic, richieste concorrenti, vincoli del database, integrità |
| `test/integration/poker.test.js` | side pot A 100 / B 250 / C 500, divisione percentuale, mano completa, annullamenti, abbandono, torneo con eliminazioni, rebuy, classifica e premi |
| `test/integration/blackjack.test.js` | puntate e ritiro, Blackjack naturale, assicurazione, split e double senza fiches sufficienti, pagamento e riapertura automatici, correzioni |
| `test/integration/sessions.test.js` | approvazione, lobby private, riconnessione e rientro senza duplicati, cambio dispositivo, sospensione, chiusura durante una mano e per inattività, pulizia delle chiavi, archiviazione, export |
| `test/integration/permissions.test.js` | gestione solo dal dispositivo che ha creato la lobby, codici unici, anti-CSRF, isolamento tra lobby |
| `test/e2e/realtime.test.js` | sei giocatori connessi via WebSocket con puntate simultanee, disconnessioni e riconnessioni; timer dopo un riavvio; connessioni non autorizzate |

## Manutenzione dei dati

| Comando | Cosa fa |
|---|---|
| `npm run integrity` | verifica partita doppia, saldi e vincoli su tutte le lobby |
| `npm run backup` | backup JSON di tutte le tabelle in `backups/` |
| `npm run restore -- <file> --yes` | **sostituisce tutti i dati** con quelli del backup, poi verifica l'integrità |
| `npm run db:reset -- --yes` | solo sviluppo: **svuota il database** |

Prima di un ripristino ferma il server. Un backup fatto con una versione precedente si ripristina, ma conviene chiudere le lobby in corso prima di crearlo. Per la produzione si consiglia in aggiunta `pg_dump` pianificato.

Le lobby della versione React + TypeScript non si possono portare qui: si gestivano con la password, che in questa versione non esiste più.

## Struttura del progetto

```
VANILLA/
├── package.json         comandi e l'unica dipendenza in esecuzione (pg)
├── .env.example         configurazione
├── public/              interfaccia, servita così com'è
│   ├── index.html
│   ├── css/             base (colori dei due aspetti, carattere), componenti, pagine
│   └── js/
│       ├── dom.js       h() e patch(): disegno e aggiornamento della pagina
│       ├── theme.js     aspetto Sera o Luce
│       ├── ui.js        pulsanti, campi, pannelli, avvisi
│       ├── api.js, auth.js, realtime.js, router.js
│       ├── accessibility.js  fuoco e annunci per tastiera e lettori di schermo
│       ├── one-tab.js    una sola scheda attiva per giocatore
│       ├── components/  fiches SVG, QR code, configurazione, registro
│       └── pages/       home, ingresso, crea lobby, player/, dealer/, riepilogo
├── server/
│   ├── index.js, app.js avvio, sicurezza comune, errori
│   ├── db.js            accesso a PostgreSQL e transazioni
│   ├── lib/             HTTP, WebSocket, validazione, PDF, hash
│   ├── auth/            accessi dei dispositivi: dealer di una lobby, giocatore seduto
│   ├── ledger/          registro a partita doppia e controlli d'integrità
│   ├── sessions/        lobby: ciclo di vita, ingresso, comandi atomici, pulizie periodiche
│   ├── poker/           motore puro, servizio, torneo
│   ├── blackjack/       motore puro, servizio
│   ├── realtime/        viste, invio in tempo reale, timer
│   ├── stats/           riepilogo, backup
│   └── routes/          API REST
├── shared/index.js      etichette, valori predefiniti e preset, usati da server e browser
├── sql/                 schema del database: tabelle, vincoli, trigger del registro
├── scripts/             avvio, database locale, backup, ripristino, integrità, test
├── test/                unit, integrazione, end-to-end
└── docs/
```

## Documentazione

- [docs/API.md](docs/API.md): endpoint REST, payload, errori e protocollo WebSocket.
- [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md): checklist WCAG 2.2 AA, scelte e regole per chi modifica il codice.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architettura, schema del database, funzionamento del registro, stati di lobby e mani, ambiguità risolte, casi limite e scelte di design.

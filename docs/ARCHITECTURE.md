# Architettura

Principio guida: **la correttezza contabile delle fiches viene prima di ogni altra funzionalità**. Ogni scelta qui sotto discende da questo: un registro a partita doppia verificato anche dal database, comandi atomici e serializzati, un backend unica fonte di verità e interfacce che mostrano soltanto ciò che il server ha confermato.

## Vista d'insieme

```
 Telefono giocatore          Tablet / PC dealer          altri telefoni
 moduli ES nel browser       moduli ES nel browser       moduli ES nel browser
        │  REST: comandi + idempotenza  │  WebSocket: viste complete  │
        └───────────────┬───────────────┴──────────────┬──────────────┘
                        ▼                              ▲
   ┌──────────────────────────── Node.js (node:http) ────────────────────────────┐
   │ accesso per lobby (cookie httpOnly) · anti-CSRF · rate limit · validazione   │
   │                                                                              │
   │ routes ─► runCommand(lobby) ─► servizi di dominio ─► ledger.postOperation    │
   │            mutex per lobby      poker/service         partita doppia         │
   │            transazione          blackjack/service     storni                 │
   │            SELECT … FOR UPDATE  sessions/service                             │
   │            idempotenza             ▲ effetti                                 │
   │                                 motori puri (poker/engine, blackjack/engine) │
   │                                                                              │
   │ dopo il commit ─► realtime: viste del dealer e dei giocatori ─► WebSocket    │
   └──────────────────────────────────────┬───────────────────────────────────────┘
                                          ▼
          PostgreSQL: vincoli, trigger di sola aggiunta, saldi aggiornati da trigger
```

- **Motori di gioco puri** (`server/poker/engine.js`, `server/blackjack/engine.js`): funzioni deterministiche senza I/O che ricevono uno stato e un'azione, validano e restituiscono il nuovo stato più gli **effetti contabili** (blocca X fiches a Y, rimborsa, paga). Sono testati da soli (46 test unitari).
- **Servizi**: traducono gli effetti in movimenti del registro, salvano lo stato della mano, preparano le notifiche.
- **`shared/index.js`**: etichette in italiano, valori predefiniti e preset. È un modulo ES: lo importano sia il server sia il browser.
- **Interfaccia**: non contiene logica di gioco né calcoli di saldo. Invia comandi e mostra le viste che riceve. Anche le azioni consentite (pulsanti attivi, importo per vedere, minimo di rilancio) arrivano calcolate dal server.

## Senza framework: cosa c'è al loro posto

L'unica dipendenza in esecuzione è `pg`, il driver di PostgreSQL. `embedded-postgres` serve solo a sviluppo e test. Non c'è una fase di compilazione: i file che si scrivono sono quelli che girano.

| Compito | Dove | Note |
|---|---|---|
| Rotte, JSON, cookie, limiti di frequenza | `server/lib/http.js` | sopra `node:http`; le guardie di accesso girano prima di leggere il corpo |
| WebSocket | `server/lib/websocket.js` | RFC 6455: frammentazione, ping/pong, chiusura ordinata, limite di 16 KB per messaggio in arrivo, chiusura di chi non risponde o non legge |
| Accesso ai dati | `server/db.js` | SQL con parametri (`db.sql` come template), transazioni, poche funzioni per tabella |
| Validazione | `server/lib/validation.js` | uno schema è una funzione che restituisce il valore pulito o solleva un errore in italiano; i campi non dichiarati vengono scartati |
| PDF | `server/lib/pdf.js` | testo, tabelle e pagine con i font standard del formato |
| Migrazioni | `scripts/migrate.js` + `sql/` | file SQL applicati in ordine, ciascuno una volta sola |
| Disegno dell'interfaccia | `public/js/dom.js` | `h()` descrive la schermata, `patch()` modifica solo ciò che è cambiato: restano al loro posto fuoco, testo in scrittura, scorrimento e finestre aperte |
| Componenti | `public/js/ui.js` | pulsanti, campi, `<dialog>` nativo per i pannelli, avvisi |
| Navigazione | `public/js/router.js` | History API |
| Fuoco e annunci | `public/js/accessibility.js` | dove va il fuoco quando un comando sparisce, cosa leggono i lettori di schermo |
| Una scheda sola | `public/js/one-tab.js` | `BroadcastChannel`: l'ultima scheda aperta su `/gioca` ferma le altre dello stesso browser |
| File dell'interfaccia | `server/lib/static.js` | in produzione indirizzi con versione (`/v/<impronta>/…`) che il browser conserva; in sviluppo indirizzi semplici, sempre ricontrollati |
| Pulizie periodiche | `server/sessions/maintenance.js` | chiude le lobby dimenticate; cancella le chiavi di idempotenza più vecchie di 2 giorni |
| Tempo reale | `public/js/realtime.js` | una connessione, riconnessione automatica, controllo del battito |
| QR code | `public/js/components/qr.js` | generato nel browser, nessun servizio esterno |
| Stile | `public/css/` | proprietà personalizzate per i colori; `base`, `components`, `pages` |
| Test | `node:test`, `test/kit.js` | piccolo client HTTP e WebSocket contro il server vero |

## Esecuzione di un comando

Ogni operazione che tocca una sessione passa da `runCommand` (`server/sessions/command.js`):

1. **Mutex per sessione** nel processo: i comandi della stessa sessione vengono eseguiti uno alla volta, nell'ordine di arrivo. Sessioni diverse procedono in parallelo.
2. **Transazione PostgreSQL** che contiene tutto il comando.
3. **Chiave di idempotenza** (header `Idempotency-Key`), inserita nella stessa transazione con `ON CONFLICT DO NOTHING`. Se esiste già, si restituisce la risposta salvata e non si scrive nulla: un doppio clic o un ritentativo dopo una caduta di rete non duplicano movimenti.
4. **`SELECT … FOR UPDATE` sulla riga della sessione**: anche con più istanze del server, due comandi sulla stessa sessione non si sovrappongono.
5. Verifica di permessi e stato, esecuzione del dominio, scrittura nel registro.
6. **Dopo il commit**, e solo allora: pubblicazione delle viste aggiornate, notifiche, riprogrammazione dei timer. Un comando fallito non lascia tracce e non notifica nulla.

## Registro delle fiches

### Conti

Ogni sessione ha, per ogni giocatore, due conti, più due conti di sessione:

| Conto | Significato | Vincolo |
|---|---|---|
| `AVAILABLE(p)` | fiches utilizzabili dal giocatore | mai negativo (CHECK nel database) |
| `LOCKED(p)` | fiches impegnate in puntate in corso | mai negativo |
| `BANK` | cassa del tavolo: controparte di assegnazioni, ritiri e pagamenti del banco nel Blackjack | può essere negativo: −BANK = fiches emesse nette |
| `POT` | piatto del poker durante la mano | mai negativo, zero a mano chiusa |

**Saldo totale = disponibile + impegnato.** Il saldo disponibile non può scendere sotto zero: lo impedisce il codice (errore `INSUFFICIENT_FUNDS`) e, come seconda barriera, un vincolo del database.

### Operazioni, transazioni, posting

- **`ledger_operations`**: un gesto (un'assegnazione, una puntata, il pagamento di una mano). Contiene lobby, autore (ruolo e nome: il dealer scelto alla creazione, il giocatore o "Sistema"), mano, descrizione, motivo e, per uno storno, `reverses_id`.
- **`ledger_transactions`**: i movimenti visibili, uno per giocatore coinvolto. Contengono un id univoco, un numero progressivo globale (`seq`), tipo, importo, giocatore, autore, mano, descrizione, metadati e data e ora.
- **`ledger_postings`**: le righe a partita doppia. Ogni transazione ha posting la cui somma è **zero**.

Esempio: una puntata di 100 è una transazione `LOCK` con posting AVAILABLE(p) −100 e LOCKED(p) +100. Una vincita a Blackjack di 100 su 100 è una transazione `WIN` con LOCKED(p) −100, AVAILABLE(p) +200 e BANK −100.

### Tipi di movimento

| Requisito | Tipo | Effetto |
|---|---|---|
| Credito | `CREDIT` | BANK → AVAILABLE: assegnazione, bonus, rebuy, add-on, premi del torneo |
| Debito | `DEBIT` | AVAILABLE → BANK: ritiro di fiches |
| Blocco | `LOCK` | AVAILABLE → LOCKED: puntata, bui, raddoppio, assicurazione |
| Rimborso | `REFUND` | LOCKED → AVAILABLE: puntata non contestata, mano annullata, pareggio |
| Vincita | `WIN` | puntata restituita più guadagno |
| (perdita) | `LOSS` | la puntata impegnata va al piatto o al banco |
| Rettifica | `ADJUSTMENT` | correzione manuale ± con motivo obbligatorio |
| Trasferimento interno | `TRANSFER` | da un giocatore a un altro, solo dal dealer e con motivo |
| (storno) | `REVERSAL` | operazione opposta a una precedente |

**Stato di un movimento**: un movimento registrato è definitivo. Se viene stornato, la vista lo mostra come `REVERSED` e collega l'operazione di storno. Lo stato è ricavato dal registro, non scritto sulla riga: le righe non cambiano mai.

### Garanzie nel database

Il database fa rispettare le regole anche contro bug del codice o scritture manuali (`sql/001_schema.sql`):

- **Sola aggiunta**: trigger `BEFORE UPDATE OR DELETE` su operazioni, transazioni, posting e registro attività. Qualunque modifica o cancellazione viene rifiutata.
- **Saldi aggiornati solo da trigger**: ogni posting inserito aggiorna il saldo del proprio conto. L'applicazione non scrive mai un saldo.
- **Partita doppia**: un trigger differito a fine transazione verifica che i posting di ogni transazione sommino a zero. Una transazione sbilanciata fa fallire l'intero commit.
- **CHECK**: saldi non negativi (tranne BANK), importi positivi, posting diversi da zero, coerenza tra tipo di conto e giocatore, posting e conto della stessa sessione.
- **Uno storno per operazione**: `reverses_id` è univoco.

### Correzioni e storni

Nessun movimento si modifica: si corregge aggiungendo.

- **Storno** di un'operazione manuale (assegnazione, ritiro, rettifica, trasferimento): nuova operazione con tutti i posting invertiti e un motivo obbligatorio. Viene rifiutato se le fiches nel frattempo sono state spese o impegnate, perché il saldo diventerebbe negativo: in quel caso il dealer usa una rettifica.
- **Annulla ultima azione** (poker e Blackjack): storno delle sole operazioni di quell'azione e ripristino dello stato precedente della mano.
- **Annulla mano** in corso: rimborso di tutte le puntate.
- **Annulla esito** di una mano conclusa: storno del pagamento. La mano torna da confermare e il dealer può assegnarla di nuovo.

### Controlli d'integrità

`server/ledger/integrity.js`, eseguibile con `npm run integrity`, interrogabile dal dealer per la propria lobby e automatico nel riepilogo finale:

| Controllo | Verifica |
|---|---|
| `DOUBLE_ENTRY` | ogni transazione somma a zero |
| `PROJECTION` | ogni saldo coincide con la somma dei suoi posting |
| `NEGATIVE` | nessun conto vincolato è negativo |
| `CLOSED_SYSTEM` | la somma di tutti i conti della sessione è zero (nessuna fiche nasce o sparisce) |
| `POT` | il piatto è vuoto quando non c'è una mano in corso |
| `LOCKED` | le fiches impegnate corrispondono alle puntate delle mani aperte |
| `REVERSAL` | ogni storno è l'esatto opposto dell'operazione stornata |
| `EMPTY_TX` | nessuna transazione senza posting |

## Schema del database

Definito in `sql/001_schema.sql` e aggiornato da `sql/002_dealer_unico_e_blackjack_senza_carte.sql`. Le tabelle principali:

| Tabella | Contenuto |
|---|---|
| `auth_sessions` | accessi dei dispositivi: tipo (`DEALER` o `DEVICE`), hash del token, scadenza, stato (`ACTIVE`, `PENDING`, `REVOKED`), user agent, ultimo contatto |
| `dealer_grants` | quali lobby gestisce ogni accesso `DEALER` (coppia univoca accesso + lobby). Nasce solo con la creazione della lobby. |
| `game_sessions` | la lobby: codice univoco, nome, nome del dealer, gioco, stato, configurazione e denominazioni congelate, accesso (privata, approvazione), stato di runtime (timer, livello dei bui), ultima attività, date |
| `participants` | giocatori seduti: nickname (univoco per lobby, senza distinzione di maiuscole), posto, stato, posizione finale nel torneo |
| `accounts` | conti del registro (vedi sopra) |
| `ledger_operations`, `ledger_transactions`, `ledger_postings` | registro (vedi sopra) |
| `rounds` | mani di poker e Blackjack: numero, stato (`ACTIVE`, `SETTLED`, `VOIDED`), stato completo del motore in JSON, operazione di pagamento |
| `round_results` | risultato per giocatore e mano: puntato, restituito, esito; base di riepiloghi e classifica della lobby |
| `idempotency_keys` | chiavi usate negli ultimi 2 giorni, con la risposta da restituire ai duplicati |
| `audit_logs` | registro attività in sola aggiunta: cambi di stato, approvazioni, gesti del dealer |

Non ci sono utenti, tavoli, preset o impostazioni globali: regole e fiches si scelgono alla creazione della lobby (con i preset pronti di `shared/index.js`, più quelli salvati sul dispositivo del dealer).

## Stati

### Lobby

Nel codice e nel database la lobby si chiama *sessione* (`game_sessions`). Viene creata già aperta (`WAITING`), a meno che il dealer non scelga di aprirla più tardi (`DRAFT`).

```
DRAFT ──open──► WAITING ──start──► RUNNING ◄──resume── PAUSED
  │               │                  │  └────pause─────►  │
  └───────────────┴──────close───────┴────────────────────┘
                                     ▼
                                  CLOSED ──archive──► ARCHIVED (sola lettura)
```

| Stato | Cosa è permesso |
|---|---|
| `DRAFT` (creazione e configurazione) | modificare regole e accesso; i giocatori non possono entrare |
| `WAITING` (attesa dei giocatori) | ingressi, assegnazioni, modifiche alle regole |
| `RUNNING` | gioco |
| `PAUSED` | nessuna operazione di gioco, timer fermi; operazioni di cassa del dealer consentite; regole modificabili se non c'è una mano in corso |
| `CLOSED` | solo lettura: saldi finali registrati, dispositivi revocati, riepilogo disponibile |
| `ARCHIVED` | come `CLOSED`, in archivio |

Nome, nome del dealer e accesso si cambiano in qualunque stato attivo; in `CLOSED` e `ARCHIVED` niente più modifiche.

**Chiusura**: con una mano in corso il server rifiuta, a meno di `force`. In quel caso la mano viene annullata e tutte le puntate rimborsate, poi si registrano i saldi finali. Ogni dispositivo riceve `auth:revoked` e vede il riepilogo finale.

**Chiusura per inattività**: ogni comando di una persona aggiorna `last_activity_at`. Una lobby `RUNNING` si chiude dopo 30 minuti senza attività, con un avviso 5 minuti prima; una `PAUSED`, `WAITING` o `DRAFT` dopo 3 ore. Il tempo a server spento non conta.

### Giocatore e dispositivo

- Giocatore: `PENDING` (attende approvazione) → `ACTIVE` → `LEFT` (ha lasciato), `REMOVED` (allontanato), `ELIMINATED` (torneo), oppure `REJECTED`.
- Dispositivo: `PENDING` (nuovo dispositivo da approvare) → `ACTIVE` → `REVOKED`. **Un solo dispositivo attivo per giocatore**: quando ne subentra uno nuovo, quello vecchio viene revocato e disconnesso.

### Mano di poker

`PREFLOP → FLOP → TURN → RIVER → SHOWDOWN`, poi `SETTLED` o `VOIDED`. Il server tiene il giocatore di turno, l'importo da vedere, il rilancio minimo e chi deve ancora parlare. Quando un giro di puntate si chiude, il dealer distribuisce la strada successiva. Se resta un solo giocatore, la mano gli viene assegnata senza showdown.

### Mano di Blackjack

`BETTING → (INSURANCE_ASK → INSURANCE → DEALER_CHECK) → PLAYING → SETTLEMENT → COMPLETE`, oppure annullata. Le fasi tra parentesi ci sono solo se le regole prevedono l'assicurazione.

| Fase | Chi agisce |
|---|---|
| `BETTING` | i giocatori puntano o ritirano la puntata; il dealer chiude |
| `INSURANCE_ASK` | il dealer risponde a «Offri assicurazione?» |
| `INSURANCE` | ogni giocatore sceglie se assicurarsi |
| `DEALER_CHECK` | il dealer dice se ha Blackjack |
| `PLAYING` | si servono le carte. Chi vuole raddoppia, divide o si arrende dal telefono, senza un ordine imposto; il dealer segna gli esiti quando vuole, uno per uno o con «Incassa tutti» e «Paga tutti». Una mano con un esito non accetta più scelte. La fase si salta se le regole non prevedono nessuna di queste scelte |
| `SETTLEMENT` | nessuno può più scegliere: il dealer segna gli esiti che mancano. Per lui è la stessa schermata |

Quando ogni mano ha un esito, il pagamento è automatico e si apre la mano successiva. Fa eccezione una mano riaperta con «Correggi» (`reopened`): lì i pagamenti si confermano con un pulsante, per poter cambiare più esiti.

## Poker

- **Varianti**: Texas Hold'em e Omaha, con struttura No Limit o Pot Limit. Il motore è indipendente dal numero di carte, quindi una nuova variante si aggiunge configurando etichette e limiti.
- **Validazione**: turno, fase, check solo senza puntata aperta, rilancio minimo pari all'ultimo rilancio, puntata minima, tetto `maxBet`, limite pot, stack disponibile. Un all-in inferiore al rilancio minimo non riapre l'azione a chi ha già parlato.
- **Piatti**: calcolati a livelli dai contributi totali di ogni giocatore. Chi ha foldato contribuisce ma non concorre. La parte di una puntata che nessuno può coprire torna al giocatore. Esempio A 100, B 250, C 500 tutti all-in: piatto principale 300 (A, B, C), side pot 300 (B, C), 250 restituiti a C.
- **Assegnazione**: per ogni piatto uno o più vincitori, in parti uguali o in percentuale. Nella divisione in parti uguali i resti indivisibili vanno ai vincitori a partire dalla sinistra del bottone, una fiche per volta; nella divisione percentuale ciascuno riceve la parte intera e le fiche restanti vanno ai resti più grandi (a parità, dal bottone).
- **Tempo per agire**: 60 secondi, modificabili da 10 a 600. Allo scadere il server fa check se possibile, altrimenti fold. I timer sono ricostruiti all'avvio del server dallo stato salvato.
- **Torneo**: stack iniziale assegnato all'avvio, livelli dei bui a tempo con livelli di pausa (nessuna nuova mano durante la pausa), eliminazione automatica a stack zero quando non è più possibile un rebuy, classifica e posizioni finali assegnate anche se il dealer chiude la lobby prima, rebuy e add-on configurabili entro i livelli previsti, premi virtuali in punti calcolati per percentuali di un montepremi e mostrati in classifica, nel riepilogo e nel PDF.

## Blackjack

- **Regole configurabili**: mazzi, posti, puntata minima e massima, pagamento del blackjack (3:2, 6:5, 1:1), soft 17 (stand o hit), double (sempre, 9–11, 10–11, mai), double dopo split, split, numero massimo di mani, resplit, resplit degli assi, carta sugli assi divisi, insurance, surrender (no, early, late), carta coperta (peek o no-hole-card), mani per giocatore. Mazzi, soft 17 e carta coperta servono solo a ricordare ai giocatori le regole del tavolo.
- **Pagamenti**: vittoria 1:1; blackjack secondo la regola (100 a 3:2 = 150 di profitto più i 100 restituiti); pareggio = restituzione; resa = metà della puntata restituita; assicurazione 2:1. Le frazioni (per esempio 6:5 su 15) sono arrotondate per difetto.
- **Split e double**: la puntata aggiuntiva viene bloccata al momento dell'azione. Senza fiches sufficienti l'azione non viene proposta e, se richiesta comunque, viene rifiutata.
- **Carte**: restano al tavolo. L'app non le registra e non calcola totali: gli esiti li segna il dealer. Anche «carta» e «stai» si dicono a voce, perché non muovono fiches: di conseguenza l'app non sa se una mano ha già chiesto carta, e il dealer controlla che raddoppi, split e rese arrivino al momento giusto (altrimenti «Annulla ultima azione»).
- **Paga tutti / Incassa tutti**: valgono per le mani senza esito. Un Blackjack già pagato 3:2 o un push già segnato non cambiano.

## Accesso: lobby, giocatori e dealer

Non esistono account. Chi crea una lobby ne è il dealer e sceglie un codice per i giocatori; tutto il resto discende da lì.

- **Codice**: 4–10 lettere o cifre, scelto dal dealer o generato (6 caratteri senza simboli ambigui), più un QR code generato localmente (nessun servizio esterno) che porta a `/j/CODICE`.
- **Giocatori**: entrano con codice e nome. Il nome è univoco nella lobby. Il cookie `fiches_device` lega il dispositivo al suo posto.
- **Rientro**: chi non ha lasciato il tavolo torna al proprio posto dallo stesso dispositivo, perché lo riconosce il cookie. **Il nome da solo non dà mai accesso a un posto esistente**: da un altro dispositivo, o dopo aver lasciato il tavolo, chi scrive quel nome resta in attesa, senza vedere saldo né storico, finché il dealer non lo autorizza. Senza PIN né account è l'unico modo per evitare che qualcuno prenda il posto di un altro. Il dealer vede il saldo in gioco e se il giocatore è ancora collegato dall'altro telefono. Il rientro non crea mai un nuovo giocatore, un nuovo saldo o nuovi movimenti.
- **Lobby private o con approvazione**: chi entra resta in attesa e non vede nulla finché il dealer non lo accetta.
- **Dealer**: solo il dispositivo che crea la lobby. Non esiste un modo per aggiungerne un altro. Un dispositivo può gestire più lobby e, nello stesso tempo, essere seduto come giocatore in una di esse: i due cookie sono indipendenti. Ogni lobby gestita è una riga di `dealer_grants`, verificata su ogni richiesta e su ogni iscrizione WebSocket. Se il cookie si perde (dati del browser cancellati, dispositivo cambiato) la lobby non è più gestibile e si chiude per inattività.
- **Schede doppie**: nello stesso browser solo una scheda di `/gioca` è attiva. Le altre si scollegano e offrono «Usa questa scheda».
- **Presenza**: il dealer vede chi è collegato. Una disconnessione non cambia nulla al tavolo: nel poker allo scadere del tempo il server fa check o fold; nel Blackjack la puntata resta com'è e il dealer va avanti. Nessuno sceglie al posto del giocatore.

## Sicurezza

| Requisito | Implementazione |
|---|---|
| Autenticazione e permessi | cookie httpOnly SameSite=Strict con token opachi (hash nel database); `requireLobbyDealer` e il controllo del parametro `:id` precedono la lettura del corpo su ogni rotta del dealer; `requireDevice` sulle rotte del giocatore, che agisce solo sul proprio posto |
| Validazione lato server | uno schema per ogni corpo e query (`server/lib/validation.js`); motori di gioco che rivalidano ogni azione |
| Richieste duplicate | chiavi di idempotenza, mutex per sessione, `FOR UPDATE` |
| Transazioni atomiche | ogni comando è una transazione; partita doppia verificata al commit |
| Registro immutabile | trigger di sola aggiunta; correzioni solo tramite storni o rettifiche |
| Sessioni e token | scadenza; revoca immediata al cambio dispositivo, alla rimozione e alla chiusura della lobby |
| Rate limiting | globale per IP; creazione di lobby, ingresso e azioni di gioco con limiti dedicati; per socket sui WebSocket |
| SQL injection | ogni valore passa come parametro della query: il template `db.sql` non concatena mai testo |
| XSS | il testo entra nella pagina solo come nodo di testo, mai come HTML (`innerHTML` non è usato); CSP restrittiva senza script o stili in linea; cookie non leggibili da JavaScript |
| CSRF | SameSite=Strict più header `X-Requested-With: fiches` obbligatorio sulle modifiche |
| WebSocket | connessione accettata solo dalla stessa origine e con i cookie validi; iscrizione da dealer solo alle lobby autorizzate, da giocatore solo alla propria; il server invia viste filtrate per destinatario (un giocatore non riceve mai i dati degli altri) |
| Errori | errori applicativi tipizzati con messaggi chiari; errori inattesi registrati nei log e restituiti senza dettagli |
| Backup e ripristino | backup JSON completo da riga di comando, ripristino seguito dal controllo d'integrità |

## Ambiguità della specifica e scelte fatte

| Punto | Scelta |
|---|---|
| Fiche "per denominazione" del giocatore | Il registro conta importi, non singoli gettoni: la composizione mostrata al giocatore è indicativa (dalle fiche di valore più alto). L'assegnazione per combinazione salva la composizione nei metadati del movimento. |
| Chi resta senza fiches mentre i rebuy sono aperti | Non è ancora eliminato: può rientrare. Se non rientra, in classifica conta come uscito nella sua ultima mano; nella stessa mano precede chi aveva più fiches. |
| Buy-in nel cash game | Assegnato dal dealer, entro minimo e massimo configurati. Nel torneo lo stack iniziale è automatico all'avvio. |
| Chi fa avanzare le strade del poker | Il dealer, che distribuisce le carte reali. Il server indica quando il giro è chiuso. |
| Giocatore assente o disconnesso | Il dealer non sceglie mai per lui. Poker: allo scadere del tempo check o fold automatico. Blackjack: la puntata resta com'è, perché raddoppi e split può registrarli solo il giocatore. |
| "Premi" del torneo | Solo punti virtuali di classifica, mostrati nella classifica finale: non diventano fiches e non hanno alcun valore economico. |
| Frazioni nei pagamenti del Blackjack | Arrotondamento per difetto, deterministico e documentato. |
| Più dispositivi per lo stesso giocatore | Uno solo attivo; un nuovo dispositivo subentra con l'approvazione del dealer. |
| Qualcuno scrive il nome di un altro | Non ottiene nulla senza il sì del dealer, sia che il giocatore sia seduto sia che abbia lasciato il tavolo. |
| Amministratore | Non esiste: ogni lobby ha un solo dealer, il dispositivo che l'ha creata. Integrità e backup restano script da riga di comando per chi gestisce il server. |
| Ordine di gioco nel Blackjack | Non imposto dall'app: al tavolo si vede già a chi tocca, e un ordine rigido bloccherebbe tutti per un telefono distratto. |
| Preset di configurazione | Quattro preset pronti nel codice; quelli personali restano sul dispositivo del dealer, perché senza account non c'è un proprietario a cui legarli nel database. |
| Dealer che gioca | Consentito: lo stesso dispositivo può essere seduto come giocatore e gestire la lobby. Nel registro i suoi gesti da dealer portano il nome del dealer, quelli da giocatore il suo nome al tavolo. |
| Modifica delle regole a partita iniziata | Consentita solo in pausa e senza mani in corso, perché una mano viene sempre giocata con le regole con cui è iniziata. |
| Storno generico | Solo per le operazioni manuali. Le operazioni di gioco si correggono con "annulla ultima azione", "annulla mano" e "annulla esito", che ripristinano anche lo stato della mano. |
| Due dealer sullo stesso tavolo | Non possibile: la lobby ha un solo dispositivo dealer. Più schede dello stesso dealer sono serializzate sulla lobby. |

## Casi limite

| Situazione | Comportamento | Test |
|---|---|---|
| Fiches insufficienti, puntata oltre il disponibile | rifiuto `INSUFFICIENT_FUNDS` con messaggio; nessun movimento | ledger, blackjack, poker |
| Due puntate simultanee sulle stesse fiches | serializzate: la seconda trova il saldo aggiornato e viene rifiutata | ledger "due puntate simultanee", e2e |
| Doppio clic su conferma | stessa chiave di idempotenza → una sola registrazione; durante la richiesta il pulsante non risponde ad altri tocchi | ledger, poker |
| Connessione interrotta durante una puntata | il client ritenta con la stessa chiave, e la riusa anche se si ripreme lo stesso pulsante entro un minuto; alla riconnessione riceve lo stato reale | ledger, e2e, client |
| Dealer chiude il tavolo durante una mano | serve conferma esplicita; mano annullata e puntate rimborsate | sessions |
| Saldo modificato per errore | storno (se le fiches sono ancora disponibili) o rettifica con motivo | ledger |
| Risultato confermato per errore | "annulla esito": storno del pagamento, mano di nuovo da confermare | poker, blackjack |
| Giocatore che abbandona durante una mano | poker: le puntate restano nel piatto, il giocatore passa e il turno avanza; Blackjack in fase di puntata: rimborso | poker, blackjack |
| Eliminazione nel torneo | automatica a stack zero dopo il pagamento, posizione assegnata; ripristinata se l'esito viene annullato | poker "torneo" |
| Un altro dispositivo prova a gestire la lobby | rifiutato, anche se gestisce altre lobby; due schede dello stesso dealer: comandi serializzati, nessun movimento duplicato | permissions "un altro dispositivo non gestisce la lobby" |
| Split o double senza fiches sufficienti | azione non proposta e rifiutata se forzata | blackjack |
| All-in inferiore alla puntata da vedere | il giocatore concorre solo al piatto che copre; la parte non coperta degli altri torna indietro | poker engine, poker |
| Side pot con più partecipanti | calcolo a livelli; ogni piatto assegnato separatamente | poker "side pot" |
| Piatti divisi con resti | parti uguali: resto alle prime posizioni dopo il bottone, una fiche per volta; percentuali: ai resti più grandi | poker |
| Rimborso di una puntata già contabilizzata | rifiutato: la puntata non è più impegnata e lo storno è unico | ledger, blackjack |
| Lobby di torneo chiusa con i rebuy ancora aperti | primo chi ha più fiches, gli altri dall'ultimo uscito al primo; premi assegnati di conseguenza | poker "chiusura con rebuy ancora aperti" |
| Riavvio del server | lo stato vive nel database; mani, livelli e timer vengono ricostruiti all'avvio | e2e "tempo scaduto … dopo un riavvio dei timer" |
| Disconnessione di più giocatori insieme | presenza aggiornata; nessun effetto su saldi e mani; al rientro stato completo | e2e "sei giocatori" |

## Design e interfaccia

**Idea guida.** Uno strumento di lavoro attorno a un tavolo. Il tavolo è ottanio scuro, e sull'ottanio c'è solo la partita: la mano in corso o l'attesa dei giocatori. Tutto il resto è grigio neutro, diviso da linee sottili, con angoli poco arrotondati: i colori vivi sono quelli delle fiches, disegnate in SVG come quelle vere, viste dall'alto (per sceglierle) e di lato, in pila (per vedere quante sono).

**Quattro regole per mantenerla coerente.**

1. Fondo ottanio (`.felt`) solo per il tavolo e per l'insegna della home (nome dell'app e, su PC, "Crea lobby"). Intestazioni e saldo sono neutri. In Luce è ottanio anche il pulsante pieno. Per cambiare tinta bastano `--felt`, `--felt-deep`, il blocco `.felt` e `--action` di Luce in `css/base.css`, più `favicon.svg`; un test ricontrolla i contrasti. Il verde da panno è stato scartato perché qui verde vuol dire vinto.
2. Un solo pulsante pieno (`variant: 'primary'`) per volta: la prossima cosa da fare. Le correzioni sono `ghost`.
3. Ogni colore ha un significato: ambra (`--accent`) = fiches impegnate e turno, verde = vinto, rosso = perso o azione distruttiva, arancio = attenzione. Mai da solo: c'è sempre un segno, una parola o una forma.
4. Ogni cosa si dice una volta sola. Un testo resta se serve per decidere o per capire un'eccezione: niente istruzioni sotto un pulsante che si spiega da sé, niente stati normali ("in gioco", "online"), niente zeri, niente notifiche per ciò che si vede già cambiare. Chi usa un lettore di schermo sente comunque i cambiamenti (`announce()`).

**Due aspetti, un solo codice.** *Sera* (scuro) per le stanze poco illuminate; *Luce* (chiaro) per eventi e locali luminosi. Nell'interfaccia si chiamano Scuro e Chiaro. Cambiano **solo i colori**, all'inizio di `css/base.css`: misure, spazi, posizioni e punti in cui il testo va a capo sono identici, e un test lo controlla; il tavolo è uguale in entrambi. L'aspetto segue il dispositivo oppure si sceglie nella home, in Info (giocatore) o con il sole/luna in alto (dealer); la scelta resta su quel browser. Se ne occupa `js/theme.js`, caricato prima dello stile perché la pagina non lampeggi.

**Due interfacce diverse per compiti diversi.**

- **Giocatore (telefono).** Il saldo (e, con una puntata in corso, disponibili e impegnate) sta nella barra in alto e resta visibile in ogni sezione e scorrendo; le notifiche compaiono sotto, senza coprirlo. Al centro la mano, in basso le azioni e le quattro sezioni. La puntata del Blackjack si compone toccando le fiches: la pila cresce nel cerchio, l'importo resta fermo accanto. Sotto i 640 px la conferma resta fissa sopra le sezioni, come le azioni del Poker: con le barre del browser aperte su un telefono restano circa 660 px. Un fold con il check gratis chiede conferma.
- **Dealer (tablet o PC).** Un riquadro dice che cosa succede, quanto c'è in gioco e che cosa fare. Il codice della lobby sta accanto al titolo: premendolo si copia. Nel Blackjack, chiuse le puntate, compaiono subito "Incassa tutti" e "Paga tutti"; per 600 ms dal cambio i pulsanti non rispondono, perché un doppio clic su "Chiudi le puntate" non paghi nessuno. La disposizione dipende dalla larghezza:

  | Larghezza | Disposizione |
  |---|---|
  | da 1700 px | tre colonne: gioco, giocatori, movimenti |
  | da 1024 px | due colonne: gioco sempre in vista, accanto giocatori o movimenti (due schede) |
  | sotto | una sezione per volta (tre schede) |

  Da 1024 px in su una finestra è larga ma bassa (circa 650–760 px utili), quindi tutto ciò che si preme durante la mano sta nella prima schermata: i vincitori si scelgono nel riquadro del tavolo e non in uno sotto, l'intestazione resta fissa, il registro scorre dentro il suo riquadro. Con molti piatti, molte mani divise o il testo ingrandito la pagina torna a scorrere.
- **Attesa dei giocatori (PC).** Finché la partita non inizia lo schermo si rivolge a chi deve entrare: QR e codice grandi, "Avvia partita" e chi è ancora senza fiches (`pages/dealer/entrance.js`). Chi è seduto si legge nell'elenco accanto. Se la pagina è aperta come `localhost` lo segnala, perché i telefoni non potrebbero raggiungerla.
- **Home.** Al telefono si propone di entrare, su PC di creare una lobby. L'altra strada resta sempre visibile.
- **Dealer su telefono.** L'intestazione è una griglia: freccia, titolo e sole/luna sulla prima riga, codice e stato sotto il titolo, azioni a tutta larghezza.

**Che cosa cambia su PC, e dove si scrive.** Misure e spazi si cambiano solo nel CSS, in fondo a `css/pages.css` ("PC e tablet orizzontale"). Se invece un comando deve stare in un altro punto della pagina, la vista lo chiede a `isPc()` o `isWidePc()` di `js/dom.js`: così esiste una volta sola, anche per tastiera e lettori di schermo. Le soglie sono le stesse del CSS e un test lo controlla. Tutto ciò che sta lì dentro non tocca i telefoni, nemmeno in orizzontale.

**Contrasti misurati** (WCAG 2; minimo 4,5:1 per i testi, 3:1 per i bordi dei campi). Il valore è il più basso tra tutti i fondi su cui il colore è usato:

| | Sera | Luce | Sul tavolo |
|---|---|---|---|
| testo principale | 11,4:1 | 13,6:1 | 11,4:1 |
| testo secondario | 7,0:1 | 6,6:1 | 8,3:1 |
| testo attenuato | 5,8:1 | 5,4:1 | 6,5:1 |
| vinto / perso | 7,1 / 6,3 | 5,6 / 5,4 | 8,8 / 8,2 |
| pulsante pieno | 15,9:1 | 9,8:1 | 14,0:1 |
| bordo dei campi | 4,0:1 | 3,7:1 | 5,2:1 |

`npm run test:unit` li ricontrolla tutti a ogni modifica.

**Tipografia.** Instrument Sans (licenza OFL, 30 KB) servito dal nostro server: nessuna richiesta esterna. Testo di base 16 px, mai sotto 13 (12 nei dischetti D, SB e BB). Importi a cifre tabellari: le colonne restano allineate e un numero che cambia non "balla".

**Controlli.** Pulsanti da 48–60 px, 40 quelli compatti (il minimo WCAG 2.2 AA è 24). Il fuoco è un contorno di 3 px. La checklist completa è in [ACCESSIBILITY.md](ACCESSIBILITY.md).

**Movimento.** Solo dove dice qualcosa: il pulsante cede quando lo premi (160 ms), le finestre salgono ed escono più in fretta di come entrano, le fiches si posano sulla pila, la barra del turno si accorcia. Si animano solo `transform` e `opacity`, con transizioni che si possono interrompere. Schede, tabelle e saldi cambiano all'istante. Con "riduci movimento" restano le sole dissolvenze.

**Scrittura.** Tutto in italiano, con frasi che dicono cosa succede ("Chiudi le puntate", "Paga tutti", "Copia il link"). Fanno eccezione le azioni del Poker, che hanno un nome solo ovunque (Fold, Check, Call, Bet, Raise, All-in): pulsanti del giocatore, tavolo del dealer e storico lo prendono da `POKER_ACTION_LABELS`. "Passa" non si usa: per molti vuol dire check. Gli errori dicono cosa non va e come rimediare, senza scuse. Le schermate vuote indicano il passo successivo.

## Limiti noti e possibili sviluppi

- Il mutex per sessione è nel processo; con più istanze del server la serializzazione è comunque garantita dal `FOR UPDATE`, ma la pubblicazione delle viste in tempo reale richiederebbe un canale comune, per esempio `LISTEN/NOTIFY` di PostgreSQL.
- Le notifiche arrivano solo con l'app aperta (nessuna notifica push del sistema).
- Senza account non c'è una classifica tra lobby diverse né uno storico personale che segua un giocatore da una serata all'altra.
- Il dealer che perde il cookie perde la gestione della lobby: è il prezzo dell'assenza di password.

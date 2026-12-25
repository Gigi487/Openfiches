# API — REST e WebSocket

Tutte le API sono sotto `/api`. Lo stato completo di una lobby arriva via WebSocket. Le API REST eseguono i comandi e restituiscono solo un esito sintetico.

Nel codice e nelle rotte una lobby si chiama ancora *sessione* (`/api/sessions/:id`, `sessionId`): è la stessa cosa.

## Convenzioni

**Accesso, senza account.** Due cookie `httpOnly`, `SameSite=Strict`, con token opachi (nel database se ne conserva solo l'hash). Un dispositivo può averli entrambi: gioca e fa il dealer.

| Cookie | Chi | Come si ottiene | Durata predefinita |
|---|---|---|---|
| `fiches_dealer` | il dispositivo che ha creato una o più lobby | `POST /api/lobby` (creazione) | 30 giorni, rinnovati a ogni nuova lobby (`DEALER_SESSION_HOURS`) |
| `fiches_device` | il dispositivo di un giocatore seduto in una lobby | `POST /api/play/join` | 48 ore (`DEVICE_SESSION_HOURS`) |

Ogni lobby gestita da un dispositivo è una riga di `dealer_grants`: il cookie da solo non basta, serve l'autorizzazione per quella lobby, che nasce solo con la creazione.

**Header obbligatori sulle richieste che modificano dati** (POST, PUT, PATCH, DELETE):

- `X-Requested-With: fiches`: protezione CSRF. Senza questo header la risposta è `403`.
- `Content-Type: application/json` quando c’è un corpo, al massimo 200 KB.

**Idempotenza.** Ogni comando su una sessione accetta `Idempotency-Key: <8–100 caratteri>`. La stessa chiave inviata di nuovo, per esempio dopo un doppio clic o un ritentativo per rete instabile, restituisce la risposta già registrata e non produce un secondo movimento. Il client ne genera una per ogni gesto dell'utente; se la rete cade e l'esito resta incerto, riusa la stessa quando lo stesso comando viene ripremuto entro un minuto.

**Errori.** Formato unico, messaggi in italiano pronti da mostrare:

```json
{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "Saldo disponibile insufficiente", "details": null } }
```

| Codice | HTTP | Quando |
|---|---|---|
| `BAD_REQUEST` | 400 | richiesta malformata |
| `VALIDATION` | 422 | dati non validi (in `details` i campi) |
| `UNAUTHENTICATED` | 401 | accesso mancante, scaduto o revocato |
| `FORBIDDEN` | 403 | il dispositivo non gestisce quella lobby, header CSRF mancante |
| `NOT_FOUND` | 404 | lobby, giocatore o endpoint inesistente |
| `CONFLICT` | 409 | vincolo violato (codice della lobby già usato, nickname in uso, doppio storno) |
| `INSUFFICIENT_FUNDS` | 409 | fiches disponibili insufficienti |
| `INVALID_STATE` | 409 | operazione non consentita nello stato attuale (tavolo sospeso, puntate chiuse…) |
| `NOT_YOUR_TURN` | 409 | azione di poker fuori turno |
| `ILLEGAL_ACTION` | 422 | azione di gioco non consentita (check con puntata aperta, rilancio troppo piccolo…) |
| `DUPLICATE_IN_PROGRESS` | 409 | stessa chiave di idempotenza ancora in elaborazione |
| `RATE_LIMITED` | 429 | troppe richieste |
| `INTERNAL` | 500 | errore inatteso (registrato nei log, nessun dettaglio esposto) |

**Limiti di frequenza.** 600 richieste al minuto per IP su tutte le API; 10 lobby create al minuto per IP; 20 ingressi al minuto e 40 azioni di gioco ogni 10 secondi per IP; 5 messaggi al secondo per connessione WebSocket (20 di scorta). La risposta `429` porta l’intestazione `Retry-After`.

**Importi.** Sempre numeri interi di fiches, da 1 a 100.000.000 per singola operazione.

---

## Lobby — `/api/lobby`

| Metodo | Percorso | Corpo | Descrizione |
|---|---|---|---|
| GET | `/suggest-code` | | un codice libero da proporre nel modulo di creazione |
| POST | `/` | `{ name, gameType: POKER\|BLACKJACK, code?, dealerName?, config?, denominations?, isPrivate?, requireApproval?, open? }` | crea la lobby e rende questo dispositivo il suo unico dealer (imposta `fiches_dealer`). `code`: 4–10 lettere o cifre, unico, altrimenti generato. `open` (predefinito `true`) la apre subito agli ingressi. Risponde `201 { id, code, name, status }`. |

## Stato del dispositivo — `/api/auth`

| Metodo | Percorso | Descrizione |
|---|---|---|
| GET | `/me` | `{ dealer: { lobbies: [{ id, code, name, gameType, status, createdAt }] } \| null, device: { participantId, sessionId, nickname, status } \| null }` |
| POST | `/forget-device` | dimentica la lobby del giocatore su questo dispositivo (usato a lobby conclusa) |

## Giocatore — `/api/play`

Tutte le rotte tranne `lookup` e `join` richiedono il cookie `fiches_device`. Un dispositivo agisce solo nella propria sessione e solo per il proprio partecipante.

| Metodo | Percorso | Corpo / query | Descrizione |
|---|---|---|---|
| GET | `/lookup/:code` | | informazioni pubbliche della lobby: nome, gioco, stato, se serve l'approvazione, nome del dealer |
| POST | `/join` | `{ code, nickname }` | entra nella lobby o rientra. Risponde `{ participantId, sessionId, participantStatus, deviceStatus, message }`. Stesso dispositivo: nessun nuovo accesso. Nome già usato nella lobby, da chi è seduto con un altro dispositivo o da chi era uscito: `deviceStatus: "PENDING"`, decide il dealer (`/devices/:authId/…`). |
| GET | `/state` | | vista completa del giocatore (la stessa inviata con `player:view`) o `{ pending: true }` |
| GET | `/history` | `limit≤200`, `before` (seq) | i propri movimenti, dal più recente |
| GET | `/results` | | i propri risultati mano per mano |
| GET | `/summary` | | riepilogo personale a lobby conclusa |
| POST | `/poker/action` | `{ type: FOLD\|CHECK\|CALL\|BET\|RAISE\|ALL_IN, amount? }` | azione nel proprio turno. Per BET e RAISE `amount` è il **totale** della puntata nel giro. |
| POST | `/bj/bet` | `{ amount }` | conferma la puntata del Blackjack: le fiches passano a "impegnate" |
| POST | `/bj/cancel-bet` | `{ handId }` | ritira la propria puntata, finché il dealer non chiude le puntate |
| POST | `/bj/action` | `{ handId, type: DOUBLE\|SPLIT\|SURRENDER\|INSURANCE\|NO_INSURANCE, amount? }` | scelta che muove fiches su una propria mano; carta e stai non si registrano. `amount` solo per un'assicurazione parziale. |
| POST | `/sit-out` | `{ value }` | salta le prossime mani / torna in gioco |
| POST | `/leave` | | lascia il tavolo. Le puntate già in una mano di poker restano nel piatto; una puntata di Blackjack non ancora giocata viene rimborsata. |

## Lobby (dealer) — `/api/sessions/:id`

Richiedono che il dispositivo gestisca la lobby `:id` (`fiches_dealer` + autorizzazione per quella lobby). Il controllo avviene prima di leggere il corpo della richiesta: chi non è dealer riceve `401` o `403`, mai un errore di validazione. Ogni comando gira in una transazione atomica serializzata per lobby (vedi ARCHITECTURE.md) e nel registro compare con il nome del dealer scelto alla creazione.

### Ciclo di vita e configurazione

| Metodo | Percorso | Corpo / query | Descrizione |
|---|---|---|---|
| GET | `/:id` | | vista completa del dealer (la stessa inviata con `dealer:view`) |
| PATCH | `/:id/settings` | `{ name?, dealerName?, isPrivate?, requireApproval?, config?, denominations? }` | nome, nome del dealer e accesso si cambiano a lobby aperta; regole e fiches solo in `DRAFT`, in `WAITING`, oppure in `PAUSED` senza una mano in corso. |
| POST | `/:id/open` | | `DRAFT → WAITING` (solo per lobby create con `open: false`) |
| POST | `/:id/start` | | `WAITING → RUNNING`. Nel Blackjack apre le puntate. Nel torneo assegna automaticamente lo stack iniziale. |
| POST | `/:id/pause` | | `RUNNING → PAUSED`: nessuna operazione di gioco, timer fermi |
| POST | `/:id/resume` | | `PAUSED → RUNNING`. Nel Blackjack riapre le puntate. |
| POST | `/:id/close` | `{ force?, reason? }` | chiude la lobby. Con una mano in corso serve `force: true`: la mano viene annullata e le puntate rimborsate. Registra i saldi finali e revoca i dispositivi dei giocatori. |
| POST | `/:id/archive` | | `CLOSED → ARCHIVED`, consultabile in sola lettura |
| GET | `/:id/summary` | | riepilogo: totali, classifica, risultati individuali, integrità |
| GET | `/:id/integrity` | | controllo d'integrità della lobby |

### Giocatori e dispositivi

| Metodo | Percorso | Corpo | Descrizione |
|---|---|---|---|
| GET | `/:id/participants/:pid` | | scheda: totali, storico, risultati, dispositivi |
| POST | `/:id/participants/:pid/approve` | | approva un ingresso in attesa |
| POST | `/:id/participants/:pid/reject` | | rifiuta un ingresso |
| POST | `/:id/participants/:pid/remove` | `{ reason }` | allontana un giocatore (il suo dispositivo viene disconnesso subito) |
| POST | `/:id/participants/:pid/sit-out` | `{ value }` | sospende o riattiva un giocatore |
| POST | `/:id/participants/:pid/seat` | `{ seat }` | cambia posto (non durante una mano) |
| POST | `/:id/devices/:authId/:decision` | `decision = approve\|reject` | nuovo dispositivo per un giocatore già seduto: subentra o viene rifiutato |

### Fiches e registro

| Metodo | Percorso | Corpo / query | Descrizione |
|---|---|---|---|
| GET | `/:id/ledger` | `participantId`, `type`, `limit≤500`, `before` | movimenti, dal più recente |
| POST | `/:id/ledger/credit` | `{ participantId, kind: BUY_IN\|BONUS\|TOPUP\|REBUY\|ADDON, amount? , chips?: [{ value, count }], reason? }` | assegna fiches per importo o per combinazione di denominazioni (es. 10×100 + 4×50 + 10×10 = 1300). Se si inviano entrambi devono coincidere. |
| POST | `/:id/ledger/credit-all` | `{ kind: BUY_IN\|BONUS\|TOPUP, amount?, chips?, reason? }` | le stesse fiches a tutti i giocatori al tavolo, in un'unica transazione: o a tutti o a nessuno. Nel torneo solo `BONUS`. Risponde `{ players, amount }`. |
| POST | `/:id/ledger/debit` | `{ participantId, amount, reason }` | ritira fiches disponibili |
| POST | `/:id/ledger/adjust` | `{ participantId, delta, reason }` | rettifica manuale (positiva o negativa), motivo obbligatorio, mai sotto zero |
| POST | `/:id/ledger/transfer` | `{ fromId, toId, amount, reason }` | trasferimento controllato tra due giocatori |
| POST | `/:id/ledger/reverse` | `{ operationId, reason }` | storna un'operazione manuale con un'operazione opposta. Una sola volta; rifiutato se le fiches sono già state spese o impegnate. |

### Poker

| Metodo | Percorso | Corpo | Descrizione |
|---|---|---|---|
| POST | `/:id/poker/hands` | | nuova mano: bottone, bui e ante bloccati |
| POST | `/:id/poker/advance` | `{ toShowdown? }` | distribuisce la strada successiva, o porta subito allo showdown quando nessuno può più agire |
| POST | `/:id/poker/undo-action` | `{ reason }` | annulla l'ultima azione: le fiches tornano esattamente |
| POST | `/:id/poker/settle` | `{ pots: [{ winners: [participantId…], shares?: [percentuali] }] }` | assegna ogni piatto (principale e side pot, nell’ordine di `poker.pots` della vista). Più vincitori = divisione in parti uguali o per percentuale; i resti indivisibili vanno al primo vincitore a sinistra del bottone. Le puntate non contestate sono già restituite. |
| POST | `/:id/poker/void` | `{ reason }` | annulla la mano in corso e rimborsa tutte le puntate |
| POST | `/:id/poker/undo-settlement` | `{ reason }` | annulla l'esito dell'ultima mano conclusa con operazioni di storno |

### Blackjack

| Metodo | Percorso | Corpo | Descrizione |
|---|---|---|---|
| POST | `/:id/bj/open` | | nuova mano: puntate aperte. Di norma non serve: si aprono da sole all'avvio e dopo ogni mano |
| POST | `/:id/bj/close-betting` | | chiude le puntate |
| POST | `/:id/bj/offer-insurance` | `{ offer }` | risposta a «Offri assicurazione?» (solo se prevista dalle regole) |
| POST | `/:id/bj/close-insurance` | | non aspetta chi non ha ancora scelto: resta senza assicurazione |
| POST | `/:id/bj/dealer-blackjack` | `{ hasBlackjack }` | il banco ha Blackjack? Se sì l'assicurazione viene pagata 2:1 e la mano passa agli esiti |
| POST | `/:id/bj/close-playing` | | «Tocca al banco»: da qui i giocatori non possono più raddoppiare, dividere o arrendersi |
| POST | `/:id/bj/outcome` | `{ handId, outcome: WIN\|LOSS\|PUSH\|BLACKJACK\|SURRENDER\|null }` | esito di una puntata (`null` lo toglie). Con l'ultimo esito la mano viene pagata e le puntate si riaprono |
| POST | `/:id/bj/outcome-all` | `{ outcome: WIN\|LOSS }` | «Paga tutti» o «Incassa tutti»: vale per chi non ha ancora un esito |
| POST | `/:id/bj/settle` | | conferma i pagamenti di una mano riaperta per correggerla |
| POST | `/:id/bj/void` | `{ reason }` | annulla la mano e rimborsa |
| POST | `/:id/bj/undo-action` | `{ reason }` | annulla l'ultima azione registrata |
| POST | `/:id/bj/undo-settlement` | `{ reason }` | «Correggi questa mano»: storna i pagamenti dell'ultima mano e la riapre |

Non esistono rotte con cui il dealer possa puntare o scegliere al posto di un giocatore.

## Esportazioni — `/api/export/:id` (dealer della lobby)

| Metodo | Percorso | Descrizione |
|---|---|---|
| GET | `/:id/ledger.csv` | movimenti della lobby in CSV (separatore `;`, UTF-8 con BOM per Excel). Filtri: `participantId`, `type`, `from`, `to`. La colonna `eseguita_da` riporta il nome del dealer, del giocatore o "Sistema". |
| GET | `/:id/results.csv` | risultati individuali |
| GET | `/:id/summary.pdf` | riepilogo PDF: dati della lobby, classifica, risultati, totali, integrità, movimenti |

Non esistono classifiche tra lobby diverse né rotte di amministrazione: i preset pronti sono in `BUILTIN_PRESETS` ([shared/index.js](../shared/index.js)) e quelli salvati dal dealer restano sul suo dispositivo.

## Stato del server

`GET /api/health` risponde `{ ok: true, time }` se il server raggiunge il database.

---

## WebSocket — `/ws`

WebSocket standard: nel browser basta l’oggetto `WebSocket`, senza librerie. La connessione usa gli stessi cookie delle API ed è accettata solo dalla stessa origine (o da quelle in `APP_ORIGIN`). I messaggi sono testo JSON.

```js
const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/ws`);
ws.onopen = () =>
  ws.send(JSON.stringify({ id: 1, event: 'subscribe', data: { sessionId, as: 'dealer' } })); // oppure 'player'
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.ack) console.log('iscrizione', msg.data); // { ok, pending?, error? }
  else console.log(msg.event, msg.data);
};
```

| Direzione | Forma |
|---|---|
| client → server | `{ id, event: 'subscribe', data: { sessionId, as: 'dealer' \| 'player' } }` (l’unico messaggio previsto) |
| server → client, risposta | `{ ack: id, data: { ok, pending?, error? } }` |
| server → client, evento | `{ event, data }` |

- `as: 'dealer'`: richiede che il dispositivo gestisca quella lobby. L’autorizzazione si rilegge dal database a ogni iscrizione, quindi vale anche per una lobby creata dopo la connessione.
- `as: 'player'`: richiede il cookie dispositivo di quella lobby. Un dispositivo in attesa di approvazione riceve `{ ok: true, pending: true }` e nessun dato.

### Eventi dal server

| Evento | Destinatario | Contenuto |
|---|---|---|
| `dealer:view` | il dealer della lobby | vista del dealer: lobby, giocatori con saldi e presenza, mano in corso con azioni consentite, registro recente, totali della cassa, approvazioni in attesa |
| `player:view` | ogni singolo giocatore | vista del giocatore: solo i propri saldi e fiches, lo stato pubblico del tavolo, le proprie azioni consentite |
| `notice` | giocatore, tutti i giocatori o dealer | `{ kind, title, message, tone }`: fiches assegnate, puntata accettata, vincita, perdita, saldo modificato, tavolo sospeso, puntate aperte o chiuse… |
| `auth:revoked` | un dispositivo giocatore | `{ reason }`: dispositivo sostituito, giocatore rimosso, ingresso rifiutato. La connessione viene poi chiusa con il codice 4403. |
| `auth:refresh` | un accesso o dispositivo | lo stato del dispositivo è cambiato (es. approvato): il client ricarica la propria vista |
| `beat` | tutti | battito ogni 10 secondi, senza dati. Se manca, la rete è caduta in silenzio: il client avvisa che il saldo potrebbe non essere aggiornato e si ricollega. |

### Codici di chiusura

| Codice | Significato | Il client |
|---|---|---|
| 4401 | nessun accesso valido | non riprova da solo |
| 4403 | accesso revocato | non riprova da solo |
| 1001 | server in arresto | si ricollega |
| altri | rete interrotta, errore | si ricollega con attese crescenti |

Il server invia sempre lo **stato completo**, mai differenze. Dopo ogni comando confermato pubblica le viste aggiornate, in ordine e serializzate per lobby. Un client che si riconnette riceve subito lo stato attuale, quindi una riconnessione non può duplicare o perdere nulla. Il client non invia mai saldi: le azioni passano sempre dalle API REST.

Le viste sono costruite in [server/realtime/views.js](../server/realtime/views.js).

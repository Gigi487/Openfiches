# Accessibilità

Obiettivo: **WCAG 2.2 livello AA**. Verifica del 25 dicembre 2026 su tutte le schermate di Poker e Blackjack, dealer e giocatore.

Stato: **31 punti su 32 verificati**, 1 da completare con una prova a mano (lettore di schermo vero).

Come è stato verificato, nei due aspetti Sera e Luce (Scuro e Chiaro nell'interfaccia): Chrome guidato da uno script a 1280 px, 390 px e 320 px di larghezza (320 px è lo zoom al 400% di uno schermo da 1280), 320 × 256 px, testo al 200%, spaziatura del testo WCAG 1.4.12, colori forzati, movimento ridotto, e partite condotte con la sola tastiera registrando fuoco e annunci.

La disposizione per PC (da 1024 px) è del 26 dicembre 2026. A 1200 px sono stati verificati i due aspetti, il testo al 200%, il contrasto dei controlli per assegnare il piatto e, con Tab in avanti e indietro, che nessun comando finisca sotto le barre fisse. A 1024, 1366, 1536, 1920 e 2560 px è stata controllata solo la disposizione. Non è stata riprovata con un lettore di schermo.

Lo stesso giorno sono cambiati i colori del tavolo, molti testi sono stati tolti e il codice della lobby è diventato un pulsante. Sono stati ricontrollati contrasti (con i test), clic veri a 1200 px nei due aspetti e disposizione da 320 a 2560 px; non la navigazione completa da tastiera.

## Checklist

### 1. Struttura e navigazione

- [x] **HTML semantico**: un solo `<main>` per pagina, `<nav>` per le sezioni, elenchi, tabelle con intestazioni `scope`, `<dialog>` nativo.
- [x] **Navigazione completa da tastiera**: Tab, Invio, Spazio, frecce nei gruppi di scelta, Esc per finestre e notifiche.
- [x] **Focus visibile**: contorno di 3 px ad alto contrasto, mai coperto dalle barre fisse.
- [x] **Ordine del focus corretto**: segue la pagina. Se il comando premuto sparisce, il fuoco passa al riquadro che lo conteneva.
- [x] **Titoli e gerarchia corretti**: un `h1` per pagina, nessun livello saltato.
- [x] **Skip to content**: "Vai al contenuto", compare con il primo Tab.

### 2. Aspetti visivi

- [x] **Contrasto WCAG AA**: testo ≥ 4,5:1, bordi dei campi ≥ 3:1, valore sulle fiches ≥ 4,5:1.
- [x] **Informazioni non affidate solo ai colori**: segni +/−, etichette di stato, contorno sulla voce scelta, collegamenti sottolineati.
- [x] **Zoom fino al 400%**: nessuno scorrimento orizzontale della pagina; scorrono di lato solo le tabelle larghe, come ammette WCAG 1.4.10.
- [x] **Testi ridimensionabili**: dimensioni in `rem`, seguono quella scelta nel browser.
- [x] **Reduced motion**: spariscono spostamenti e rotazioni, restano brevi dissolvenze.
- [x] **Target ≥ 24 × 24 px**: i comandi principali sono da 48–60 px, quelli compatti da 40 px.

### 3. Dealer

- [x] **Gestione tavolo**: fase e cosa fare adesso vengono annunciati.
- [x] **Gestione giocatori**: pulsanti con il nome del giocatore; le richieste di ingresso vengono annunciate.
- [x] **Assegnazione fiches**: per importo o per taglio, con etichette su ogni campo.
- [x] **Conferma delle operazioni critiche**: annullamento della mano, storno, rimozione, correzione, chiusura della lobby. Vedi "Scelte".
- [x] **Feedback testuale delle transazioni**: notifica e registro dei movimenti.
- [x] **Codice della lobby**: è un pulsante ("Copia il codice …"); la spunta conferma la copia, che viene anche annunciata.

### 4. Giocatore

- [x] **Saldo sempre leggibile**: nella barra in alto, visibile in ogni sezione e scorrendo; quando cambia viene annunciato con la sua etichetta.
- [x] **Valori delle fiches testuali**: scritto sulla fiche, sotto la pila e nel nome del pulsante.
- [x] **Puntate accessibili**: a ogni fiche si sentono puntata e disponibilità.
- [x] **Azioni di gioco**: con più mani ogni gruppo dice a quale mano si riferisce.
- [x] **Stato della partita**: fase, turno e tempo rimasto (inizio del turno e ultimi 10 secondi).
- [x] **Errori e notifiche**: letti anche con una finestra aperta; nei moduli il fuoco va al campo da correggere.

### 5. Tecnologie assistive

- [x] **Label per tutti i controlli**
- [x] **Ruoli e stati**: scelte, interruttori, sezione corrente, attesa.
- [ ] **Screen reader compatibile**: nomi, ruoli e annunci sono corretti nell'albero di accessibilità di Chrome. Manca la prova con NVDA, VoiceOver e TalkBack: vedi sotto.
- [x] **Aggiornamenti dinamici annunciabili**
- [x] **Modali**: fuoco dentro la finestra, Esc per chiudere, ritorno al pulsante che l'ha aperta.

### 6. Affidabilità

- [x] **Prevenzione delle doppie operazioni**: anche ripremendo a mano dopo un errore di rete.
- [x] **Feedback di conferma**
- [x] **Errori di rete**: attesa massima di 10 secondi per tentativo, messaggio che dice cosa fare, riconnessione automatica.
- [x] **Fiches disponibili e impegnate**: valori separati, con etichetta, per giocatore e dealer.

## Prova con un lettore di schermo

Circa dieci minuti, con [NVDA](https://www.nvaccess.org/) su Windows, oppure VoiceOver o TalkBack sul telefono:

1. Crea una lobby di Blackjack senza guardare lo schermo.
2. Entra dal telefono, punta 100, conferma. Si devono sentire puntata, conferma e nuovo saldo.
3. Dal dealer chiudi le puntate e assegna gli esiti. A ogni passo si deve sentire la nuova fase.
4. Apri "Fiches a tutti", chiudi con Esc: il fuoco deve tornare sul pulsante.
5. Nel Poker, aspetta il tuo turno: si devono sentire "Tocca a te" e il tempo rimasto.

## Scelte

- **Conferma solo dove serve.** "Paga tutti", "Incassa tutti" e i singoli esiti non chiedono conferma: si usano a ogni mano e si annullano con "Correggi". WCAG 3.3.4 accetta un'operazione reversibile al posto della conferma. Nel Poker il fold la chiede solo quando il check è gratis, perché lì è quasi sempre un tocco sbagliato; davanti a una puntata è immediato.
- **Tempo limite nel Poker.** Fa parte del gioco (eccezione di WCAG 2.2.1 per gli eventi in tempo reale). Il dealer lo regola da 10 a 600 secondi: con chi ha bisogno di più tempo conviene alzarlo.
- **Pulsanti disattivati.** Hanno un contrasto più basso, come ammette WCAG 1.4.3. Nei moduli principali il pulsante resta attivo e, premendolo, spiega che cosa manca.

## Regole per chi modifica il codice

- Ogni pagina ha un solo `h1` e un solo `<main>`; i titoli non saltano livelli.
- Un pulsante con la sola icona ha sempre `aria-label`.
- Per i campi usa `field({ label, for, hint, error }, input({ id }))`: collega da solo etichetta, suggerimento ed errore.
- Per far leggere qualcosa usa `toast()` (si vede e si sente) oppure `announce()` di `accessibility.js` (si sente soltanto).
- Testo nascosto per i lettori di schermo: classe `sr-only`. Abbreviazioni: `abbr('SB', 'Small blind')`.
- Dimensioni del testo: `calc(15rem / 16)` invece di `15px`.
- Se su PC un comando sta in un altro punto della pagina, disegnalo una volta sola scegliendo il posto con `isPc()`: due copie, una nascosta con il CSS, confondono chi usa la tastiera.
- Nuovi colori: `npm run test:unit` controlla i contrasti dei due aspetti, del tavolo e delle fiches. Un colore nuovo va scritto sia in Sera sia in Luce (`css/base.css`).

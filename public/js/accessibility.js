// Fuoco e annunci: quello che chi vede lo schermo capisce al volo e che altrimenti andrebbe perso
// per chi usa la tastiera o un lettore di schermo (NVDA, VoiceOver, TalkBack).

/** La finestra modale in primo piano. Il resto della pagina, finché è aperta, non esiste per i lettori di schermo. */
const topDialog = () => [...document.querySelectorAll('dialog[open]')].at(-1);

const focusIsLost = () => !document.activeElement || document.activeElement === document.body;

/** Porta il fuoco su un elemento che di suo non lo riceve (un titolo, un riquadro). */
function focusOn(el) {
  if (!el) return;
  el.setAttribute('tabindex', '-1');
  el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
  el.focus({ preventScroll: true });
}

/** "Vai al contenuto": salta l'intestazione. */
export const focusContent = () => focusOn(document.querySelector('main'));

/** Dopo un cambio di pagina si riparte dal titolo, salvo che la pagina abbia già scelto un campo. */
export function focusNewPage() {
  if (focusIsLost()) focusOn(document.querySelector('h1') ?? document.querySelector('main'));
  if (document.activeElement?.tagName !== 'H1') announce(document.title);
}

/**
 * Da chiamare prima di ridisegnare; la funzione restituita va chiamata dopo.
 * Se il comando appena usato è sparito o si è spento, il fuoco passa al riquadro che lo conteneva:
 * senza questo tornerebbe in cima alla pagina a ogni pulsante premuto.
 */
export function watchFocus() {
  const before = document.activeElement;
  const around = [];
  for (let el = before?.parentElement; el; el = el.parentElement) around.push(el);
  return () => {
    if (!before || before === document.body) return;
    if (before.isConnected && !before.disabled) return;
    if (!focusIsLost() && document.activeElement !== before) return; // il fuoco è già altrove
    const place = around.find((el) => el.isConnected && el.matches('section, .pane, main, dialog'));
    const dialog = topDialog();
    focusOn(dialog && !dialog.contains(place) ? dialog : (place ?? document.querySelector('main')));
  };
}

/**
 * Fa leggere un testo al lettore di schermo senza spostare il fuoco. `urgent` interrompe ciò che sta leggendo.
 * Le zone lette ad alta voce sono in index.html e dentro ogni finestra modale (vedi sheet in ui.js).
 */
export function announce(text, urgent = false) {
  // Un attimo dopo: se la finestra si sta chiudendo, il testo va scritto nella pagina e non lì dentro
  setTimeout(() => {
    const box = (topDialog() ?? document).querySelector(`[aria-live="${urgent ? 'assertive' : 'polite'}"].live`);
    if (!box) return;
    const p = document.createElement('p');
    p.textContent = text;
    box.append(p);
    setTimeout(() => p.remove(), 5000);
  }, 150);
}

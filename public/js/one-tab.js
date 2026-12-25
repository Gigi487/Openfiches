// Una sola scheda attiva per volta sullo stesso browser: l'ultima aperta vince, le altre si fermano.

/** `onLost` viene chiamata quando un'altra scheda prende il posto di questa. */
export function onlyOneTab(onLost) {
  const channel = new BroadcastChannel('fiches:gioca');
  channel.onmessage = onLost; // chi manda il messaggio non lo riceve
  const claim = () => channel.postMessage('attiva');
  claim();
  return { claim, close: () => channel.close() };
}

// Stato di accesso del dispositivo. Non esistono account:
// - dealer: le lobby che questo dispositivo gestisce (quelle create qui: è l’unico dispositivo che può farlo)
// - device: la lobby in cui questo dispositivo è seduto come giocatore
import { api } from './api.js';
import { refresh } from './dom.js';

export const auth = { loading: true, dealer: null, device: null };

let asked = 0; // richieste inviate
let shown = 0; // numero della richiesta più recente già mostrata

/** Chiede al server lo stato aggiornato. Senza rete resta quello che si sapeva già. */
export async function refreshAuth() {
  const n = ++asked;
  try {
    const me = await api('/auth/me');
    if (n < shown) return; // è già arrivata la risposta a una richiesta più recente
    shown = n;
    Object.assign(auth, me);
  } catch {
    /* niente risposta: si riprova alla prossima occasione */
  }
  auth.loading = false;
  refresh();
}

export const managesLobby = (id) => !!auth.dealer?.lobbies.some((l) => l.id === id);

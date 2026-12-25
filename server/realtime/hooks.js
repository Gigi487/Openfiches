// Punti di aggancio verso il livello realtime, per evitare dipendenze circolari tra moduli.
export const realtimeHooks = {
  /** Disconnette i socket legati alle sessioni di accesso revocate */
  revoke: (_authSessionIds, _reason) => {},
  /** Chiede ai client di ricaricare lo stato di autenticazione (es. dispositivo approvato) */
  refresh: (_authSessionIds) => {},
};

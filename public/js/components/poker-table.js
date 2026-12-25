// Parti in comune tra la vista del dealer e quella del giocatore.
import { h } from '../dom.js';
import { abbr } from '../ui.js';

/** Bottone e bui accanto al nome. */
export const positionMarks = (hand, seat) =>
  [
    ['D', hand.buttonParticipantId, 'Bottone'],
    ['SB', hand.sbParticipantId, 'Small blind'],
    ['BB', hand.bbParticipantId, 'Big blind'],
  ].map(([mark, id, title]) =>
    id === seat.participantId ? h('span', { class: 'position', title }, abbr(mark, title)) : null,
  );

/** Livello in corso e millisecondi mancanti (fermi quando il tavolo è sospeso). */
export const tournamentClock = (t) => ({
  level: t.finished ? 'Torneo concluso' : `Livello ${t.levelIndex + 1}${t.level.isBreak ? ' · pausa' : ''}`,
  left: t.levelEndsAt && !t.paused ? new Date(t.levelEndsAt) - Date.now() : t.remainingMs,
});

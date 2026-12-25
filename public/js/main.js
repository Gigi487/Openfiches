import { focusContent } from './accessibility.js';
import { refreshAuth } from './auth.js';
import { start } from './dom.js';
import { NewLobby } from './pages/new-lobby.js';
import { DealerSession } from './pages/dealer.js';
import { Home } from './pages/home.js';
import { Join } from './pages/join.js';
import { PlayerApp } from './pages/player.js';
import { SummaryPage } from './pages/summary.js';
import { currentView, setRoutes } from './router.js';

// Nessun account: le schermate del dealer controllano da sole se il dispositivo gestisce la lobby
// (lo è solo quello che l'ha creata).
setRoutes([
  [/^\/$/, Home],
  [/^\/j\/([^/]+)$/, Join],
  [/^\/gioca$/, PlayerApp],
  [/^\/crea$/, NewLobby],
  [/^\/dealer\/s\/([^/]+)$/, DealerSession],
  [/^\/dealer\/s\/([^/]+)\/riepilogo$/, SummaryPage],
]);
start(document.getElementById('root'), currentView);
document.getElementById('skip').onclick = (e) => {
  e.preventDefault();
  focusContent();
};
void refreshAuth();

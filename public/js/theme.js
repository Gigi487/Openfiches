// Aspetto dell'interfaccia: "sera" (scuro) o "luce" (chiaro, per eventi e locali luminosi). Cambiano solo i colori.
// Caricato da index.html prima dello stile, così la pagina non lampeggia con i colori sbagliati.
// I colori dei due aspetti sono in css/base.css. Senza una scelta si segue l'impostazione del dispositivo.
const THEME_KEY = 'fiches-aspetto';
const deviceIsLight = matchMedia('(prefers-color-scheme: light)');

window.theme = {
  /** 'auto' | 'sera' | 'luce' */
  get choice() {
    try {
      return localStorage.getItem(THEME_KEY) ?? 'auto';
    } catch {
      return 'auto'; // memoria del browser non disponibile
    }
  },
  /** L'aspetto mostrato in questo momento */
  get current() {
    return document.documentElement.dataset.theme;
  },
  set(choice) {
    try {
      localStorage.setItem(THEME_KEY, choice);
    } catch {
      /* vale solo per questa visita */
    }
    this.apply(choice);
  },
  apply(choice = this.choice) {
    const automatic = deviceIsLight.matches ? 'luce' : 'sera';
    const theme = choice === 'auto' ? automatic : choice;
    document.documentElement.dataset.theme = theme;
    // La barra del browser sul telefono continua l'intestazione (--raised in base.css)
    document.querySelector('meta[name="theme-color"]').content = theme === 'luce' ? '#ffffff' : '#1a1c1e';
  },
};

window.theme.apply();
deviceIsLight.onchange = () => window.theme.apply();

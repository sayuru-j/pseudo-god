/**
 * Empty Play UI prefs (dev tools overlay, etc.).
 */

const STORAGE_KEY = 'totpg.playSettings.v1';

export interface PlaySettings {
  /** Distance overlay + bout log in empty Play. */
  showDevTools: boolean;
}

const DEFAULTS: PlaySettings = {
  showDevTools: false,
};

export function loadPlaySettings(): PlaySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<PlaySettings>;
    return {
      showDevTools: parsed.showDevTools === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePlaySettings(settings: PlaySettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* ignore quota */
  }
}

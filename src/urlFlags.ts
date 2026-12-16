/** URL query helpers shared by the 3D client (no renderer imports). */

/**
 * When any of these are present, skip the main menu and start Adventure
 * immediately (keeps debug / seed / time testing unchanged).
 */
export function shouldSkipMainMenu(): boolean {
  try {
    const p = new URLSearchParams(window.location.search);
    if (p.has('seed')) return true;
    if (p.has('time')) return true;
    if (readStoryFlag()) return true;
    if (readPlayFlag()) return true;
    for (const key of [
      'debugCollision',
      'debugSight',
      'debugLoco',
      'debugPing',
      'debugGod',
    ] as const) {
      const v = p.get(key);
      if (v === '1' || v === 'true') return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** `?story=<name>` — load `/stories/<name>/` and skip the main menu. */
export function readStoryFlag(): string | null {
  try {
    const v = new URLSearchParams(window.location.search).get('story');
    if (v == null) return null;
    const name = v.trim();
    return name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

/** `?play=1` — empty Play page (survives Vite HMR / refresh). */
export function readPlayFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('play');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

export function readRecFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('rec');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

export function readIntroFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('intro');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

/** Skip the Story Genesis overlay while keeping its Chronicle gifts. */
export function readNoIntroFlag(): boolean {
  return new URLSearchParams(window.location.search).get('noIntro') === '1';
}

export function readSelftestFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('selftest');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

export function readFastFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('fast');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

/** `?debugPing=1` — markers on god springs + console ping/observe/drink logs. */
export function readDebugPingFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('debugPing');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

/** `?debugGod=1` — console logs for god empty / confusion. */
export function readDebugGodFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('debugGod');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

const SPEED_KEYS: Record<string, number> = {
  '1': 1,
  '2': 2,
  '3': 10,
  '4': 50,
  '5': 200,
};

export function speedFromKey(key: string): number | null {
  return SPEED_KEYS[key] ?? null;
}

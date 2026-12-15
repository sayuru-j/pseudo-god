/** URL query helpers shared by the 3D client (no renderer imports). */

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

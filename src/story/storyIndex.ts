/** Catalog entry from `/stories/index.json`. */
export interface StoryIndexEntry {
  id: string;
  title: string;
  description: string;
}

/**
 * Load `/stories/index.json`. Missing file, bad JSON, or empty list → `[]`
 * (no throw — menu shows "No stories yet").
 */
export async function loadStoryIndex(): Promise<StoryIndexEntry[]> {
  try {
    const res = await fetch('/stories/index.json');
    if (!res.ok) return [];
    const raw: unknown = await res.json();
    if (!Array.isArray(raw)) return [];
    const out: StoryIndexEntry[] = [];
    for (const row of raw) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const id = typeof r.id === 'string' ? r.id.trim() : '';
      const title = typeof r.title === 'string' ? r.title.trim() : '';
      const description =
        typeof r.description === 'string' ? r.description.trim() : '';
      if (!id || !title) continue;
      out.push({ id, title, description });
    }
    return out;
  } catch {
    return [];
  }
}

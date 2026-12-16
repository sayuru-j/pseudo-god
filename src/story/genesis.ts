import { StoryLoadError } from './types';

export interface GenesisGift {
  id: string;
  label: string;
  desc: string;
  icon?: string;
}

export interface StoryGenesis {
  line: string;
  /** Public path under `/public`, e.g. `sounds/pseudo_god/….mp3`. */
  audio?: string;
  gifts: GenesisGift[];
}

/** Encode path segments for fetch; keep commas (Vite/Windows breaks on %2C). */
function encodeAudioSegment(seg: string): string {
  return encodeURIComponent(seg).replace(/%2C/gi, ',');
}

function toPublicAudioUrl(audio: string): string {
  const raw = audio.trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const path = raw.startsWith('/') ? raw.slice(1) : raw;
  return '/' + path.split('/').map(encodeAudioSegment).join('/');
}

export const DEFAULT_GENESIS: StoryGenesis = {
  line: 'I gave him a mind, a body and a voice. Nothing else.',
  audio: toPublicAudioUrl(
    'sounds/pseudo_god/I gave him a mind a body and a voice. Nothing else.mp3',
  ),
  gifts: [
    { id: 'voice', label: 'Voice', desc: 'He can think in words', icon: 'ui/genesis/voice.png' },
    { id: 'senses', label: 'Senses', desc: 'He feels cold, dark, hunger, thirst, pain', icon: 'ui/genesis/senses.png' },
    { id: 'body', label: 'Body', desc: 'Walk, look, pick up, eat, sleep', icon: 'ui/genesis/body.png' },
    { id: 'instinct', label: 'Instinct', desc: 'Stay alive, avoid pain, be curious', icon: 'ui/genesis/instinct.png' },
    { id: 'memory', label: 'Memory', desc: 'He remembers what happened', icon: 'ui/genesis/memory.png' },
  ],
};

export function parseGenesis(data: unknown): StoryGenesis {
  if (!data || typeof data !== 'object') throw new StoryLoadError('genesis.json must be an object');
  const { line, gifts, audio } = data as Partial<StoryGenesis>;
  if (typeof line !== 'string' || !line.trim() || !Array.isArray(gifts)) {
    throw new StoryLoadError('genesis.json needs a line and a gifts array');
  }
  if (audio !== undefined && typeof audio !== 'string') {
    throw new StoryLoadError('genesis.json audio must be a string path when set');
  }
  const ids = new Set<string>();
  for (const gift of gifts) {
    if (!gift || typeof gift.id !== 'string' || !gift.id.trim() || ids.has(gift.id) ||
        typeof gift.label !== 'string' || !gift.label.trim() ||
        typeof gift.desc !== 'string' || !gift.desc.trim() ||
        (gift.icon !== undefined && typeof gift.icon !== 'string')) {
      throw new StoryLoadError('Each Genesis gift needs a unique id, a label, and a description');
    }
    ids.add(gift.id);
  }
  const audioUrl = typeof audio === 'string' && audio.trim() ? toPublicAudioUrl(audio) : undefined;
  return { line, gifts, audio: audioUrl };
}

/** Used by the intro and Chronicle so both display the same gift. */
export function createGenesisGift(gift: GenesisGift): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'genesis-gift';
  item.dataset.gift = gift.id;
  const icon = document.createElement('span');
  icon.className = 'genesis-gift-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = Array.from(gift.label.trim())[0]?.toUpperCase() ?? '';
  if (gift.icon) {
    const img = document.createElement('img');
    img.alt = '';
    img.hidden = true;
    img.onload = () => { img.hidden = false; };
    img.onerror = () => img.remove();
    img.src = '/' + gift.icon.replace(/^\/+/, '');
    icon.appendChild(img);
  }
  const copy = document.createElement('div');
  const label = document.createElement('strong');
  label.textContent = gift.label;
  const desc = document.createElement('span');
  desc.className = 'genesis-gift-description';
  desc.textContent = gift.desc;
  copy.append(label, desc);
  item.append(icon, copy);
  return item;
}

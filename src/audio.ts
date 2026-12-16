/**
 * WebAudio mix: ambience beds/layers + SFX/VO.
 * One master gain feeds speakers and the recorder's MediaStreamDestination.
 */

const AUDIO_STORAGE_KEY = 'totpg.audio.v1';

/** Looping beds / layers under `public/sounds/ambience/`. */
type AmbLayerId =
  | 'day'
  | 'dawn'
  | 'dusk'
  | 'night'
  | 'rain'
  | 'wind'
  | 'forest'
  | 'river'
  | 'fire';

const AMB_FILES: Record<AmbLayerId, string> = {
  day: 'day_ambience.mp3',
  dawn: 'dawn_ambience.mp3',
  dusk: 'dusk_ambience.mp3',
  night: 'night_ambience.mp3',
  rain: 'rain_ambience.mp3',
  wind: 'wind_strong.mp3',
  forest: 'forest_rustle.mp3',
  river: 'river_water.mp3',
  fire: 'campfire_loop.mp3',
};

/** Peak gain when a layer is fully up (under dialogue at 1.25). */
const AMB_PEAK: Record<AmbLayerId, number> = {
  day: 0.2,
  dawn: 0.18,
  dusk: 0.18,
  night: 0.16,
  rain: 0.28,
  wind: 0.2,
  forest: 0.12,
  river: 0.16,
  fire: 0.26,
};

/** Same stops as `dayCycles` lighting keyframes (progress 0 = noon). */
const DAY_BED_KEYS: { stop: number; id: 'day' | 'dawn' | 'dusk' | 'night' }[] = [
  { stop: 0.0, id: 'day' },
  { stop: 0.15, id: 'day' },
  { stop: 0.25, id: 'dusk' },
  { stop: 0.35, id: 'night' },
  { stop: 0.6, id: 'night' },
  { stop: 0.8, id: 'dawn' },
  { stop: 0.9, id: 'day' },
  { stop: 1.0, id: 'day' },
];

function dayBedMix(
  progress: number,
): Record<'day' | 'dawn' | 'dusk' | 'night', number> {
  const p = ((progress % 1) + 1) % 1;
  const out = { day: 0, dawn: 0, dusk: 0, night: 0 };
  let i = 0;
  while (i < DAY_BED_KEYS.length - 1 && DAY_BED_KEYS[i + 1]!.stop <= p) i++;
  const a = DAY_BED_KEYS[i]!;
  const b = DAY_BED_KEYS[Math.min(i + 1, DAY_BED_KEYS.length - 1)]!;
  const span = b.stop - a.stop || 1;
  const t = Math.min(1, Math.max(0, (p - a.stop) / span));
  const s = t * t * (3 - 2 * t);
  out[a.id] += 1 - s;
  out[b.id] += s;
  return out;
}

export interface AmbienceSyncState {
  /** Absolute game hours (may include sub-minute blend). */
  gameHours: number;
  raining: boolean;
  storming: boolean;
  quiet?: boolean;
  /** View-panel wind 0–1. */
  windStrength: number;
  /** 0–1 from campfire / burning-tree distance. */
  fireAmount: number;
  /** 0–1 from freshwater proximity. */
  riverAmount: number;
  /** 0–1 from nearby trees. */
  forestAmount: number;
  /** Manhattan tiles to nearest sea (for shore wash). */
  oceanTiles: number;
}

function ambUrl(file: string): string {
  return `/sounds/ambience/${encodeURIComponent(file)}`;
}

function menuUrl(file: string): string {
  return `/sounds/main_menu/${encodeURIComponent(file)}`;
}

export type MenuUiKind = 'hover' | 'click' | 'back';

const MENU_UI_FILES: Record<MenuUiKind, string> = {
  hover: 'ui_hover.mp3',
  click: 'ui_click.mp3',
  back: 'ui_back.mp3',
};

const MENU_UI_GAP_MS: Record<MenuUiKind, number> = {
  hover: 70,
  click: 90,
  back: 120,
};

const CHRONICLE_CUES = {
  discovery: { file: 'discovery_sfx.mp3', gapMs: 1250, gain: 0.6 },
  major: { file: 'discovery_major.mp3', gapMs: 2400, gain: 0.52 },
  write: { file: 'chronicle_write.mp3', gapMs: 1250, gain: 0.85 },
};

/** Effort / reaction clips under `public/sounds/the_man/`. */
export type ManVoiceKind =
  | 'idle'
  | 'walk'
  | 'run'
  | 'drink'
  | 'eat'
  | 'pick'
  | 'sleep'
  | 'die';

const MAN_VOICE_FILES: Record<ManVoiceKind, readonly string[]> = {
  idle: ['man idle - mmm.mp3', 'man idle - mmm 2.mp3'],
  walk: ['the man - walking - hfff.mp3', 'the man - walking - hfff 2.mp3'],
  run: ['the man - running - hhh.mp3', 'the man - running - hhh2.mp3'],
  drink: [
    'the man - drinking - ahhh.mp3',
    'the man - drinking - ahhh (2).mp3',
  ],
  eat: ['the man - eating - hmmm.mp3', 'the man - eating - hmmm (2).mp3'],
  pick: ['the man - picking - hmmm.mp3', 'the man - picking - hmmm 2.mp3'],
  sleep: [
    'the man - sleeping - yawn.mp3',
    'the man - sleeping - yawn (2).mp3',
  ],
  die: ['the man - dying - aaah.mp3', 'the man - dying - aaah (2).mp3'],
};

/** Min gap between plays of the same kind (ms). */
const MAN_VOICE_GAP_MS: Record<ManVoiceKind, number> = {
  idle: 9000,
  walk: 450,
  run: 450,
  drink: 800,
  eat: 800,
  pick: 700,
  sleep: 4000,
  die: 2500,
};

function manVoiceUrl(file: string): string {
  return `/sounds/the_man/${encodeURIComponent(file)}`;
}

interface ManVoiceRequest {
  kind: 'idle' | 'movement' | 'action';
}

export type PingReactionPhase = 'notice' | 'observe';

/** VO when the man first notices / arrives at a god spring. */
const PING_REACTION_FILES: Record<PingReactionPhase, readonly string[]> = {
  notice: [
    'the man - Wh-what was that.mp3',
    'the man - what.mp3',
    'the man - huh.mp3',
    'the man -  Did you... hear that.mp3',
  ],
  observe: ['the man - hello.mp3', "the man - who's there.mp3"],
};

function manPingReactionUrl(file: string): string {
  return `/sounds/the_man/ping-reactions/${encodeURIComponent(file)}`;
}

interface AudioPrefs {
  volume: number;
  muted: boolean;
}

function loadAudioPrefs(): AudioPrefs {
  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return { volume: 0.7, muted: false };
    const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
    const volume =
      typeof parsed.volume === 'number'
        ? Math.min(1, Math.max(0, parsed.volume))
        : 0.7;
    const muted = parsed.muted === true;
    return { volume, muted };
  } catch {
    return { volume: 0.7, muted: false };
  }
}

function saveAudioPrefs(volume: number, muted: boolean): void {
  try {
    localStorage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume, muted } satisfies AudioPrefs),
    );
  } catch {
    /* ignore quota */
  }
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  /** Soft procedural shore wash (no dedicated ocean MP3). */
  private oceanGain: GainNode | null = null;
  private readonly ambGains = new Map<AmbLayerId, GainNode>();
  private ambLoadStarted = false;
  private unlocked = false;
  private loopsStarted = false;
  /** Title screen music + bed (ducks world ambience while active). */
  private menuActive = false;
  private menuMusicGain: GainNode | null = null;
  private menuAmbGain: GainNode | null = null;
  private menuLoopsStarted = false;
  /** Esc panel — nestable AudioContext suspend so VO/ambience freeze in place. */
  private pauseSuspendDepth = 0;
  private readonly lastAt = new Map<string, number>();
  /** Active story/character dialogue buffer source (for cancel). */
  private dialogueSrc: AudioBufferSourceNode | null = null;
  /** Dialogue sequences also reserve the channel during animation and pauses. */
  private readonly dialogueVoiceHolds = new Set<symbol>();
  private manVoiceSrc: AudioBufferSourceNode | null = null;
  private manVoiceRequest: ManVoiceRequest | null = null;
  private readonly dialogueCache = new Map<string, AudioBuffer>();
  userVolume = 0.7;
  muted = false;

  constructor() {
    const prefs = loadAudioPrefs();
    this.userVolume = prefs.volume;
    this.muted = prefs.muted;
  }

  private ensure(): void {
    if (this.ctx) return;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.userVolume;
    this.dest = this.ctx.createMediaStreamDestination();
    this.master.connect(this.ctx.destination);
    this.master.connect(this.dest);
  }

  async unlock(): Promise<void> {
    this.ensure();
    if (!this.ctx) return;
    // Stay suspended while the Esc exit panel is holding the mix.
    if (this.pauseSuspendDepth > 0) {
      this.unlocked = true;
      this.startLoops();
      return;
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.unlocked = this.ctx.state === 'running';
    if (this.unlocked) {
      this.startLoops();
      if (this.menuActive) {
        void this.ensureMenuLoops();
        this.applyMenuGains(true);
      }
    }
  }

  /** Freeze all Web Audio (dialogue, ambience, SFX) while Esc is open. */
  async suspendForPause(): Promise<void> {
    this.ensure();
    if (!this.ctx) return;
    this.pauseSuspendDepth += 1;
    if (this.pauseSuspendDepth === 1 && this.ctx.state === 'running') {
      try {
        await this.ctx.suspend();
      } catch {
        /* ignore */
      }
    }
  }

  /** Resume Web Audio after Esc closes (only when depth returns to 0). */
  async resumeFromPause(): Promise<void> {
    if (this.pauseSuspendDepth <= 0) return;
    this.pauseSuspendDepth -= 1;
    if (this.pauseSuspendDepth > 0 || !this.ctx) return;
    if (this.muted) return;
    try {
      await this.ctx.resume();
      this.unlocked = this.ctx.state === 'running';
    } catch {
      /* ignore */
    }
  }

  get stream(): MediaStream | null {
    this.ensure();
    return this.dest?.stream ?? null;
  }

  get masterGain(): GainNode | null {
    this.ensure();
    return this.master;
  }

  get context(): AudioContext | null {
    this.ensure();
    return this.ctx;
  }

  setVolume(v: number): void {
    this.userVolume = Math.min(1, Math.max(0, v));
    this.applyMaster();
    saveAudioPrefs(this.userVolume, this.muted);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.applyMaster();
    saveAudioPrefs(this.userVolume, this.muted);
    if (this.muted) {
      this.stopDialogueClip();
      this.stopManVoice();
      void import('./speech').then((m) => m.cancelDialogueSpeech());
    }
    return this.muted;
  }

  setMuted(on: boolean): void {
    this.muted = on;
    this.applyMaster();
    saveAudioPrefs(this.userVolume, this.muted);
    if (this.muted) {
      this.stopDialogueClip();
      this.stopManVoice();
      void import('./speech').then((m) => m.cancelDialogueSpeech());
    }
  }

  /** Stop any in-flight dialogue MP3 (Web Audio). */
  stopDialogueClip(): void {
    const src = this.dialogueSrc;
    this.dialogueSrc = null;
    if (!src) return;
    try {
      src.onended = null;
      src.stop();
    } catch {
      /* already stopped */
    }
    try {
      src.disconnect();
    } catch {
      /* ignore */
    }
  }

  /** Narrator cue when the player turns audio back on in the UI. */
  async playAudioOnCue(): Promise<void> {
    try {
      await this.playDialogueUrl('/sounds/narrator/narrator_audio_on.mp3');
    } catch (err) {
      console.warn('[audio] audio-on cue failed', err);
    }
  }

  /** Stop the current man cue and invalidate any pending load. */
  stopManVoice(): void {
    this.manVoiceRequest = null;
    const src = this.manVoiceSrc;
    this.manVoiceSrc = null;
    if (!src) return;
    try {
      src.stop();
    } catch {
      /* already stopped */
    }
    try {
      src.disconnect();
    } catch {
      /* ignore */
    }
  }

  stopManMovementVoice(): void {
    if (this.manVoiceRequest?.kind === 'movement') this.stopManVoice();
  }

  suppressManVoiceForDialogue(): () => void {
    const hold = Symbol();
    this.dialogueVoiceHolds.add(hold);
    this.stopManVoice();
    return () => { this.dialogueVoiceHolds.delete(hold); };
  }

  /**
   * Play a random variant for a man action/locomotion cue.
   * Fire-and-forget; respects mute and does not interrupt dialogue.
   */
  playManVoice(kind: ManVoiceKind): boolean {
    const voiceKind = kind === 'walk' || kind === 'run' ? 'movement' : kind === 'idle' ? 'idle' : 'action';
    // Temp: walk/run effort VO off (see ENABLE_MAN_MOVEMENT_VOICE in Renderer3D).
    if (voiceKind === 'movement') return false;
    const files = MAN_VOICE_FILES[kind];
    const file = files[Math.floor(Math.random() * files.length)]!;
    return this.playManSfxUrl(manVoiceUrl(file), {
      gateId: `manVoice:${kind}`,
      gapMs: MAN_VOICE_GAP_MS[kind],
      gain: kind === 'die' ? 1.05 : 0.85,
      kind: voiceKind,
    });
  }

  /**
   * Reaction VO when the man notices a god ping spring (`notice`)
   * or arrives beside it to stare (`observe`).
   */
  playPingReaction(phase: PingReactionPhase): void {
    const files = PING_REACTION_FILES[phase];
    const file = files[Math.floor(Math.random() * files.length)]!;
    this.playManSfxUrl(manPingReactionUrl(file), {
      gateId: `pingReact:${phase}`,
      gapMs: phase === 'notice' ? 5000 : 4000,
      gain: 1.05,
      kind: 'action',
    });
  }

  private playManSfxUrl(
    url: string,
    opts: { gateId: string; gapMs: number; gain: number; kind: ManVoiceRequest['kind'] },
  ): boolean {
    if (this.muted || this.pauseSuspendDepth > 0 || this.dialogueSrc || this.dialogueVoiceHolds.size > 0) return false;
    const current = this.manVoiceRequest;
    // An action or reaction takes priority over incidental vocal sounds.
    if (current && (opts.kind === 'idle' || (opts.kind === 'movement' && current.kind !== 'idle'))) {
      return false;
    }
    if (!this.gated(opts.gateId, opts.gapMs)) return false;
    this.stopManVoice();
    const request: ManVoiceRequest = { kind: opts.kind };
    this.manVoiceRequest = request;
    void this.startManSfx(url, opts.gain, request);
    return true;
  }

  private async startManSfx(url: string, volume: number, request: ManVoiceRequest): Promise<void> {
    try {
      await this.unlock();
      if (this.manVoiceRequest !== request || !this.ctx || !this.master) return;
      if (this.ctx.state !== 'running' && request.kind === 'action') {
        await this.waitUntilRunning(6000);
      }
      const ctx = this.ctx;
      const master = this.master;
      if (this.manVoiceRequest !== request || ctx.state !== 'running') return;

      let buffer = this.dialogueCache.get(url);
      if (!buffer) {
        const res = await fetch(url);
        if (!res.ok) {
          console.warn(`[audio] man sfx HTTP ${res.status}: ${url}`);
          return;
        }
        const raw = await res.arrayBuffer();
        buffer = await ctx.decodeAudioData(raw);
        this.dialogueCache.set(url, buffer);
      }

      if (this.manVoiceRequest !== request || this.pauseSuspendDepth > 0 || ctx.state !== 'running') return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(master);
      src.onended = () => {
        src.disconnect();
        gain.disconnect();
        if (this.manVoiceRequest === request) {
          this.manVoiceSrc = null;
          this.manVoiceRequest = null;
        }
      };
      src.start(0);
      this.manVoiceSrc = src;
    } catch (err) {
      console.warn('[audio] man sfx failed', url, err);
    } finally {
      if (this.manVoiceRequest === request && !this.manVoiceSrc) this.manVoiceRequest = null;
    }
  }

  /** Fetch + decode a dialogue clip into cache (no play). */
  async preloadDialogueUrl(url: string): Promise<void> {
    const trimmed = url.trim();
    if (!trimmed || this.muted) return;
    await this.unlock();
    if (!this.ctx) return;
    if (this.ctx.state !== 'running') {
      await this.waitUntilRunning(6000);
      await this.unlock();
    }
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (this.dialogueCache.has(trimmed)) return;
    const res = await fetch(trimmed);
    if (!res.ok) {
      throw new Error(`Dialogue audio HTTP ${res.status}: ${trimmed}`);
    }
    const raw = await res.arrayBuffer();
    const buffer = await ctx.decodeAudioData(raw.slice(0));
    this.dialogueCache.set(trimmed, buffer);
  }

  /**
   * Play a public MP3 through the master bus (mute/volume + recorder).
   * Resolves when the clip ends or is stopped. No-ops when muted.
   */
  async playDialogueUrl(url: string): Promise<void> {
    await this.unlock();
    if (this.muted || !this.ctx || !this.master) return;
    // Cold boot / late unlock: wait for a gesture to resume the context.
    if (this.ctx.state !== 'running') {
      await this.waitUntilRunning(6000);
      await this.unlock();
    }
    const ctxReady = this.ctx;
    const masterReady = this.master;
    if (this.muted || !ctxReady || !masterReady || ctxReady.state !== 'running') {
      return;
    }

    let buffer = this.dialogueCache.get(url);
    if (!buffer) {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Dialogue audio HTTP ${res.status}: ${url}`);
      }
      const raw = await res.arrayBuffer();
      // decodeAudioData may detach the buffer — copy first.
      buffer = await ctxReady.decodeAudioData(raw.slice(0));
      this.dialogueCache.set(url, buffer);
    }

    this.stopDialogueClip();
    this.stopManVoice();
    const src = ctxReady.createBufferSource();
    src.buffer = buffer;
    // Slight lift so VO sits above ambience.
    const gain = ctxReady.createGain();
    gain.gain.value = 1.25;
    src.connect(gain);
    gain.connect(masterReady);
    this.dialogueSrc = src;

    await new Promise<void>((resolve) => {
      src.onended = () => {
        if (this.dialogueSrc === src) this.dialogueSrc = null;
        resolve();
      };
      try {
        src.start(0);
      } catch {
        resolve();
      }
    });
  }

  private waitUntilRunning(maxMs: number): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ctx || this.ctx.state === 'running') {
        resolve();
        return;
      }
      const ctx = this.ctx;
      const onState = (): void => {
        if (ctx.state === 'running') done();
      };
      const done = (): void => {
        clearTimeout(timer);
        ctx.removeEventListener('statechange', onState);
        resolve();
      };
      const timer = setTimeout(done, maxMs);
      ctx.addEventListener('statechange', onState);
      void ctx.resume().catch(() => {});
    });
  }

  private applyMaster(): void {
    this.ensure();
    if (!this.master || !this.ctx) return;
    const target = this.muted ? 0 : this.userVolume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  setOceanDistance(tiles: number): void {
    if (!this.ready()) return;
    const g = 0.012 + 0.14 * Math.exp(-tiles / 5.5);
    this.oceanGain!.gain.setTargetAtTime(g, this.ctx!.currentTime, 0.4);
  }

  /**
   * Crossfade day/dawn/dusk/night beds and weather / proximity layers.
   * Call once per frame after unlock (safe no-op before then).
   */
  syncAmbience(state: AmbienceSyncState): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    // Title screen uses its own bed — silence world layers.
    if (this.menuActive || state.quiet) {
      for (const id of Object.keys(AMB_FILES) as AmbLayerId[]) {
        this.setAmbTarget(id, 0, now, 0.5);
      }
      this.oceanGain?.gain.setTargetAtTime(state.quiet ? 0 : 0.004, now, 0.5);
      return;
    }
    const hours = ((state.gameHours % 24) + 24) % 24;
    const progress = (((hours - 12) / 24) + 1) % 1;
    const beds = dayBedMix(progress);

    this.setAmbTarget('day', beds.day, now, 1.2);
    this.setAmbTarget('dawn', beds.dawn, now, 1.2);
    this.setAmbTarget('dusk', beds.dusk, now, 1.2);
    this.setAmbTarget('night', beds.night, now, 1.2);

    const rainAmt = state.storming ? 1 : state.raining ? 0.75 : 0;
    this.setAmbTarget('rain', rainAmt, now, 0.7);

    const windAmt = Math.min(
      1,
      Math.max(0, state.windStrength) * 0.55 + (state.storming ? 0.55 : 0),
    );
    this.setAmbTarget('wind', windAmt, now, 0.6);

    this.setAmbTarget('forest', Math.max(0, Math.min(1, state.forestAmount)), now, 0.8);
    this.setAmbTarget('river', Math.max(0, Math.min(1, state.riverAmount)), now, 0.5);
    this.setAmbTarget('fire', Math.max(0, Math.min(1, state.fireAmount)), now, 0.25);

    this.setOceanDistance(state.oceanTiles);
  }

  /** Loop title music + ambience while the main menu is showing. */
  setMenuActive(on: boolean): void {
    this.menuActive = on;
    if (on) {
      void this.ensureMenuLoops();
      this.applyMenuGains(true);
    } else {
      this.applyMenuGains(false);
    }
  }

  /** UI chirps on the title screen. */
  playMenuUi(kind: MenuUiKind): void {
    void this.playOneShotUrl(menuUrl(MENU_UI_FILES[kind]), {
      gateId: `menuUi:${kind}`,
      gapMs: MENU_UI_GAP_MS[kind],
      gain: kind === 'hover' ? 0.45 : 0.7,
    });
  }

  /** Stinger when leaving the menu into a play session. */
  playGameStart(): void {
    void this.playOneShotUrl(menuUrl('game_start.mp3'), {
      gateId: 'gameStart',
      gapMs: 400,
      gain: 0.9,
    });
  }

  private applyMenuGains(on: boolean): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const music = on ? 0.24 : 0;
    const amb = on ? 0.16 : 0;
    const tau = on ? 0.9 : 0.45;
    this.menuMusicGain?.gain.setTargetAtTime(music, now, tau);
    this.menuAmbGain?.gain.setTargetAtTime(amb, now, tau);
  }

  private async ensureMenuLoops(): Promise<void> {
    if (this.menuLoopsStarted) return;
    await this.unlock();
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || this.menuLoopsStarted) return;
    this.menuLoopsStarted = true;

    this.menuMusicGain = ctx.createGain();
    this.menuMusicGain.gain.value = 0;
    this.menuMusicGain.connect(master);
    this.menuAmbGain = ctx.createGain();
    this.menuAmbGain.gain.value = 0;
    this.menuAmbGain.connect(master);

    const startLoop = async (file: string, gain: GainNode): Promise<void> => {
      const url = menuUrl(file);
      try {
        let buffer = this.dialogueCache.get(url);
        if (!buffer) {
          const res = await fetch(url);
          if (!res.ok) {
            console.warn(`[audio] menu loop HTTP ${res.status}: ${url}`);
            return;
          }
          const raw = await res.arrayBuffer();
          buffer = await ctx.decodeAudioData(raw.slice(0));
          this.dialogueCache.set(url, buffer);
        }
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(gain);
        src.start(0);
      } catch (err) {
        console.warn('[audio] menu loop failed', file, err);
      }
    };

    await Promise.all([
      startLoop('main_menu_music.mp3', this.menuMusicGain),
      startLoop('main_menu_ambience.mp3', this.menuAmbGain),
    ]);
    if (this.menuActive) this.applyMenuGains(true);
  }

  /** One-shot when a god ping spring appears in the world. */
  playGodPingSfx(): void {
    void this.playOneShotUrl(ambUrl('god_ping_sfx.mp3'), {
      gateId: 'godPingSfx',
      gapMs: 500,
      gain: 0.75,
    });
  }

  playEpisodeDawn(): void {
    void this.playOneShotUrl('/sounds/ambience/episode_dawn_call.wav', {
      gateId: 'episodeDawn', gapMs: 1000, gain: 0.65,
    });
  }

  playEpisodeSound(url: string): void {
    void this.playOneShotUrl(url, {
      gateId: `episode:${url}`, gapMs: 0, gain: 0.65,
    });
  }

  private setAmbTarget(
    id: AmbLayerId,
    amount01: number,
    now: number,
    tau: number,
  ): void {
    const node = this.ambGains.get(id);
    if (!node) return;
    const peak = AMB_PEAK[id];
    node.gain.setTargetAtTime(
      Math.max(0, Math.min(1, amount01)) * peak,
      now,
      tau,
    );
  }

  /** Decode-and-play a short clip without stopping dialogue / man VO. */
  private async playOneShotUrl(
    url: string,
    opts: { gateId: string; gapMs: number; gain: number },
  ): Promise<void> {
    if (!this.gated(opts.gateId, opts.gapMs)) return;
    await this.unlock();
    if (this.muted || !this.ctx || !this.master) return;
    if (this.ctx.state !== 'running') {
      await this.waitUntilRunning(6000);
      await this.unlock();
    }
    const ctxReady = this.ctx;
    const masterReady = this.master;
    if (this.muted || !ctxReady || !masterReady || ctxReady.state !== 'running') {
      return;
    }
    try {
      let buffer = this.dialogueCache.get(url);
      if (!buffer) {
        const res = await fetch(url);
        if (!res.ok) {
          console.warn(`[audio] oneshot HTTP ${res.status}: ${url}`);
          return;
        }
        const raw = await res.arrayBuffer();
        buffer = await ctxReady.decodeAudioData(raw.slice(0));
        this.dialogueCache.set(url, buffer);
      }
      if (this.muted || this.pauseSuspendDepth > 0 || ctxReady.state !== 'running') return;
      const src = ctxReady.createBufferSource();
      src.buffer = buffer;
      const gain = ctxReady.createGain();
      gain.gain.value = opts.gain;
      src.connect(gain);
      gain.connect(masterReady);
      src.start(0);
    } catch (err) {
      console.warn('[audio] oneshot failed', url, err);
    }
  }

  playFootstep(sand: boolean): void {
    if (!this.gated('step', 120)) return;
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    const dur = sand ? 0.07 : 0.09;
    const buf = noiseBuffer(ctx, dur);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = sand ? 1400 : 520;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(sand ? 0.22 : 0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  playGulp(): void {
    if (!this.gated('gulp', 280)) return;
    this.blip(420, 180, 0.16, 'sine', 0.2);
    this.blip(260, 140, 0.12, 'sine', 0.16, 0.08);
  }

  playCrunch(): void {
    if (!this.gated('crunch', 280)) return;
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    const buf = noiseBuffer(ctx, 0.09);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 900;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(now);
    src.stop(now + 0.1);
  }

  playUgh(): void {
    if (!this.gated('ugh', 600)) return;
    this.blip(210, 120, 0.28, 'triangle', 0.18);
    this.blip(160, 90, 0.32, 'sine', 0.12, 0.05);
  }

  playYelp(): void {
    if (!this.gated('yelp', 400)) return;
    this.blip(520, 980, 0.12, 'square', 0.12);
  }

  playDiscovery(major: boolean): void {
    this.playChronicleCue(major ? 'major' : 'discovery');
  }

  playChronicleWrite(): void {
    this.playChronicleCue('write');
  }

  playGenesisChime(): void {
    if (this.muted || this.pauseSuspendDepth > 0 || this.ctx?.state !== 'running') return;
    this.blip(660, 880, 0.27, 'sine', 0.06);
  }

  private playChronicleCue(kind: keyof typeof CHRONICLE_CUES): void {
    if (this.muted || this.pauseSuspendDepth > 0 || this.ctx?.state !== 'running') return;
    const { file, gapMs, gain } = CHRONICLE_CUES[kind];
    void this.playOneShotUrl(`/sounds/ui/${file}`, { gateId: `chronicle:${kind}`, gapMs, gain });
  }

  /** Thunder after the flash. `delaySec` is real time. */
  playThunder(delaySec = 0.5, loud = 0.4): void {
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime + Math.max(0, delaySec);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(70, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 1.3);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(240, now);
    filter.frequency.exponentialRampToValueAtTime(80, now + 1.2);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.05, loud), now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.5);
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx, 0.4);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(loud * 0.5, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'lowpass';
    nFilter.frequency.value = 400;
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    noise.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(master);
    osc.start(now);
    osc.stop(now + 1.55);
    noise.start(now);
    noise.stop(now + 0.42);
  }

  playClick(): void {
    this.blip(880, 660, 0.06, 'sine', 0.08);
  }

  private blip(
    f0: number,
    f1: number,
    dur: number,
    type: OscillatorType,
    peak: number,
    delay = 0,
  ): void {
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, f0), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, f1), now + dur);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  private ready(): boolean {
    if (!this.unlocked) return false;
    this.startLoops();
    return this.oceanGain !== null;
  }

  private gated(id: string, gapMs: number): boolean {
    const now = performance.now();
    if (now - (this.lastAt.get(id) ?? -1e9) < gapMs) return false;
    this.lastAt.set(id, now);
    return true;
  }

  private startLoops(): void {
    if (this.loopsStarted) return;
    this.ensure();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    this.loopsStarted = true;

    // Soft procedural shore (no ocean MP3 in the pack).
    const seaNoise = ctx.createBufferSource();
    seaNoise.buffer = noiseBuffer(ctx, 2);
    seaNoise.loop = true;
    const seaFilter = ctx.createBiquadFilter();
    seaFilter.type = 'bandpass';
    seaFilter.frequency.value = 240;
    seaFilter.Q.value = 0.6;
    this.oceanGain = ctx.createGain();
    this.oceanGain.gain.value = 0.03;
    const swell = ctx.createGain();
    swell.gain.value = 0.75;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.22;
    lfo.connect(lfoDepth);
    lfoDepth.connect(swell.gain);
    seaNoise.connect(seaFilter);
    seaFilter.connect(swell);
    swell.connect(this.oceanGain);
    this.oceanGain.connect(master);
    seaNoise.start();
    lfo.start();

    for (const id of Object.keys(AMB_FILES) as AmbLayerId[]) {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(master);
      this.ambGains.set(id, g);
    }
    void this.loadAmbLayers();
  }

  private async loadAmbLayers(): Promise<void> {
    if (this.ambLoadStarted) return;
    this.ambLoadStarted = true;
    this.ensure();
    const ctx = this.ctx;
    if (!ctx) return;

    await Promise.all(
      (Object.keys(AMB_FILES) as AmbLayerId[]).map(async (id) => {
        const url = ambUrl(AMB_FILES[id]);
        const gain = this.ambGains.get(id);
        if (!gain) return;
        try {
          let buffer = this.dialogueCache.get(url);
          if (!buffer) {
            const res = await fetch(url);
            if (!res.ok) {
              console.warn(`[audio] ambience HTTP ${res.status}: ${url}`);
              return;
            }
            const raw = await res.arrayBuffer();
            buffer = await ctx.decodeAudioData(raw.slice(0));
            this.dialogueCache.set(url, buffer);
          }
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.loop = true;
          src.connect(gain);
          src.start(0);
        } catch (err) {
          console.warn('[audio] ambience load failed', id, err);
        }
      }),
    );
  }
}

function noiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let s = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    s = s * 0.96 + white * 0.04;
    d[i] = s * 3.2;
  }
  return buf;
}

export const gameAudio = new GameAudio();

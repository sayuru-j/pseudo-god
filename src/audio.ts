/**
 * Procedural WebAudio mix. One master gain feeds speakers and the
 * recorder's MediaStreamDestination.
 */

const AUDIO_STORAGE_KEY = 'totpg.audio.v1';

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
  /** Only the long-walk sigh — played when a sustained walk ends. */
  walk: ['the man - walking - hfff.mp3'],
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
  walk: 1500,
  run: 1500,
  drink: 800,
  eat: 800,
  pick: 700,
  sleep: 4000,
  die: 2500,
};

function manVoiceUrl(file: string): string {
  return `/sounds/the_man/${encodeURIComponent(file)}`;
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
  private oceanGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private birdGain: GainNode | null = null;
  private fireGain: GainNode | null = null;
  private unlocked = false;
  private loopsStarted = false;
  private readonly lastAt = new Map<string, number>();
  /** Active story/character dialogue buffer source (for cancel). */
  private dialogueSrc: AudioBufferSourceNode | null = null;
  /** Separate from dialogue so man SFX don't cut VO (and vice versa). */
  private manVoiceSrc: AudioBufferSourceNode | null = null;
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
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.unlocked = this.ctx.state === 'running';
    if (this.unlocked) this.startLoops();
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

  /** Stop any in-flight man effort/reaction clip. */
  stopManVoice(): void {
    const src = this.manVoiceSrc;
    this.manVoiceSrc = null;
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

  /**
   * Play a random variant for a man action/locomotion cue.
   * Fire-and-forget; respects mute and does not interrupt dialogue.
   */
  playManVoice(kind: ManVoiceKind): void {
    const files = MAN_VOICE_FILES[kind];
    const file = files[Math.floor(Math.random() * files.length)]!;
    void this.playManSfxUrl(manVoiceUrl(file), {
      gateId: `manVoice:${kind}`,
      gapMs: MAN_VOICE_GAP_MS[kind],
      gain: kind === 'die' ? 1.05 : 0.85,
    });
  }

  /**
   * Reaction VO when the man notices a god ping spring (`notice`)
   * or arrives beside it to stare (`observe`).
   */
  playPingReaction(phase: PingReactionPhase): void {
    const files = PING_REACTION_FILES[phase];
    const file = files[Math.floor(Math.random() * files.length)]!;
    void this.playManSfxUrl(manPingReactionUrl(file), {
      gateId: `pingReact:${phase}`,
      gapMs: phase === 'notice' ? 5000 : 4000,
      gain: 1.05,
    });
  }

  private async playManSfxUrl(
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
          console.warn(`[audio] man sfx HTTP ${res.status}: ${url}`);
          return;
        }
        const raw = await res.arrayBuffer();
        buffer = await ctxReady.decodeAudioData(raw.slice(0));
        this.dialogueCache.set(url, buffer);
      }

      this.stopManVoice();
      const src = ctxReady.createBufferSource();
      src.buffer = buffer;
      const gain = ctxReady.createGain();
      gain.gain.value = opts.gain;
      src.connect(gain);
      gain.connect(masterReady);
      this.manVoiceSrc = src;
      src.onended = () => {
        if (this.manVoiceSrc === src) this.manVoiceSrc = null;
      };
      src.start(0);
    } catch (err) {
      console.warn('[audio] man sfx failed', url, err);
    }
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
    const g = 0.015 + 0.2 * Math.exp(-tiles / 5.5);
    this.oceanGain!.gain.setTargetAtTime(g, this.ctx!.currentTime, 0.4);
  }

  /** 0 at night, ~1 at midday. */
  setBirdDay(amount: number): void {
    if (!this.ready()) return;
    const g = Math.max(0, Math.min(1, amount)) * 0.22;
    this.birdGain!.gain.setTargetAtTime(g, this.ctx!.currentTime, 0.6);
  }

  /** Fire crackle loudness 0–1 from distance. */
  setFireAmount(amount: number): void {
    if (!this.ready()) return;
    const g = Math.max(0, Math.min(1, amount)) * 0.28;
    this.fireGain!.gain.setTargetAtTime(g, this.ctx!.currentTime, 0.15);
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

  playDiscovery(name: string): void {
    if (!this.gated('chime', 220)) return;
    const freq = chimeFreq(name);
    this.blip(freq, freq * 1.01, 0.22, 'sine', 0.14);
    this.blip(freq * 1.5, freq * 1.5, 0.18, 'triangle', 0.06, 0.04);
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

    const seaNoise = ctx.createBufferSource();
    seaNoise.buffer = noiseBuffer(ctx, 2);
    seaNoise.loop = true;
    const seaFilter = ctx.createBiquadFilter();
    seaFilter.type = 'bandpass';
    seaFilter.frequency.value = 240;
    seaFilter.Q.value = 0.6;
    this.oceanGain = ctx.createGain();
    this.oceanGain.gain.value = 0.04;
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

    const wind = ctx.createBufferSource();
    wind.buffer = noiseBuffer(ctx, 3);
    wind.loop = true;
    const windHp = ctx.createBiquadFilter();
    windHp.type = 'highpass';
    windHp.frequency.value = 700;
    const windLp = ctx.createBiquadFilter();
    windLp.type = 'lowpass';
    windLp.frequency.value = 1800;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.035;
    wind.connect(windHp);
    windHp.connect(windLp);
    windLp.connect(this.windGain);
    this.windGain.connect(master);
    wind.start();

    const birds = ctx.createBufferSource();
    birds.buffer = birdBuffer(ctx);
    birds.loop = true;
    this.birdGain = ctx.createGain();
    this.birdGain.gain.value = 0;
    birds.connect(this.birdGain);
    this.birdGain.connect(master);
    birds.start();

    const fire = ctx.createBufferSource();
    fire.buffer = noiseBuffer(ctx, 1);
    fire.loop = true;
    const fireF = ctx.createBiquadFilter();
    fireF.type = 'bandpass';
    fireF.frequency.value = 1100;
    fireF.Q.value = 0.8;
    this.fireGain = ctx.createGain();
    this.fireGain.gain.value = 0;
    const crack = ctx.createGain();
    crack.gain.value = 0.6;
    const crackLfo = ctx.createOscillator();
    crackLfo.frequency.value = 14;
    const crackDepth = ctx.createGain();
    crackDepth.gain.value = 0.35;
    crackLfo.connect(crackDepth);
    crackDepth.connect(crack.gain);
    fire.connect(fireF);
    fireF.connect(crack);
    crack.connect(this.fireGain);
    this.fireGain.connect(master);
    fire.start();
    crackLfo.start();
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

function birdBuffer(ctx: AudioContext): AudioBuffer {
  const seconds = 5;
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  const chirps: [number, number, number][] = [
    [0.35, 1700, 2300],
    [1.6, 1400, 1900],
    [2.9, 2100, 2700],
    [4.1, 1550, 2000],
  ];
  for (const [at, f0, f1] of chirps) {
    const start = Math.floor(at * ctx.sampleRate);
    const n = Math.floor(0.12 * ctx.sampleRate);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const freq = f0 + (f1 - f0) * u;
      const env = Math.sin(Math.PI * u) * (1 - u);
      d[start + i] += Math.sin((2 * Math.PI * freq * i) / ctx.sampleRate) * env * 0.45;
    }
  }
  return buf;
}

function chimeFreq(name: string): number {
  const key = name.toUpperCase();
  if (key.includes('FRESH')) return 587;
  if (key.includes('SEA') || key.includes('WATER')) return 523;
  if (key.includes('FIRE') || key.includes('CAMP')) return 659;
  if (key.includes('BERRY') && key.includes('RED')) return 415;
  if (key.includes('BERRY')) return 494;
  if (key.includes('TREE')) return 392;
  if (key.includes('STONE')) return 330;
  if (key.includes('SAND')) return 349;
  if (key.includes('ASH')) return 294;
  if (key.includes('RECIPE') || key.includes('!')) return 784;
  if (key.includes('SICK')) return 247;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 33 + key.charCodeAt(i)) >>> 0;
  return 360 + (h % 8) * 40;
}

export const gameAudio = new GameAudio();

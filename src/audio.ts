/**
 * Shared WebAudio graph: master gain → speakers + MediaStreamDestination
 * (for MediaRecorder). Resume on first user gesture.
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private unlocked = false;

  /** Ensure context exists (suspended until unlock). */
  private ensure(): void {
    if (this.ctx) return;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.7;
    this.dest = this.ctx.createMediaStreamDestination();
    this.master.connect(this.ctx.destination);
    this.master.connect(this.dest);
  }

  /** Call from a click/key handler so autoplay policies allow sound. */
  async unlock(): Promise<void> {
    this.ensure();
    if (!this.ctx || this.unlocked) return;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.unlocked = this.ctx.state === 'running';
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

  /** Soft thunder-ish rumble into the master bus. */
  playThunder(): void {
    this.ensure();
    const ctx = this.ctx!;
    const master = this.master!;
    void this.unlock();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(55, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 1.2);
    filter.type = 'lowpass';
    filter.frequency.value = 180;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.35, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + 1.5);
  }

  /** Brief UI blip (optional feedback). */
  playClick(): void {
    this.ensure();
    const ctx = this.ctx!;
    const master = this.master!;
    void this.unlock();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + 0.1);
  }
}

export const gameAudio = new GameAudio();

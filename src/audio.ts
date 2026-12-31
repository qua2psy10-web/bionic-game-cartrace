/**
 * Minimal synthesized audio (no assets): engine hum tied to speed, count beeps,
 * boost whoosh and a finish jingle. Everything is created lazily on first use
 * (after a user gesture) so browsers allow it.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private lastResumeAttempt = 0;
  muted = false;

  /** iOS Safari often leaves the context suspended; resume on every gesture. */
  resume(): void {
    if (!this.ctx || this.ctx.state !== 'suspended') return;
    if (performance.now() - this.lastResumeAttempt < 250) return;
    this.lastResumeAttempt = performance.now();
    void this.ctx.resume();
  }

  init(): void {
    if (this.ctx) { this.resume(); return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(this.ctx.destination);
    this.engineOsc.start();
  }

  setEngine(speedRatio: number, drifting: boolean, running: boolean): void {
    if (!this.ctx || !this.engineOsc || !this.engineGain) return;
    this.resume();
    const t = this.ctx.currentTime;
    // Louder / higher-pitched than a low rumble so iPad speakers reproduce it.
    const target = running && !this.muted ? 0.08 + speedRatio * 0.14 : 0;
    this.engineGain.gain.setTargetAtTime(target, t, 0.08);
    this.engineOsc.frequency.setTargetAtTime(100 + speedRatio * 260 + (drifting ? 30 : 0), t, 0.06);
  }

  /** Current AudioContext state ('none' until first init) — used for diagnostics. */
  get state(): string {
    return this.ctx?.state ?? 'none';
  }

  /** Play a short diagnostic jingle from a tap handler. */
  testSound(): void {
    this.init();
    this.resume();
    this.countBeep(true);
    [523, 659, 784, 1047].forEach((f, i) => this.beep(f, 0.3, 'square', 0.18, 0.25 + i * 0.14));
  }

  private beep(freq: number, duration: number, type: OscillatorType = 'square', volume = 0.2, delay = 0): void {
    if (!this.ctx || this.muted) return;
    this.resume();
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type; osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(t); osc.stop(t + duration + 0.02);
  }

  countBeep(final: boolean): void {
    this.beep(final ? 880 : 440, final ? 0.5 : 0.18, 'square', 0.2);
  }

  pickup(): void {
    this.beep(980, 0.12, 'sine', 0.1);
    this.beep(1320, 0.16, 'sine', 0.1, 0.07);
  }

  boost(): void {
    this.beep(220, 0.35, 'sawtooth', 0.07);
    this.beep(660, 0.3, 'sine', 0.08, 0.05);
  }

  bump(): void { this.beep(90, 0.12, 'square', 0.1); }

  finish(): void {
    [523, 659, 784, 1047].forEach((f, i) => this.beep(f, 0.28, 'square', 0.16, i * 0.13));
  }
}

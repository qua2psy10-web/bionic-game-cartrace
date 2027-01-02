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
    if (this.ctx) { if (this.ctx.state === 'closed') this.recreate(); else this.resume(); return; }
    this.recreate();
  }

  /**
   * Call from a user gesture. On iOS, a suspended context sometimes never
   * resumes again — recreating it inside the gesture is the reliable path.
   */
  unlock(): void {
    if (!this.ctx || this.ctx.state === 'suspended' || this.ctx.state === 'closed') {
      this.recreate();
    } else {
      this.resume();
    }
  }

  /** (Re)build the context and engine oscillator from scratch. */
  private recreate(): void {
    // Prefer webkitAudioContext on iOS: the standard constructor has been
    // observed to leave contexts suspended on some Safari versions.
    const AC = (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ?? window.AudioContext;
    if (!AC) return;
    try { this.engineOsc?.stop(); } catch { /* already stopped */ }
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => { /* ignore */ });
    this.ctx = new AC();
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(this.ctx.destination);
    this.engineOsc.start();
    void this.ctx.resume();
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
    // Some iOS builds never resume a suspended context; rebuild it from scratch.
    if (this.ctx?.state === 'suspended') this.recreate();
    else this.init();
    // Give an async resume a moment before scheduling the notes.
    const base = 0.15;
    this.beep(880, 0.5, 'square', 0.2, base);
    [523, 659, 784, 1047].forEach((f, i) => this.beep(f, 0.3, 'square', 0.18, base + 0.25 + i * 0.14));
    // Fallback: if Web Audio is still suspended, play a generated WAV via
    // <audio>, a separate playback path that works from a tap handler.
    setTimeout(() => { if (this.state !== 'running') this.fallbackBeep(); }, 350);
  }

  private cachedWavUri: string | null = null;

  /** Play a synthesized 880 Hz beep as a WAV data URI (no AudioContext needed). */
  private fallbackBeep(): void {
    if (!this.cachedWavUri) {
      const sampleRate = 44100;
      const duration = 0.4;
      const samples = Math.floor(sampleRate * duration);
      const buffer = new ArrayBuffer(44 + samples * 2);
      const view = new DataView(buffer);
      const writeStr = (offset: number, s: string) => [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
      writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); writeStr(8, 'WAVE');
      writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      writeStr(36, 'data'); view.setUint32(40, samples * 2, true);
      for (let i = 0; i < samples; i++) {
        const t = i / sampleRate;
        const envelope = Math.min(1, t * 40) * Math.exp(-t * 4);
        view.setInt16(44 + i * 2, Math.round(12000 * envelope * Math.sin(2 * Math.PI * 880 * t)), true);
      }
      let binary = '';
      const bytes = new Uint8Array(buffer);
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      this.cachedWavUri = `data:audio/wav;base64,${btoa(binary)}`;
    }
    const audio = new Audio(this.cachedWavUri);
    void audio.play().catch(() => { /* gesture already handled; ignore */ });
  }

  private beep(freq: number, duration: number, type: OscillatorType = 'square', volume = 0.2, delay = 0): void {
    if (!this.ctx || this.muted) return;
    this.resume();
    if (this.ctx.state !== 'running') {
      // Suspended contexts schedule silently; use the <audio> fallback instead.
      if (delay < 0.2) this.fallbackBeep();
      return;
    }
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

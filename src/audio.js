// Subtle procedural Web Audio soundscape inspired by Mini Metro

const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.lastPluckAt = 0;
  }

  unlock() {
    if (this.muted) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (!this.muted) this.unlock();
    return this.muted;
  }

  _tone(freq, duration = 0.22, gainPeak = 0.055, type = 'sine', delay = 0) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playArrival() {
    const now = performance.now();
    if (now - this.lastPluckAt < 240) return; // Keep calm and musical
    this.lastPluckAt = now;
    const f = PENTATONIC_HZ[Math.floor(Math.random() * PENTATONIC_HZ.length)];
    this._tone(f, 0.28, 0.032, 'triangle');
  }

  playAlert() {
    this._tone(220, 0.22, 0.06, 'sine', 0);
    this._tone(185, 0.34, 0.055, 'sine', 0.14);
  }

  playAction() {
    this._tone(392, 0.14, 0.045, 'triangle', 0);
    this._tone(523.25, 0.22, 0.045, 'triangle', 0.07);
  }

  playUpgrade() {
    this._tone(329.63, 0.16, 0.05, 'triangle', 0);
    this._tone(440, 0.18, 0.05, 'triangle', 0.08);
    this._tone(659.25, 0.28, 0.05, 'triangle', 0.16);
  }

  playMonthEnd() {
    this._tone(261.63, 0.22, 0.04, 'sine', 0);
    this._tone(392.0, 0.26, 0.04, 'sine', 0.1);
    this._tone(523.25, 0.36, 0.045, 'sine', 0.2);
  }
}

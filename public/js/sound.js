// Tiny sound engine: synthesised WebAudio tones plus bundled audio samples.
// Mute preference is persisted in localStorage.

const MUTE_KEY = 'katthe.muted.v1';
const LEGACY_MUTE_KEY = 'donkey.muted.v1';
const SAMPLE_FILES = {
  fahh: '/audio/fahh.mp3',
};

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    try {
      const current = localStorage.getItem(MUTE_KEY);
      if (current !== null) this.muted = current === '1';
      else {
        this.muted = localStorage.getItem(LEGACY_MUTE_KEY) === '1';
        if (this.muted) localStorage.setItem(MUTE_KEY, '1');
      }
    } catch {
      this.muted = false;
    }
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  unlock() {
    this.ensure();
  }

  /** Warm the browser cache for bundled samples (best-effort). */
  preload() {
    try {
      for (const src of Object.values(SAMPLE_FILES)) {
        const audio = new Audio();
        audio.preload = 'auto';
        audio.src = src;
      }
    } catch { /* ignore */ }
  }

  /** Play a bundled audio sample (clones are cheap; the file is browser-cached). */
  playSample(name, { volume = 0.8 } = {}) {
    if (this.muted) return;
    const src = SAMPLE_FILES[name];
    if (!src) return;
    try {
      const audio = new Audio(src);
      audio.preload = 'auto';
      audio.volume = Math.max(0, Math.min(1, volume));
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* audio is best-effort */ }
  }

  /** Play a sound from a URL (e.g. a voice pack clip). Honors mute. */
  playUrl(src, { volume = 0.9 } = {}) {
    if (this.muted || !src) return;
    try {
      const audio = new Audio(src);
      audio.preload = 'auto';
      audio.volume = Math.max(0, Math.min(1, volume));
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* audio is best-effort */ }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (!this.muted) this.ensure();
  }

  toggle() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  tone({ freq, to, dur = 0.15, type = 'sine', vol = 0.05, delay = 0 }) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  play(name) {
    if (this.muted) return;
    try {
      switch (name) {
        case 'card':
          this.tone({ freq: 440, to: 320, dur: 0.06, type: 'triangle', vol: 0.035 });
          break;
        case 'turn':
          this.tone({ freq: 660, dur: 0.1, type: 'sine', vol: 0.05 });
          this.tone({ freq: 880, dur: 0.14, type: 'sine', vol: 0.05, delay: 0.1 });
          break;
        case 'turn-soft':
          this.tone({ freq: 520, dur: 0.06, type: 'sine', vol: 0.018 });
          break;
        case 'tochoo':
          this.tone({ freq: 320, to: 110, dur: 0.32, type: 'sawtooth', vol: 0.07 });
          this.tone({ freq: 160, to: 80, dur: 0.4, type: 'square', vol: 0.035, delay: 0.04 });
          this.playSample('fahh', { volume: 0.8 });
          break;
        case 'ask':
          this.tone({ freq: 520, dur: 0.08, type: 'triangle', vol: 0.045 });
          this.tone({ freq: 690, dur: 0.12, type: 'triangle', vol: 0.05, delay: 0.09 });
          break;
        case 'pickup':
          this.tone({ freq: 180, to: 90, dur: 0.28, type: 'sine', vol: 0.08 });
          this.tone({ freq: 120, to: 70, dur: 0.32, type: 'triangle', vol: 0.05, delay: 0.06 });
          break;
        case 'safe':
          [523, 659, 784, 1046].forEach((freq, i) => {
            this.tone({ freq, dur: 0.16, type: 'sine', vol: 0.045, delay: i * 0.075 });
          });
          break;
        case 'start':
          [392, 523, 659, 784].forEach((freq, i) => {
            this.tone({ freq, dur: 0.13, type: 'triangle', vol: 0.04, delay: i * 0.09 });
          });
          break;
        case 'donkey':
          this.tone({ freq: 240, to: 190, dur: 0.22, type: 'sawtooth', vol: 0.06 });
          this.tone({ freq: 220, to: 160, dur: 0.28, type: 'sawtooth', vol: 0.06, delay: 0.24 });
          this.tone({ freq: 260, to: 120, dur: 0.55, type: 'sawtooth', vol: 0.055, delay: 0.55 });
          break;
        case 'error':
          this.tone({ freq: 150, to: 110, dur: 0.14, type: 'square', vol: 0.035 });
          break;
        case 'join':
          this.tone({ freq: 440, dur: 0.08, type: 'sine', vol: 0.04 });
          this.tone({ freq: 554, dur: 0.1, type: 'sine', vol: 0.04, delay: 0.08 });
          break;
        case 'click':
          this.tone({ freq: 620, dur: 0.03, type: 'sine', vol: 0.025 });
          break;
        default:
          break;
      }
    } catch {
      /* audio is best-effort */
    }
  }
}

export const Sound = new SoundEngine();

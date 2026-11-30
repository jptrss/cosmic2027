// ============================================================================
// COSMIC — audio.js
// Web Audio API synthesised bells (no mp3 files) + a watcher that decides WHEN to ring.
// ============================================================================

export class BellBox {
  constructor() { this.ctx = null; this.master = null; }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }
  /** Must be called from a user gesture at least once. */
  async unlock() {
    const c = this.ensure();
    if (c && c.state !== 'running') { try { await c.resume(); } catch {} }
    return this.ready;
  }
  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  /** One bell strike: a handful of inharmonic sine partials with exponential decay. */
  _bell(freq, t0, dur = 1.6, gain = 0.28) {
    const c = this.ctx;
    const partials = [[1, 1], [2.01, 0.45], [2.76, 0.25], [4.16, 0.12], [5.43, 0.06]];
    partials.forEach(([ratio, amp]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = freq * ratio;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain * amp, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur / (0.6 + ratio * 0.4));
      o.connect(g); g.connect(this.master);
      o.start(t0); o.stop(t0 + dur + 0.1);
    });
  }
  _beep(freq, t0, len = 0.14, gain = 0.22) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
    o.connect(g); g.connect(this.master);
    o.start(t0); o.stop(t0 + len + 0.05);
  }

  /** kind: 'start' (rising chime) | 'move' (ding-dong x3) | 'warn' (30-second beeps) */
  play(kind) {
    const c = this.ensure();
    if (!c || c.state !== 'running') return false;
    const t = c.currentTime + 0.03;
    if (kind === 'start') {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this._bell(f, t + i * 0.13, 1.8, 0.24));
    } else if (kind === 'move') {
      for (let i = 0; i < 3; i++) {
        this._bell(783.99, t + i * 1.1, 1.3, 0.3);
        this._bell(587.33, t + i * 1.1 + 0.5, 1.5, 0.3);
      }
    } else if (kind === 'warn') {
      [0, 0.25, 0.5].forEach((d) => this._beep(988, t + d));
    }
    return true;
  }
}

const BELL_FOR = {
  INTRO: 'start', PINDAH_AWAL: 'move', SOAL: 'start', PINDAH: 'move',
  TRANSISI: 'move', URAIAN: 'start', PENUTUPAN: 'move',
};

/**
 * Returns tick(live, phases, remainingMs). Call it every frame.
 *  - rings 'start' / 'move' when the phase index changes (never on first load)
 *  - rings 'warn' once when SOAL / URAIAN crosses below 30 seconds
 */
export function createBellWatcher(bells, isMuted) {
  let lastIdx = null, prevRem = Infinity;
  return function tick(live, phases, rem) {
    if (!live) return;
    const idx = live.phaseIndex;
    if (lastIdx === null) { lastIdx = idx; prevRem = rem; return; }
    if (idx !== lastIdx) {
      lastIdx = idx; prevRem = Infinity;
      if (idx >= 0 && !isMuted()) bells.play(idx >= phases.length ? 'move' : BELL_FOR[phases[idx].type]);
      return;
    }
    const phase = phases[idx];
    if (phase && (phase.type === 'SOAL' || phase.type === 'URAIAN') && phase.duration >= 60 &&
        !live.isFrozen && prevRem > 30000 && rem <= 30000 && rem > 0 && !isMuted()) {
      bells.play('warn');
    }
    prevRem = rem;
  };
}

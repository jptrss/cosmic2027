// ============================================================================
// COSMIC — audio.js
// Web Audio API bells. Default = synthesised (no mp3 needed, now much longer).
// Optional: custom audio per bell kind (uploaded by admin, stored in Firestore `audio/*`).
// Plus a watcher that decides WHEN to ring.
// ============================================================================

import { voiceTextFor, voiceKeyFor, DEFAULT_VOICE_LINES } from './rotation-engine.js';

/** Approximate length (seconds) of the built-in synthesised bells. */
export const DEFAULT_BELL_SECONDS = { start: 6, move: 9, warn: 3.5 };
export const BELL_KINDS = ['start', 'move', 'warn'];
export const BELL_LABELS = {
  start: 'Bel Mulai (awal fase soal / uraian)',
  move: 'Bel Pindah Pos',
  warn: 'Peringatan 30 detik',
};

export class BellBox {
  constructor() {
    this.ctx = null; this.master = null;
    this.raw = {};     // kind -> ArrayBuffer (custom file, undecoded)
    this.custom = {};  // kind -> AudioBuffer (decoded)
    this.active = null; // currently playing custom source
  }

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

  // ----------------------------------------------------------- custom audio --
  /** payload: { arrayBuffer } | null (null = back to the synthesised default). */
  async setCustom(kind, payload) {
    if (!payload) { delete this.raw[kind]; delete this.custom[kind]; return false; }
    this.raw[kind] = payload.arrayBuffer;
    const c = this.ensure();
    if (!c) return false;
    try {
      this.custom[kind] = await c.decodeAudioData(this.raw[kind].slice(0));
      return true;
    } catch (e) {
      console.warn('[audio] custom file for', kind, 'cannot be decoded; using default', e);
      delete this.custom[kind];
      return false;
    }
  }
  /** Seconds the bell of this kind lasts (uploaded file, else the synthesised default). */
  lengthOf(kind) { return this.custom[kind] ? this.custom[kind].duration : DEFAULT_BELL_SECONDS[kind] || 0; }
  customInfo(kind) { const b = this.custom[kind]; return b ? { duration: b.duration } : null; }
  stop() { try { this.active?.stop(); } catch {} this.active = null; }

  // -------------------------------------------------------------- synthesis --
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
  _beep(freq, t0, len = 0.16, gain = 0.22) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
    o.connect(g); g.connect(this.master);
    o.start(t0); o.stop(t0 + len + 0.05);
  }

  /** kind: 'start' (~6 s rising chimes) | 'move' (~9 s five ding-dongs) | 'warn' (~3.5 s three beep triplets) */
  play(kind) {
    const c = this.ensure();
    if (!c || c.state !== 'running') return false;
    if (kind.startsWith('v_') && !this.custom[kind]) return false;   // recorded voice lines have no synth fallback

    if (this.custom[kind]) {               // uploaded file: plays in full
      this.stop();
      const src = c.createBufferSource();
      src.buffer = this.custom[kind];
      src.connect(this.master);
      src.start();
      this.active = src;
      return true;
    }

    const t = c.currentTime + 0.03;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    if (kind === 'start') {
      notes.forEach((f, i) => this._bell(f, t + i * 0.16, 3.2, 0.22));          // first rise
      notes.forEach((f) => this._bell(f, t + 0.9, 4.6, 0.14));                  // sustained chord
      notes.forEach((f, i) => this._bell(f, t + 2.4 + i * 0.16, 3.2, 0.18));    // second rise
    } else if (kind === 'move') {
      for (let i = 0; i < 5; i++) {
        this._bell(783.99, t + i * 1.5, 1.7, 0.3);
        this._bell(587.33, t + i * 1.5 + 0.7, 1.9, 0.3);
      }
    } else if (kind === 'warn') {
      [0, 1.4, 2.8].forEach((base) => [0, 0.25, 0.5].forEach((d) => this._beep(988, t + base + d)));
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
 *  - rings 'start' / 'move' when the phase index changes (never on first load), then — once the bell
 *    has finished — speaks the matching announcement ("Putaran 3 dimulai." ...)
 *  - rings 'warn' once when SOAL / URAIAN crosses below 30 seconds, then speaks the warning line
 *
 * opts: { announcer, isVoiceMuted(): bool, getLines(): voiceLines }
 */
export function createBellWatcher(bells, isMuted, opts = {}) {
  const { announcer = null, isVoiceMuted = () => true, getLines = () => ({}) } = opts;
  let lastIdx = null, prevRem = Infinity, voiceTimer = null;

  /** Voice: an uploaded recording (v_<key>_<n> then v_<key>) wins; otherwise text-to-speech. */
  function sayVoice(vk, text) {
    const cands = vk ? [vk.n != null ? `v_${vk.key}_${vk.n}` : null, `v_${vk.key}`].filter(Boolean) : [];
    const rec = cands.find((k) => bells.custom[k]);
    if (rec) { if (bells.play(rec)) return; }
    if (text) announcer?.speak(text);
  }
  function voiceLength(vk) {
    const cands = vk ? [vk.n != null ? `v_${vk.key}_${vk.n}` : null, `v_${vk.key}`].filter(Boolean) : [];
    return cands.find((k) => bells.custom[k]) || null;
  }

  function ring(kind, text, vk = null) {
    clearTimeout(voiceTimer);
    announcer?.cancel();
    bells.stop();
    const bellOn = !isMuted();
    const played = bellOn && bells.play(kind);
    if ((!text && !voiceLength(vk)) || isVoiceMuted()) return;
    const wait = played ? (bells.lengthOf(kind) + 0.4) * 1000 : 0;   // voice comes AFTER the bell
    voiceTimer = setTimeout(() => { if (!isVoiceMuted()) sayVoice(vk, text); }, wait);
  }

  return function tick(live, phases, rem) {
    if (!live) return;
    const idx = live.phaseIndex;
    if (lastIdx === null) { lastIdx = idx; prevRem = rem; return; }
    if (idx !== lastIdx) {
      lastIdx = idx; prevRem = Infinity;
      if (idx >= 0) {
        const kind = idx >= phases.length ? 'move' : BELL_FOR[phases[idx].type];
        ring(kind, voiceTextFor(phases, idx, getLines()), voiceKeyFor(phases, idx));
      } else { clearTimeout(voiceTimer); announcer?.cancel(); }
      return;
    }
    const phase = phases[idx];
    if (phase && (phase.type === 'SOAL' || phase.type === 'URAIAN') && phase.duration >= 60 &&
        !live.isFrozen && prevRem > 30000 && rem <= 30000 && rem > 0) {
      ring('warn', ({ ...DEFAULT_VOICE_LINES, ...getLines() }).warn, { key: 'warn', n: null });
    }
    prevRem = rem;
  };
}

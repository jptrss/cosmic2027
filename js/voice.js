// ============================================================================
// COSMIC — voice.js
// Spoken announcements ("Putaran 1 dimulai", "Ronde Uraian dimulai", ...) using the browser's
// built-in Web Speech API (speechSynthesis). No audio files, no network service of our own.
// The sentences come from rotation-engine.voiceTextFor() / config.voiceLines.
//
// Note: the voice is provided by the device. An Indonesian voice (id-ID) must be installed on
// each IFP / admin computer, otherwise the browser falls back to its default voice.
// ============================================================================
const LS_VOICE = 'cosmic_voice_uri';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

export class Announcer {
  constructor() {
    this.synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    this.voices = [];
    this.rate = 0.95;
    this.cur = null; // keep a reference: Chrome may garbage-collect a speaking utterance and drop its events
    if (this.synth) {
      this._load();
      this.synth.addEventListener?.('voiceschanged', () => this._load());
    }
  }
  get supported() { return !!this.synth && typeof SpeechSynthesisUtterance !== 'undefined'; }

  _load() {
    try { this.voices = this.synth.getVoices() || []; } catch { this.voices = []; }
  }
  /** Indonesian voices first (offline/local ones before network ones). */
  indonesianVoices() {
    return this.voices
      .filter((v) => /^id([-_]|$)/i.test(v.lang) || /indonesia/i.test(v.name))
      .sort((a, b) => Number(b.localService) - Number(a.localService));
  }
  get hasIndonesian() { return this.indonesianVoices().length > 0; }

  /** Voice used for speaking: the one picked on this device, else the best Indonesian one, else null (browser default). */
  pickVoice() {
    const want = lsGet(LS_VOICE);
    if (want) { const v = this.voices.find((x) => x.voiceURI === want); if (v) return v; }
    return this.indonesianVoices()[0] || null;
  }
  setVoiceURI(uri) { if (uri) lsSet(LS_VOICE, uri); else { try { localStorage.removeItem(LS_VOICE); } catch {} } }
  get voiceURI() { return lsGet(LS_VOICE) || ''; }

  cancel() { try { this.synth?.cancel(); } catch {} this.cur = null; }

  speak(text) {
    if (!this.supported || !text) return false;
    try {
      this.synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'id-ID';
      u.rate = this.rate;
      u.pitch = 1;
      u.volume = 1;
      const v = this.pickVoice();
      if (v) { u.voice = v; u.lang = v.lang || 'id-ID'; }
      this.cur = u;
      // Chrome drops a speak() issued in the same tick as cancel(); a short delay is reliable.
      setTimeout(() => { try { this.synth.speak(u); } catch {} }, 60);
      return true;
    } catch { return false; }
  }
}

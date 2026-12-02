// ============================================================================
// COSMIC — admin.js  (Mission Control)
// Writes only on operator actions. Timer ticks are NEVER written: every client counts
// down locally against `phaseEndTime`.
// ============================================================================
import {
  db, doc, collection, onSnapshot, setDoc, deleteDoc, runTransaction,
  liveRef, configRef, subscribeLive, subscribeConfig, watchQuestionImages, startClockSync, showConfigWarning,
  watchCustomAudio, saveAudio, deleteAudio, AUDIO_MAX_BYTES,
} from './firebase-config.js';
import {
  ROOM_IDS, SUBJECT_IDS, SUBJECTS, BASECAMPS, ROUND1_SLOTS, imageKey, DEFAULT_CONFIG, DEFAULT_LIVE, normalizeConfig, ORDERS, DEFAULT_VOICE_LINES,
  buildPhases, remainingMs, liveStatus, formatClock, parseDuration, parseSignedSeconds, totalSeconds, serverNow, getServerOffset,
  phaseHeadline, roomOccupants, questionNo, nextRoom, basecampRoom, FLOOR, isRestRoom,
} from './rotation-engine.js';
import { BellBox, createBellWatcher, BELL_KINDS, BELL_LABELS, DEFAULT_BELL_SECONDS } from './audio.js';
import { Announcer } from './voice.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ss = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { sessionStorage.setItem(k, v); } catch {} } };
const ls = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

const S = {
  config: normalizeConfig(null), configLoaded: false, configSynced: false, configExists: false, configError: null,
  phases: buildPhases(), live: null, liveLoaded: false, synced: false,
  rooms: new Map(), images: new Map(), unlocked: false, tab: 'control',
  adminSound: ls.get('cosmic_admin_sound') !== '0', adminVoice: ls.get('cosmic_admin_voice') !== '0', busy: new Set(), pending: null, audio: {}, audioBusy: null, audioKind: null,
};

showConfigWarning();
startClockSync();

// -------------------------------------------------------------------- toast --
function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  const col = kind === 'error' ? 'bg-nova text-white' : kind === 'ok' ? 'bg-aqua text-ink-900' : 'bg-ink-700 text-white';
  el.className = `${col} px-4 py-2.5 rounded-xl shadow-xl text-sm font-semibold fade-in`;
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3000);
}

// -------------------------------------------------------------------- audio --
const bells = new BellBox();
const announcer = new Announcer();
// bell first, then the spoken announcement
const watchBells = createBellWatcher(bells, () => !S.adminSound, {
  announcer, isVoiceMuted: () => !S.adminVoice, getLines: () => S.config.voiceLines,
});
document.addEventListener('pointerdown', () => bells.unlock(), { capture: true });

// ---------------------------------------------------------------- pin gate --
function updatePinGate() {
  const input = $('pinInput'), btn = $('pinBtn'), st = $('pinStatus');
  st.classList.toggle('text-nova', !!S.configError);
  if (S.configError) { st.textContent = 'Tidak dapat terhubung ke Firestore. Periksa js/firebase-config.js & rules.'; return; }
  if (!S.configLoaded) return;
  input.disabled = false; btn.disabled = false;
  st.textContent = S.configExists ? 'Masukkan PIN operator.' : 'Belum ada konfigurasi — PIN default 2026.';
  if (!S.unlocked) input.focus();
}
$('pinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = String(S.config.pin ?? '2026');
  if ($('pinInput').value.trim() === pin) { ss.set('cosmic_admin_ok', '1'); unlock(); }
  else { const f = $('pinForm'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); $('pinInput').value = ''; }
});
function unlock() {
  S.unlocked = true;
  $('pinModal').classList.add('hidden'); $('app').classList.remove('hidden');
  bells.unlock();
  buildStatic(); renderAll(); renderAudio(); maybeInit();
}
$('lockBtn').addEventListener('click', () => { try { sessionStorage.removeItem('cosmic_admin_ok'); } catch {} location.reload(); });

// First run: create the docs so everything is editable in the Firestore console.
let initDone = false;
async function maybeInit() {
  // Only initialise from SERVER-confirmed snapshots, never from an empty offline cache (would overwrite real data).
  if (initDone || !S.unlocked || !S.synced || !S.configSynced || !S.liveLoaded) return;
  initDone = true;
  try {
    if (S.configLoaded && !S.configExists) await setDoc(configRef(), { ...DEFAULT_CONFIG, createdAt: Date.now() });
    if (S.liveLoaded && !S.live) await setDoc(liveRef(), { ...DEFAULT_LIVE, updatedAt: serverNow() });
  } catch (e) { console.error(e); }
}

// ----------------------------------------------------------- subscriptions --
subscribeConfig((cfg, meta, _s, err) => {
  if (err) { S.configError = err; updatePinGate(); return; }
  S.configLoaded = true; S.configExists = !!cfg; S.configError = null;
  if (meta && !meta.fromCache) S.configSynced = true;
  if (cfg) {
    S.config = normalizeConfig(cfg);
    S.phases = buildPhases(S.config.durations, S.config.order);
    announcer.rate = S.config.voiceRate;
  }
  updatePinGate();
  if (S.unlocked) { fillConfigForm(false); renderAll(); }
  if (meta && !meta.fromCache) maybeInit();
  if (!S.unlocked && ss.get('cosmic_admin_ok') === '1') unlock();
});
subscribeLive((live, meta) => {
  S.live = live; S.liveLoaded = true;
  if (meta && !meta.fromCache) { S.synced = true; maybeInit(); }
  if (S.unlocked) renderAll();
});
onSnapshot(collection(db, 'rooms'), (snap) => {
  snap.docChanges().forEach((ch) => { if (ch.type === 'removed') S.rooms.delete(ch.doc.id); else S.rooms.set(ch.doc.id, ch.doc.data()); });
  if (S.unlocked) renderMatrix();
}, (e) => console.error('[rooms]', e));
watchQuestionImages((map) => { S.images = map; if (S.unlocked && S.tab === 'soal') renderUploader(); });

// -------------------------------------------------------------- live writes --
const curLive = () => ({ ...DEFAULT_LIVE, ...(S.live || {}) });

/** Atomic read-modify-write of competition/liveState. fn(cur, now, phases) -> patch | null */
async function mutate(fn) {
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(liveRef());
      const cur = { ...DEFAULT_LIVE, ...(snap.exists() ? snap.data() : {}) };
      const patch = fn(cur, serverNow(), S.phases);
      if (!patch) return;
      tx.set(liveRef(), { ...cur, ...patch, seq: (cur.seq || 0) + 1, updatedAt: serverNow() });
    });
    return true;
  } catch (e) { console.error(e); toast('Gagal menulis ke Firestore: ' + (e.code || e.message), 'error'); return false; }
}

/** Patch that moves to phase `idx` (>= phases.length means finished). */
function gotoPhase(cur, idx, now, phases, { keepFrozen = true, chainFrom = null } = {}) {
  if (idx >= phases.length) return { phaseIndex: phases.length, phaseEndTime: 0, phaseDurationMs: 0, isFrozen: false, frozenKind: null, remainingOnFreeze: 0 };
  const dur = phases[idx].duration * 1000;
  if (cur.isFrozen && keepFrozen) return { phaseIndex: idx, phaseDurationMs: dur, remainingOnFreeze: dur, phaseEndTime: 0 };
  // Auto-advance chains from the previous end time so phases never drift against each other.
  const base = chainFrom != null && now - chainFrom < 3000 ? chainFrom : now;
  return { phaseIndex: idx, phaseDurationMs: dur, phaseEndTime: base + dur, isFrozen: false, frozenKind: null, remainingOnFreeze: 0 };
}

const actions = {
  start: async () => {
    const st = liveStatus(S.live, S.phases);
    if ((st === 'running' || st === 'paused' || st === 'frozen') || (st === 'finished' && !confirm('Acara sudah selesai. Mulai ulang dari awal?'))) return;
    await mutate((cur, now, ph) => gotoPhase(cur, 0, now, ph, { keepFrozen: false }));
  },
  pause: () => mutate((cur, now) => {
    if (cur.phaseIndex < 0 || cur.phaseIndex >= S.phases.length) return null;
    if (cur.isFrozen) return { isFrozen: false, frozenKind: null, phaseEndTime: now + cur.remainingOnFreeze, remainingOnFreeze: 0 };
    return { isFrozen: true, frozenKind: 'pause', remainingOnFreeze: Math.max(0, cur.phaseEndTime - now) };
  }),
  freeze: () => mutate((cur, now) => {
    if (cur.phaseIndex < 0 || cur.phaseIndex >= S.phases.length) return null;
    if (cur.isFrozen && cur.frozenKind === 'freeze') return { isFrozen: false, frozenKind: null, phaseEndTime: now + cur.remainingOnFreeze, remainingOnFreeze: 0 };
    if (cur.isFrozen) return { frozenKind: 'freeze' };
    return { isFrozen: true, frozenKind: 'freeze', remainingOnFreeze: Math.max(0, cur.phaseEndTime - now) };
  }),
  next: () => mutate((cur, now, ph) => (cur.phaseIndex < 0 || cur.phaseIndex >= ph.length) ? null : gotoPhase(cur, cur.phaseIndex + 1, now, ph)),
  prev: () => mutate((cur, now, ph) => {
    if (cur.phaseIndex < 0) return null;
    return gotoPhase(cur, Math.max(0, Math.min(cur.phaseIndex, ph.length) - 1), now, ph);
  }),
  jump: (i) => mutate((cur, now, ph) => gotoPhase(cur, i, now, ph)),
  adjust: (sec) => mutate((cur, now, ph) => {
    if (cur.phaseIndex < 0 || cur.phaseIndex >= ph.length) return null;
    const d = sec * 1000;
    if (cur.isFrozen) {
      const rem = Math.max(0, cur.remainingOnFreeze + d);
      return { remainingOnFreeze: rem, phaseDurationMs: Math.max(rem, (cur.phaseDurationMs || 0) + d) };
    }
    const rem = Math.max(0, Math.max(0, cur.phaseEndTime - now) + d);
    return { phaseEndTime: now + rem, phaseDurationMs: Math.max(rem, (cur.phaseDurationMs || 0) + d) };
  }),
  auto: (on) => mutate(() => ({ autoAdvance: on })),
  ifpSound: (on) => mutate(() => ({ ifpMuted: !on })),
  ifpVoice: (on) => mutate(() => ({ voiceMuted: !on })),
  reset: () => mutate(() => ({ phaseIndex: -1, phaseEndTime: 0, phaseDurationMs: 0, isFrozen: false, frozenKind: null, remainingOnFreeze: 0 })),
};

// Auto-advance engine: only the admin tab runs it. Transaction re-checks so two admin tabs can't double-advance.
let advancing = false;
setInterval(() => {
  const l = S.live;
  if (!S.unlocked || !l || !S.synced || advancing) return;
  if (!l.autoAdvance || l.isFrozen || l.phaseIndex < 0 || l.phaseIndex >= S.phases.length) return;
  if (serverNow() < l.phaseEndTime) return;
  advancing = true;
  const from = l.phaseIndex;
  mutate((cur, now, ph) => {
    if (cur.phaseIndex !== from || cur.isFrozen || !cur.autoAdvance || now < cur.phaseEndTime) return null;
    return gotoPhase(cur, from + 1, now, ph, { chainFrom: cur.phaseEndTime });
  }).finally(() => { advancing = false; });
}, 250);

// ---------------------------------------------------------------- static UI --
const DUR_FIELDS = [
  ['intro', 'Intro / Pengarahan'], ['pindahAwal', 'Pindah Pos Awal'], ['soal', 'Pengerjaan Soal (per putaran)'],
  ['pindah', 'Pindah Pos (per putaran)'], ['transisi', 'Kembali ke Basecamp (setelah Isian Singkat)'], ['uraian', 'Ronde Uraian'], ['penutupan', 'Penutupan'],
];
const VOICE_FIELDS = [
  ['intro', 'Intro dimulai'], ['pindahAwal', 'Pindah pos awal (setelah Intro)'], ['pindahAwalSetelahUraian', 'Pindah pos awal (setelah Ronde Uraian)'],
  ['putaranMulai', 'Putaran dimulai — {n}'], ['putaranSelesai', 'Putaran selesai, pindah pos — {n}'], ['isianSelesai', 'Putaran terakhir selesai, kembali ke basecamp'],
  ['uraianMulai', 'Ronde Uraian dimulai'], ['penutupanSetelahUraian', 'Penutupan (setelah Ronde Uraian)'], ['penutupanSetelahIsian', 'Penutupan (setelah Isian Singkat)'],
  ['selesai', 'Acara selesai'], ['warn', 'Peringatan 30 detik'],
];
let staticBuilt = false;
function buildStatic() {
  if (staticBuilt) return; staticBuilt = true;
  $('durFields').innerHTML = DUR_FIELDS.map(([k, l]) => `<label class="block"><span class="text-xs font-bold text-ink-300">${l}</span><input data-dur="${k}" class="field mono mt-1" placeholder="mm:ss"></label>`).join('');
  $('durFields').addEventListener('input', updateDurTotal);
  const miniBtns = (key) => `<details class="w-full mt-1"><summary class="text-xs text-ink-300 cursor-pointer">Rekaman berbeda per putaran (opsional)</summary>
      <div class="mt-1 grid grid-cols-2 sm:grid-cols-4 gap-1.5">${Array.from({ length: 12 }, (_, i) => i + 1).map((n) => `<div class="flex items-center gap-1 text-xs" data-vrow="v_${key}_${n}">
        <span class="w-14 font-semibold">Putaran ${n}</span><button class="btn btn-ghost !py-0.5 !px-2" data-vup="v_${key}_${n}" title="Unggah">⬆</button><button class="btn btn-ghost !py-0.5 !px-2" data-vplay="v_${key}_${n}" title="Putar">▶</button><button class="btn btn-ghost !py-0.5 !px-2 text-nova" data-vdel="v_${key}_${n}" title="Hapus">🗑</button><span data-vstat="v_${key}_${n}" class="text-aqua"></span></div>`).join('')}</div></details>`;
  $('voiceLines').innerHTML = VOICE_FIELDS.map(([k, l]) => `<div class="rounded-xl bg-white/[.04] border border-white/10 p-2.5">
      <div class="flex flex-wrap items-center gap-2" data-vrow="v_${k}">
        <span class="w-full sm:w-64 text-xs font-bold text-ink-300">${l}</span>
        <input data-vl="${k}" class="field flex-1 min-w-[14rem]">
        <button class="btn btn-ghost !py-1.5 !px-3 text-sm" data-vtest="${k}">▶ Tes</button>
        <button class="btn btn-star !py-1.5 !px-3 text-sm" data-vup="v_${k}">⬆ Unggah suara</button>
        <button class="btn btn-ghost !py-1.5 !px-3 text-sm text-nova" data-vdel="v_${k}">🗑</button>
        <span data-vstat="v_${k}" class="w-full text-xs"></span></div>
      ${/\{n\}/.test(l) ? miniBtns(k) : ''}</div>`).join('');
  refreshVoiceList();
  fillConfigForm(true);
}
function fillConfigForm(force) {
  if (!staticBuilt) return;
  if (!force && document.activeElement && $('tab-config').contains(document.activeElement)) return; // don't clobber typing
  document.querySelectorAll('[data-dur]').forEach((i) => { i.value = formatClock(S.config.durations[i.dataset.dur] * 1000); });
  $('pinField').value = S.config.pin ?? '2026';
  document.querySelectorAll('[name=order]').forEach((r) => { r.checked = r.value === S.config.order; });
  document.querySelectorAll('[data-vl]').forEach((i) => { i.value = S.config.voiceLines[i.dataset.vl] ?? ''; });
  $('voiceRate').value = S.config.voiceRate; $('voiceRateVal').textContent = Number(S.config.voiceRate).toFixed(2);
  $('rulesField').value = S.config.briefingRules.join('\n');
  updateDurTotal();
}
function readDurations() {
  const d = {};
  for (const i of document.querySelectorAll('[data-dur]')) {
    const v = parseDuration(i.value);
    if (!Number.isFinite(v) || v < 5) return null;
    d[i.dataset.dur] = v;
  }
  return d;
}
function updateDurTotal() {
  const d = readDurations();
  $('durTotal').textContent = d ? `Total acara ≈ ${formatClock(totalSeconds(buildPhases(d)) * 1000)} (jam:menit:detik, ${buildPhases(d).length} fase)` : 'Ada durasi yang tidak valid (minimal 5 detik).';
}
const isLive = () => ['running', 'paused', 'frozen'].includes(liveStatus(S.live, S.phases));
async function saveConfig() {
  const durations = readDurations();
  if (!durations) return toast('Durasi tidak valid. Gunakan mm:ss.', 'error');
  const pin = $('pinField').value.trim();
  if (pin.length < 3) return toast('PIN minimal 3 karakter.', 'error');
  const briefingRules = $('rulesField').value.split('\n').map((x) => x.trim()).filter(Boolean);
  const order = document.querySelector('[name=order]:checked')?.value || S.config.order;
  if (order !== S.config.order && isLive()) return toast('Urutan ronde hanya bisa diubah sebelum acara dimulai (atau setelah Reset acara).', 'error');
  const voiceLines = {};
  document.querySelectorAll('[data-vl]').forEach((i) => { voiceLines[i.dataset.vl] = i.value.trim() || DEFAULT_VOICE_LINES[i.dataset.vl]; });
  const voiceRate = parseFloat($('voiceRate').value) || 0.95;
  try { await setDoc(configRef(), { durations, pin, briefingRules, order, voiceLines, voiceRate, updatedAt: Date.now() }, { merge: true }); toast('Pengaturan tersimpan ✔', 'ok'); }
  catch (e) { toast('Gagal menyimpan: ' + e.message, 'error'); }
}
document.querySelectorAll('[data-save]').forEach((b) => b.addEventListener('click', saveConfig));

// ---- voice: device voice picker, rate, per-line test
function refreshVoiceList() {
  const sel = $('voiceSel'); if (!sel) return;
  const ids = announcer.indonesianVoices(), others = announcer.voices.filter((v) => !ids.includes(v));
  const opt = (v) => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · online'}</option>`;
  sel.innerHTML = `<option value="">Otomatis (voice Indonesia terbaik)</option>${ids.length ? `<optgroup label="Indonesia">${ids.map(opt).join('')}</optgroup>` : ''}${others.length ? `<optgroup label="Bahasa lain">${others.map(opt).join('')}</optgroup>` : ''}`;
  sel.value = announcer.voiceURI && announcer.voices.some((v) => v.voiceURI === announcer.voiceURI) ? announcer.voiceURI : '';
  const st = $('voiceStatus');
  if (!announcer.supported) { st.innerHTML = '<span class="text-nova font-semibold">Browser ini tidak mendukung suara (Web Speech). Pakai Chrome atau Edge.</span>'; return; }
  st.innerHTML = ids.length
    ? `<span class="text-aqua font-semibold">✔ ${ids.length} voice Indonesia terdeteksi di perangkat ini.</span>`
    : '<span class="text-star font-semibold">⚠ Tidak ada voice Indonesia di perangkat ini</span> — suara akan terdengar beraksen asing. Windows: Settings → Time &amp; language → Speech → Add voices → Indonesian. Android: Google Text-to-speech → Install voice data → Indonesia. Kolom “Matriks Ruangan” menandai IFP yang belum punya voice Indonesia.';
}
announcer.synth?.addEventListener?.('voiceschanged', refreshVoiceList);
$('voiceSel').addEventListener('change', (e) => announcer.setVoiceURI(e.target.value));
$('voiceRate').addEventListener('input', (e) => { $('voiceRateVal').textContent = Number(e.target.value).toFixed(2); announcer.rate = parseFloat(e.target.value); });
const voiceKindsFor = (key) => [`v_${key}_1`, `v_${key}`];
function refreshVoiceFiles() {
  document.querySelectorAll('[data-vstat]').forEach((el) => {
    const k = el.dataset.vstat, m = S.audio[k], busy = S.audioBusy === k;
    const info = bells.customInfo(k);
    const top = !/_\d+$/.test(k);
    el.innerHTML = busy ? 'Mengunggah…'
      : m ? (top ? `<span class="text-aqua font-semibold">🎙 Rekaman:</span> ${esc(m.name)} · ${info ? info.duration.toFixed(1) + ' dtk' : 'memuat…'} <span class="text-ink-300">(dipakai menggantikan suara komputer)</span>` : '✔')
      : (top ? '<span class="text-ink-300">Belum ada rekaman — memakai suara komputer dari teks di atas.</span>' : '');
  });
  document.querySelectorAll('[data-vdel]').forEach((b) => { b.disabled = !S.audio[b.dataset.vdel]; });
}
$('voiceLines').addEventListener('click', async (e) => {
  const up = e.target.closest('[data-vup]'), del = e.target.closest('[data-vdel]'), pl = e.target.closest('[data-vplay]'), b = e.target.closest('[data-vtest]');
  if (up) { S.audioKind = up.dataset.vup; $('audioPick').click(); return; }
  if (pl) { await bells.unlock(); bells.play(pl.dataset.vplay); return; }
  if (del) {
    if (!confirm('Hapus rekaman ini? Layar akan memakai suara komputer lagi.')) return;
    try { await deleteAudio(del.dataset.vdel); toast('Rekaman dihapus ✔', 'ok'); } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (!b) return;
  await bells.unlock();
  const rec = voiceKindsFor(b.dataset.vtest).find((k) => bells.custom[k]);
  if (rec) { bells.play(rec); return; }
  announcer.rate = parseFloat($('voiceRate').value) || announcer.rate;
  if (!announcer.speak(document.querySelector(`[data-vl="${b.dataset.vtest}"]`).value.replace(/\{n\}/g, '1'))) toast('Browser tidak dapat membacakan suara.', 'error');
});
$('btnVoiceDefaults').addEventListener('click', () => {
  document.querySelectorAll('[data-vl]').forEach((i) => { i.value = DEFAULT_VOICE_LINES[i.dataset.vl]; });
  $('voiceRate').value = 0.95; $('voiceRateVal').textContent = '0.95';
});
$('btnDefaults').addEventListener('click', () => {
  document.querySelectorAll('[data-dur]').forEach((i) => { i.value = formatClock(DEFAULT_CONFIG.durations[i.dataset.dur] * 1000); });
  $('rulesField').value = DEFAULT_CONFIG.briefingRules.join('\n'); updateDurTotal();
});

document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => {
  S.tab = b.dataset.tab;
  document.querySelectorAll('.tab-btn').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  ['control', 'soal', 'config'].forEach((t) => $('tab-' + t).classList.toggle('hidden', t !== S.tab));
  if (S.tab === 'soal') renderUploader();
  if (S.tab === 'config') refreshVoiceList();
}));

// ------------------------------------------------------------ control wiring --
$('btnStart').onclick = actions.start;
$('btnPause').onclick = actions.pause;
$('btnPrev').onclick = actions.prev;
$('btnNext').onclick = actions.next;
$('btnFreeze').onclick = actions.freeze;
$('chkAuto').onchange = (e) => actions.auto(e.target.checked);
$('chkIfpSound').onchange = (e) => actions.ifpSound(e.target.checked);
$('chkAdminSound').onchange = (e) => { S.adminSound = e.target.checked; ls.set('cosmic_admin_sound', S.adminSound ? '1' : '0'); };
$('chkIfpVoice').onchange = (e) => actions.ifpVoice(e.target.checked);
$('chkAdminVoice').onchange = (e) => { S.adminVoice = e.target.checked; ls.set('cosmic_admin_voice', S.adminVoice ? '1' : '0'); if (!S.adminVoice) announcer.cancel(); };
document.querySelectorAll('[data-adj]').forEach((b) => b.addEventListener('click', () => actions.adjust(+b.dataset.adj)));
$('btnAdj').onclick = () => {
  const v = parseSignedSeconds($('adjInput').value);
  if (!Number.isFinite(v) || v === 0) return toast('Masukkan angka detik, mis. +45 atau -10.', 'error');
  actions.adjust(v); $('adjInput').value = '';
};
$('adjInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnAdj').click(); });
$('btnJump').onclick = () => {
  const i = +$('jumpSel').value;
  if (confirm(`Loncat ke "${S.phases[i]?.label}"? Semua layar akan langsung berpindah.`)) actions.jump(i);
};
$('btnReset').onclick = () => { if (confirm('Reset acara ke kondisi BELUM DIMULAI untuk semua layar?')) actions.reset(); };
document.querySelectorAll('[data-bell]').forEach((b) => b.addEventListener('click', async () => { await bells.unlock(); bells.play(b.dataset.bell); }));
$('strip').addEventListener('click', (e) => {
  const b = e.target.closest('[data-i]');
  if (b && confirm(`Loncat ke "${S.phases[+b.dataset.i].label}"?`)) actions.jump(+b.dataset.i);
});

// ------------------------------------------------------------------- render --
const PILL = {
  idle: ['BELUM MULAI', 'bg-white/10 text-white'], running: ['BERJALAN', 'bg-aqua text-ink-900'],
  paused: ['DIJEDA', 'bg-star text-ink-900'], frozen: ['DITAHAN', 'bg-nova text-white'], finished: ['SELESAI', 'bg-iris text-white'],
};
let stripKey = '';
function renderAll() {
  const live = curLive(), st = liveStatus(S.live, S.phases), idx = live.phaseIndex;
  const phase = S.phases[idx];

  const [pt, pc] = PILL[st];
  $('stPill').textContent = pt; $('stPill').className = `px-3 py-1 rounded-full text-xs font-extrabold tracking-widest ${pc}`;
  $('stSection').textContent = st === 'idle' ? 'SIAP' : st === 'finished' ? 'ACARA' : phase.section === 'isian' ? `ISIAN SINGKAT · FASE ${idx + 1}/${S.phases.length}` : `FASE ${idx + 1}/${S.phases.length}`;
  $('stTitle').textContent = st === 'idle' ? 'Belum dimulai' : st === 'finished' ? 'Acara selesai 🎉' : phaseHeadline(phase);
  const nx = S.phases[idx + 1];
  $('stNext').innerHTML = st === 'idle' ? `Fase pertama: <b class="text-white">${esc(S.phases[0].label)}</b> (${formatClock(S.phases[0].duration * 1000)})`
    : st === 'finished' ? '' : nx ? `Berikutnya: <b class="text-white">${esc(nx.label)}</b> (${formatClock(nx.duration * 1000)})` : 'Berikutnya: <b class="text-white">acara selesai</b>';

  $('btnStart').disabled = !(st === 'idle' || st === 'finished');
  $('btnPause').disabled = !(st === 'running' || st === 'paused' || st === 'frozen');
  $('btnPause').textContent = st === 'paused' || st === 'frozen' ? '▶ RESUME' : '⏸ PAUSE';
  $('btnPrev').disabled = st === 'idle';
  $('btnNext').disabled = !(st === 'running' || st === 'paused' || st === 'frozen');
  $('btnFreeze').disabled = !(st === 'running' || st === 'paused' || st === 'frozen');
  $('btnFreeze').textContent = st === 'frozen' ? '▶ LANJUTKAN WAKTU' : '⛔ FREEZE / TAHAN WAKTU';
  $('btnFreeze').className = `btn w-full !py-4 text-lg tracking-wide ${st === 'frozen' ? 'btn-aqua' : 'btn-nova'}`;
  document.querySelectorAll('[data-adj],#btnAdj').forEach((b) => { b.disabled = !(st === 'running' || st === 'paused' || st === 'frozen'); });
  $('chkAuto').checked = !!live.autoAdvance;
  $('chkIfpSound').checked = !live.ifpMuted;
  $('chkIfpVoice').checked = !live.voiceMuted;
  const lockOrder = isLive();
  document.querySelectorAll('[name=order]').forEach((r) => { r.disabled = lockOrder; });
  $('orderNote').innerHTML = lockOrder
    ? '<span class="text-star font-semibold">🔒 Acara sedang berjalan — urutan ronde terkunci.</span> Gunakan “Reset acara” (tab Kontrol) bila perlu mengubahnya.'
    : `<span class="text-ink-200">Urutan aktif: <b class="text-white">${ORDERS[S.config.order].short}</b>. Simpan pengaturan agar berlaku di semua layar.</span>`;
  $('stripLegend').textContent = `Urutan: Intro → ${S.config.order === 'uraian-first' ? 'Ronde Uraian → Ronde Isian Singkat (12 putaran)' : 'Ronde Isian Singkat (12 putaran) → Ronde Uraian'} → Penutupan`;

  const sel = $('jumpSel');
  if (sel.options.length !== S.phases.length || sel.dataset.sig !== S.phases.map((p) => p.label).join('|')) {
    sel.innerHTML = S.phases.map((p, i) => `<option value="${i}">${i + 1}. ${esc(p.label)}</option>`).join('');
    sel.dataset.sig = S.phases.map((p) => p.label).join('|');
  }
  if (document.activeElement !== sel && idx >= 0 && idx < S.phases.length) sel.value = String(idx);

  // progress strip (segments proportional to duration)
  const key = `${idx}|${S.phases.length}|${totalSeconds(S.phases)}|${S.config.order}`;
  if (key !== stripKey) {
    stripKey = key;
    $('strip').innerHTML = S.phases.map((p, i) => {
      const cls = i < idx ? 'bg-aqua/50' : i === idx ? 'bg-star' : (p.type === 'URAIAN' ? 'bg-iris/45' : p.type === 'SOAL' ? 'bg-white/20' : 'bg-white/10');
      return `<button data-i="${i}" title="${i + 1}. ${esc(p.label)} (${formatClock(p.duration * 1000)})" class="${cls} rounded-[3px] hover:bg-white/40 transition" style="flex:${p.duration} 1 0;min-width:3px"></button>`;
    }).join('');
  }
  renderMatrix();
}

let lastBig = '';
function frame() {
  if (S.unlocked) {
    const rem = remainingMs(S.live, serverNow());
    const st = liveStatus(S.live, S.phases);
    let txt = '--:--', color = '#fff', pct = 0;
    if (st === 'finished') txt = '00:00';
    else if (st !== 'idle') {
      txt = formatClock(rem);
      const ph = S.phases[S.live.phaseIndex];
      const dur = S.live.phaseDurationMs || ph.duration * 1000;
      pct = dur > 0 ? Math.max(0, Math.min(1, rem / dur)) : 0;
      if (st === 'frozen') color = '#FF5C6C'; else if (st === 'paused') color = '#FFB84D';
      else if (rem <= 30000) color = '#FF5C6C'; else if (rem <= 60000) color = '#FFB84D';
    }
    if (txt !== lastBig) { $('bigTimer').textContent = txt; lastBig = txt; }
    $('bigTimer').style.color = color;
    $('bar').style.transform = `scaleX(${pct})`;
    $('bar').style.backgroundColor = color === '#fff' ? '#3DDBC0' : color;
    if (S.synced && S.live) watchBells(S.live, S.phases, rem);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// -------------------------------------------------------------- room matrix --
function renderMatrix() {
  const st = liveStatus(S.live, S.phases);
  const phase = (st === 'idle' || st === 'finished') ? null : S.phases[S.live.phaseIndex];
  const now = serverNow();
  let online = 0;
  $('matrix').innerHTML = ROOM_IDS.map((id) => {
    const hb = S.rooms.get(id);
    const age = hb && hb.lastSeenMs ? now - hb.lastSeenMs : Infinity;
    const isOn = age < 15000; if (isOn) online++;
    const dot = hb && hb.lastSeenMs ? (isOn ? 'bg-aqua shadow-[0_0_10px_#3DDBC0]' : 'bg-nova') : 'bg-white/30';
    const bc = BASECAMPS[id];
    const badge = bc ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold" style="background:${SUBJECTS[bc].color}26;color:${SUBJECTS[bc].color}">Basecamp ${SUBJECTS[bc].label}</span>`
      : `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-white/10 text-ink-200">${isRestRoom(id) ? 'Pos Jeda' : 'Pos Soal'}</span>`;
    const occ = roomOccupants(id, phase).map((g) => {
      let extra = '';
      if (phase.type === 'SOAL') { const q = questionNo(g, phase.round); extra = q ? ` · Soal ${q}/10` : ' · Jeda'; }
      else if (phase.type === 'PINDAH') extra = ` → ${nextRoom(id)}`;
      else if (phase.type === 'TRANSISI') extra = ` → ${basecampRoom(g.subject)}`;
      return `<div class="flex items-center gap-1.5 text-sm font-semibold"><i class="w-2 h-2 rounded-full inline-block" style="background:${SUBJECTS[g.subject].color}"></i>${g.label}<span class="text-ink-300 font-medium">${extra}</span></div>`;
    }).join('') || `<div class="text-sm text-ink-300">${phase ? (bc || phase.section === 'isian' ? '—' : 'Tidak digunakan') : '—'}</div>`;
    const meta = !hb || !hb.lastSeenMs ? 'Belum pernah terhubung'
      : `${isOn ? 'terakhir' : 'putus'} ${Math.max(0, Math.round(age / 1000))}d lalu${hb.imgs != null ? ` · ${hb.imgs} gambar` : ''}${hb.muted ? ' · 🔇' : ''}${hb.wakeLock === false ? ' · ⚠ wake-lock' : ''}${hb.idVoice === false ? ' · ⚠ tanpa voice Indonesia' : ''}`;
    return `<div class="glass p-3.5 ${hb && hb.lastSeenMs && !isOn ? 'ring-1 ring-nova/60' : ''}">
      <div class="flex items-center justify-between"><div class="text-2xl font-extrabold">${id}</div><div class="flex items-center gap-2 text-[11px] text-ink-300 font-semibold">Lt.${FLOOR[id]}<i class="w-3 h-3 rounded-full ${dot}"></i></div></div>
      <div class="mt-1">${badge}</div>
      <div class="mt-2 space-y-0.5 min-h-[2.6rem]">${occ}</div>
      <div class="mt-2 text-[11px] text-ink-300">${meta}</div></div>`;
  }).join('');
  $('onlineCount').textContent = `${online}/12 online`;
  $('onlineCount').className = `px-3 py-1 rounded-full font-semibold ${online === 12 ? 'bg-aqua/20 text-aqua' : online === 0 ? 'bg-white/10' : 'bg-star/20 text-star'}`;
  $('clockOff').textContent = `offset ${Math.round(getServerOffset())} ms`;
}
setInterval(() => { if (S.unlocked) renderMatrix(); }, 1000);

// ----------------------------------------------------------------- uploader --
const MAX_B64 = 950000; // keep each Firestore document under the 1 MiB limit
const slotLabel = (s) => s[0] === 'r' ? `Soal ${s.slice(1)} (ruang P${s.slice(1)})` : `Uraian ${s.slice(1)}`;

function renderUploader() {
  $('uploader').innerHTML = SUBJECT_IDS.map((sid) => {
    const sj = SUBJECTS[sid];
    const filled = ROUND1_SLOTS.filter((s) => S.images.has(imageKey(sid, s))).length;
    const slot = (s) => {
      const k = imageKey(sid, s), img = S.images.get(k), busy = S.busy.has(k);
      return `<div data-slot="${s}" data-subject="${sid}" class="slot relative aspect-[4/3] rounded-xl border ${img ? 'border-white/15' : 'border-dashed border-white/25'} bg-white/[.03] overflow-hidden cursor-pointer group transition">
        ${img ? `<img src="${img.data}" loading="lazy" decoding="async" class="w-full h-full object-cover" alt="">` :
          `<div class="absolute inset-0 flex flex-col items-center justify-center text-ink-300 text-xs gap-1"><span class="text-xl">＋</span>${slotLabel(s)}</div>`}
        <span class="absolute left-1.5 top-1.5 px-1.5 py-0.5 rounded bg-ink-900/85 text-[10px] font-bold ${s[0] === 'e' ? 'text-iris' : 'text-star'}">${s[0] === 'r' ? 'R' : 'E'}${s.slice(1)}</span>
        ${img ? `<span class="absolute right-1.5 bottom-1.5 px-1.5 py-0.5 rounded bg-ink-900/85 text-[10px] mono text-ink-200">${Math.round((img.bytes || 0) / 1024)}KB</span>
          <button data-del class="absolute right-1.5 top-1.5 w-6 h-6 rounded-full bg-nova text-white text-xs font-bold opacity-0 group-hover:opacity-100 transition">✕</button>` : ''}
        ${busy ? '<div class="absolute inset-0 bg-ink-900/80 flex items-center justify-center text-sm font-bold text-star">Mengunggah…</div>' : ''}
      </div>`;
    };
    return `<div class="glass p-4" data-card="${sid}">
      <div class="flex flex-wrap items-center gap-3 mb-3">
        <span class="w-3 h-3 rounded-full" style="background:${sj.color}"></span>
        <h3 class="text-lg font-extrabold">${sj.label}</h3>
        <span class="text-sm ${filled === 10 ? 'text-aqua' : 'text-ink-300'} font-semibold">${filled}/10 soal terisi</span>
        <div data-bulk="${sid}" class="ml-auto px-4 py-2 rounded-xl border border-dashed border-white/25 text-sm text-ink-200 cursor-pointer hover:bg-white/5">⇪ Unggah massal (seret banyak file)</div>
      </div>
      <div class="text-[11px] font-bold tracking-widest text-star mb-1.5">RONDE 1 · SOAL 1–10 (SOAL N SELALU DI RUANG PN)</div>
      <div class="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-10 gap-2">${ROUND1_SLOTS.map(slot).join('')}</div>
    </div>`;
  }).join('');
}

let _webp = null;
const supportsWebp = () => _webp ?? (_webp = document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp'));

async function loadBitmap(file) {
  if (window.createImageBitmap) { try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {} }
  return await new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => { res(im); URL.revokeObjectURL(url); };
    im.onerror = () => { rej(new Error('File bukan gambar yang valid')); URL.revokeObjectURL(url); };
    im.src = url;
  });
}
/** Resize to max width 1280, encode WebP (or JPEG) at q=0.8, shrink further only if the doc would exceed 1 MiB. */
async function compressImage(file) {
  const bmp = await loadBitmap(file);
  const sw = bmp.width || bmp.naturalWidth, sh = bmp.height || bmp.naturalHeight;
  const k = Math.min(1, 1280 / sw);
  let w = Math.round(sw * k), h = Math.round(sh * k), q = 0.8;
  const mime = supportsWebp() ? 'image/webp' : 'image/jpeg';
  const canvas = document.createElement('canvas');
  for (let i = 0; i < 10; i++) {
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    const data = canvas.toDataURL(mime, q);
    if (data.length <= MAX_B64) return { data, mime, w, h, bytes: Math.round(data.length * 0.75) };
    if (q > 0.5) q -= 0.1; else { w = Math.round(w * 0.85); h = Math.round(h * 0.85); }
  }
  throw new Error('Gambar terlalu besar untuk dikompres');
}

async function uploadOne(subject, slot, file) {
  const key = imageKey(subject, slot);
  S.busy.add(key); renderUploader();
  try {
    const img = await compressImage(file);
    await setDoc(doc(db, 'questions', subject, 'images', slot), { ...img, name: file.name, updatedAt: Date.now() });
    await setDoc(doc(db, 'questions', subject), { subject, updatedAt: Date.now() }, { merge: true });
    return true;
  } catch (e) { toast(`${SUBJECTS[subject].label} ${slotLabel(slot)}: ${e.message}`, 'error'); return false; }
  finally { S.busy.delete(key); renderUploader(); }
}
async function uploadMany(subject, slots, files) {
  let ok = 0;
  for (let i = 0; i < files.length && i < slots.length; i++) {
    if (files.length > 1) toast(`Mengunggah ${i + 1}/${Math.min(files.length, slots.length)}…`);
    if (await uploadOne(subject, slots[i], files[i])) ok++;
  }
  if (ok) toast(`${ok} gambar tersimpan ✔`, 'ok');
  if (files.length > slots.length) toast(`${files.length - slots.length} file diabaikan (slot kosong tidak cukup).`, 'error');
}
const emptySlots = (sid) => ROUND1_SLOTS.filter((s) => !S.images.has(imageKey(sid, s)));
const sortFiles = (files) => [...files].filter((f) => f.type.startsWith('image/')).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

const up = $('uploader');
up.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  const slotEl = e.target.closest('[data-slot]');
  const bulk = e.target.closest('[data-bulk]');
  if (del && slotEl) {
    e.stopPropagation();
    if (confirm(`Hapus ${SUBJECTS[slotEl.dataset.subject].label} ${slotLabel(slotEl.dataset.slot)}?`)) {
      try { await deleteDoc(doc(db, 'questions', slotEl.dataset.subject, 'images', slotEl.dataset.slot)); } catch (err) { toast(err.message, 'error'); }
    }
    return;
  }
  const pick = $('filePick');
  if (slotEl) { S.pending = { subject: slotEl.dataset.subject, slot: slotEl.dataset.slot }; pick.multiple = false; pick.click(); }
  else if (bulk) { S.pending = { subject: bulk.dataset.bulk, bulk: true }; pick.multiple = true; pick.click(); }
});
$('filePick').addEventListener('change', async (e) => {
  const files = sortFiles(e.target.files), p = S.pending;
  e.target.value = '';
  if (!p || !files.length) return;
  if (p.bulk) await uploadMany(p.subject, emptySlots(p.subject), files);
  else await uploadMany(p.subject, [p.slot], files.slice(0, 1));
});
['dragover', 'dragenter'].forEach((ev) => up.addEventListener(ev, (e) => {
  e.preventDefault();
  up.querySelectorAll('.drag').forEach((x) => x.classList.remove('drag'));
  e.target.closest('[data-slot],[data-bulk]')?.classList.add('drag');
}));
up.addEventListener('dragleave', (e) => e.target.closest?.('.drag')?.classList.remove('drag'));
up.addEventListener('drop', async (e) => {
  e.preventDefault();
  up.querySelectorAll('.drag').forEach((x) => x.classList.remove('drag'));
  const files = sortFiles(e.dataTransfer.files);
  if (!files.length) return toast('Hanya file gambar yang diterima.', 'error');
  const slotEl = e.target.closest('[data-slot]'), bulk = e.target.closest('[data-bulk]') || e.target.closest('[data-card]');
  if (slotEl) await uploadMany(slotEl.dataset.subject, [slotEl.dataset.slot], files.slice(0, 1));
  else if (bulk) { const sid = bulk.dataset.bulk || bulk.dataset.card; await uploadMany(sid, emptySlots(sid), files); }
});
// a missed drop must not navigate away from the dashboard
['dragover', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => e.preventDefault()));


// -------------------------------------------------------------- custom audio --
watchCustomAudio(async (kind, payload) => {
  S.audio[kind] = payload ? payload.meta : null;
  await bells.setCustom(kind, payload);
  if (S.unlocked) renderAudio();
  refreshVoiceFiles();
});
function renderAudio() {
  $('audioRows').innerHTML = BELL_KINDS.map((k) => {
    const meta = S.audio[k], info = bells.customInfo(k), busy = S.audioBusy === k;
    const status = meta
      ? `<span class="text-aqua font-semibold">Kustom:</span> ${esc(meta.name)} · ${Math.round(meta.bytes / 1024)} KB${info ? ` · ${info.duration.toFixed(1)} dtk` : ' · memuat…'}`
      : `<span class="text-ink-200">Bawaan (sintesis)</span> · ≈ ${DEFAULT_BELL_SECONDS[k]} dtk`;
    return `<div class="rounded-xl bg-white/[.04] border border-white/10 p-3 flex flex-wrap items-center gap-3">
      <div class="min-w-[14rem] flex-1"><div class="font-bold">${BELL_LABELS[k]}</div><div class="text-sm mt-0.5">${busy ? 'Mengunggah…' : status}</div></div>
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-ghost !py-1.5 text-sm" data-aact="test" data-kind="${k}">▶ Tes</button>
        <button class="btn btn-ghost !py-1.5 text-sm" data-aact="stop" data-kind="${k}">⏹ Stop</button>
        <button class="btn btn-star !py-1.5 text-sm" data-aact="pick" data-kind="${k}" ${busy ? 'disabled' : ''}>⬆ Unggah audio</button>
        <button class="btn btn-ghost !py-1.5 text-sm text-nova" data-aact="del" data-kind="${k}" ${meta ? '' : 'disabled'}>🗑 Pakai bawaan</button>
      </div></div>`;
  }).join('');
  refreshVoiceFiles();
}
$('audioRows').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-aact]');
  if (!b) return;
  const kind = b.dataset.kind;
  if (b.dataset.aact === 'test') { await bells.unlock(); bells.play(kind); }
  else if (b.dataset.aact === 'stop') bells.stop();
  else if (b.dataset.aact === 'pick') { S.audioKind = kind; $('audioPick').click(); }
  else if (b.dataset.aact === 'del' && confirm(`Kembalikan "${BELL_LABELS[kind]}" ke bel bawaan di semua layar?`)) {
    try { await deleteAudio(kind); toast('Kembali ke bel bawaan ✔', 'ok'); } catch (err) { toast(err.message, 'error'); }
  }
});
$('audioPick').addEventListener('change', async (e) => {
  const f = e.target.files[0], kind = S.audioKind;
  e.target.value = '';
  if (!f || !kind) return;
  const label = kind.startsWith('v_') ? 'Rekaman suara' : 'Audio';
  if (f.size > AUDIO_MAX_BYTES) return toast(`File ${Math.round(f.size / 1024)} KB terlalu besar (maks. ${AUDIO_MAX_BYTES / 1000000} MB).`, 'error');
  try {   // make sure this browser can actually decode it before pushing it to every screen
    const ctx = bells.ensure();
    await ctx.decodeAudioData((await f.arrayBuffer()).slice(0));
  } catch { return toast('File audio tidak dapat diputar di browser ini. Coba mp3 atau wav.', 'error'); }
  S.audioBusy = kind; renderAudio();
  try { await saveAudio(kind, f); toast(label + ' tersimpan & dikirim ke semua layar ✔', 'ok'); }
  catch (err) { toast('Gagal mengunggah: ' + err.message, 'error'); }
  finally { S.audioBusy = null; renderAudio(); }
});

// -------------------------------------------------------------------- boot --
$('chkAdminSound').checked = S.adminSound;
$('chkAdminVoice').checked = S.adminVoice;
setTimeout(() => { if (!S.configLoaded && !S.configError) { S.configError = new Error('timeout'); updatePinGate(); } }, 12000);

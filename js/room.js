// ============================================================================
// COSMIC — room.js  (IFP kiosk display)
// One page for all 12 rooms. Runs the whole event hands-free from Firestore state.
// ============================================================================
import {
  subscribeLive, subscribeConfig, watchQuestionImages, startClockSync, writeHeartbeat, showConfigWarning, watchCustomAudio,
} from './firebase-config.js';
import {
  ROOM_IDS, ROUNDS, SUBJECTS, BASECAMPS, DEFAULT_CONFIG, FLOOR, normalizeConfig,
  buildPhases, remainingMs, liveStatus, formatClock, serverNow, phaseHeadline,
  isBasecamp, isRestRoom, occupant, nextRoom, prevRoom, moveInfo, questionNo, basecampRoom,
  GROUPS, imageKey, groupRoom,
} from './rotation-engine.js';
import { BellBox, createBellWatcher } from './audio.js';
import { Announcer } from './voice.js';
import { attachZoom } from './zoom.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const LS_ROOM = 'cosmic_room', LS_MUTE = 'cosmic_room_mute';

const S = {
  room: ROOM_IDS.includes(ls.get(LS_ROOM)) ? ls.get(LS_ROOM) : null,
  config: normalizeConfig(null),
  phases: buildPhases(),
  live: null, synced: false,
  images: new Map(), imgVer: 0, imgStamp: new Map(),
  cfgVer: 0, timeronly: false,
  lastKey: '', lastPhaseKey: '',
  mute: ls.get(LS_MUTE) === '1',
  zoom: null,
  fit: ls.get('cosmic_fit') === 'width', // device-local: 'width' = full panel width (tall images pan), default = whole question fits the panel
};

// -------------------------------------------------------------- audio / wake --
const bells = new BellBox();
const isMuted = () => S.mute || !!S.live?.ifpMuted;
const announcer = new Announcer();
const isVoiceMuted = () => S.mute || !!S.live?.voiceMuted;
// bell first, then the spoken announcement ("Putaran 1 dimulai." ...)
const watchBells = createBellWatcher(bells, isMuted, { announcer, isVoiceMuted, getLines: () => S.config.voiceLines });
document.addEventListener('pointerdown', () => bells.unlock(), { capture: true });
watchCustomAudio((kind, payload) => { bells.setCustom(kind, payload); }); // optional uploaded bells (admin → Pengaturan)

let wakeLock = null;
async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') acquireWakeLock(); });
setInterval(() => { if (!wakeLock) acquireWakeLock(); }, 20000);

// ------------------------------------------------------------------ firebase --
showConfigWarning();
startClockSync();

subscribeConfig((cfg) => {
  if (cfg) {
    S.config = normalizeConfig(cfg);
    S.phases = buildPhases(S.config.durations, S.config.order);
    announcer.rate = S.config.voiceRate;
    S.cfgVer++;
  }
});
subscribeLive((live, meta) => {
  S.live = live;
  if (meta && !meta.fromCache) S.synced = true;
});

// Image pre-cache: every question image of every subject is decoded in the background.
const preloaded = new Map();
watchQuestionImages((map) => {
  const cur = currentSubjectId();
  let relevant = S.images.size === 0;
  map.forEach((v, k) => {
    if (/\/e\d+$/.test(k)) return; // old essay images are no longer shown on IFPs
    if (S.imgStamp.get(k) !== v.updatedAt) {
      S.imgStamp.set(k, v.updatedAt);
      if (cur && k.startsWith(cur + '/')) relevant = true;
      const im = new Image();
      im.src = v.data;
      im.decode?.().catch(() => {});
      preloaded.set(k, im); // keep a reference so the decoded bitmap stays cached
    }
  });
  for (const k of [...S.imgStamp.keys()]) if (!map.has(k)) { S.imgStamp.delete(k); preloaded.delete(k); relevant = true; }
  S.images = map;
  if (relevant) S.imgVer++;
});
const imgData = (subject, slot) => S.images.get(imageKey(subject, slot))?.data || null;

function currentSubjectId() {
  const st = liveStatus(S.live, S.phases);
  if (!S.room || (st !== 'running' && st !== 'paused' && st !== 'frozen')) return null;
  const ph = S.phases[S.live.phaseIndex];
  if (ph.type === 'SOAL') return occupant(S.room, ph.round)?.subject || null;
  return null;
}

// -------------------------------------------------------------------- views --
const TONES = {
  none: 'transparent',
  jeda: 'radial-gradient(900px 520px at 50% 42%, rgba(61,219,192,.20), transparent 70%)',
  move: 'radial-gradient(900px 520px at 50% 42%, rgba(255,184,77,.18), transparent 70%)',
  round2: 'radial-gradient(900px 520px at 50% 42%, rgba(139,124,255,.20), transparent 70%)',
  done: 'radial-gradient(900px 520px at 50% 42%, rgba(61,219,192,.16), transparent 70%)',
};
const chip = (txt, color = '#B9C2E4') =>
  `<span class="inline-block px-[1.3vw] py-[.7vh] rounded-full font-bold text-[clamp(.9rem,1.8vw,1.8rem)]" style="background:${color}22;color:${color};border:1px solid ${color}55">${txt}</span>`;
const subjChip = (sid, extra = '') => chip(`${SUBJECTS[sid].label}${extra}`, SUBJECTS[sid].color);
const chipS = (txt, color) =>
  `<span class="inline-block px-[.8vw] py-[.25vh] rounded-full font-bold text-[clamp(.8rem,1.25vw,1.4rem)]" style="background:${color}22;color:${color};border:1px solid ${color}55">${txt}</span>`;
const fitBtn = () =>
  `<button data-act="fit" id="fitBtn" class="hidden ml-auto px-[1vw] min-h-[40px] rounded-xl bg-white/10 font-bold text-[clamp(.8rem,1.2vw,1.3rem)]">${S.fit ? '⤢ Muat layar' : '↔ Lebar penuh'}</button>`;

const screen = ({ eyebrow = '', title = '', sub = '', body = '' }) => `
  <section class="h-full w-full flex flex-col items-center justify-center text-center px-[5vw] py-[2vh] gap-[2.2vh] fade-in overflow-auto">
    ${eyebrow ? `<div class="tracking-[.3em] text-[clamp(.9rem,1.6vw,1.6rem)] font-bold uppercase text-ink-200">${eyebrow}</div>` : ''}
    <h1 class="font-extrabold leading-[1.05] text-[clamp(2rem,5.2vw,5.5rem)]">${title}</h1>
    ${sub ? `<p class="text-[clamp(1.1rem,2.3vw,2.4rem)] text-ink-200 max-w-[75ch] leading-snug">${sub}</p>` : ''}
    ${body}
  </section>`;

const stairBanner = (mi) => mi.changes
  ? `<div class="px-[2.5vw] py-[1.6vh] rounded-2xl bg-star text-ink-900 font-extrabold text-[clamp(1.2rem,2.6vw,2.8rem)] tracking-wide shadow-xl">⚠ ${mi.warning}</div>`
  : '';

const upcoming = (idx, n = 3) => {
  const list = S.phases.slice(idx + 1, idx + 1 + n);
  if (!list.length) return '';
  return `<div class="glass px-[2vw] py-[1.6vh] text-left w-[min(90vw,44rem)]">
    <div class="tracking-[.25em] text-[clamp(.7rem,1vw,1rem)] text-ink-300 font-bold mb-1">JADWAL BERIKUTNYA</div>
    ${list.map((p) => `<div class="flex justify-between gap-8 text-[clamp(.9rem,1.5vw,1.5rem)] py-[.3vh]"><span>${esc(p.label)}</span><span class="mono text-ink-200">${formatClock(p.duration * 1000)}</span></div>`).join('')}
  </div>`;
};

const zoomView = (src, alt, fit = false) => `
  <div data-zoom data-fit="${fit ? 1 : 0}" class="relative w-full h-full flex items-center justify-center overflow-hidden bg-ink-950">
    <img src="${src}" alt="${esc(alt)}" draggable="false" class="select-none"
         style="${fit ? 'width:100%;height:auto;max-width:none;max-height:none' : 'width:100%;height:100%;object-fit:contain'}">
    <button data-reset class="hidden absolute right-[1.5vw] bottom-[1.5vh] z-10 px-6 py-3 rounded-full bg-star text-ink-900 font-extrabold text-[clamp(1rem,1.8vw,1.8rem)] shadow-xl">Reset Zoom</button>
  </div>`;
const missing = (what) => `
  <div class="w-full h-full flex flex-col items-center justify-center text-center gap-3 text-ink-300">
    <div class="text-[clamp(3rem,7vw,6rem)]">🖼️</div>
    <div class="font-bold text-[clamp(1.2rem,2.4vw,2.4rem)]">${what} belum tersedia</div>
    <div class="text-[clamp(.9rem,1.4vw,1.4rem)]">Hubungi panitia — soal belum diunggah dari Mission Control.</div>
  </div>`;

function buildStage(status, phase) {
  const room = S.room, bcSubj = BASECAMPS[room], subj = bcSubj ? SUBJECTS[bcSubj] : null;
  const roomLine = `Ruang <b>${room}</b> · Lantai ${FLOOR[room]}`;

  if (status === 'idle') {
    return { tone: 'none', html: screen({
      eyebrow: 'COSMIC · COMPETITION OF SCIENCE, SOCIAL, AND MATHEMATICS',
      title: 'MENUNGGU ACARA DIMULAI',
      sub: roomLine + (subj ? ` · Basecamp ${subj.label}` : ''),
      body: subj ? subjChip(bcSubj, ' · Grup A &amp; B') : '' }) };
  }
  if (status === 'finished') {
    return { tone: 'done', html: screen({
      eyebrow: 'COSMIC', title: 'ACARA SELESAI',
      sub: 'Terima kasih atas partisipasi seluruh peserta, pembimbing, dan panitia. Sampai jumpa!' }) };
  }

  const idx = phase.index;
  switch (phase.type) {
    // ---------------------------------------------------------------- INTRO
    case 'INTRO': {
      if (subj) {
        const rules = S.config.briefingRules.map((r, i) =>
          `<li class="flex gap-[1vw]"><span class="mono font-bold text-star">${i + 1}.</span><span>${esc(r)}</span></li>`).join('');
        return { tone: 'none', html: screen({
          eyebrow: 'INTRO / PENGARAHAN',
          title: `SELAMAT DATANG DI BASECAMP <span style="color:${subj.color}">${subj.label}</span>`,
          sub: '(Grup A &amp; B)',
          body: `<ol class="glass text-left px-[2.5vw] py-[2vh] w-[min(92vw,70rem)] space-y-[1vh] text-[clamp(1rem,1.9vw,1.9rem)] leading-snug">${rules}</ol>` }) };
      }
      const first = occupant(room, 1);
      return { tone: 'none', html: screen({
        eyebrow: 'INTRO / PENGARAHAN',
        title: `PERSIAPAN POS <span class="text-star">${room}</span>`,
        sub: isRestRoom(room) ? `Pos Jeda · Lantai ${FLOOR[room]}` : `Pos soal · Lantai ${FLOOR[room]}`,
        body: `<p class="text-[clamp(1rem,1.8vw,1.8rem)] text-ink-200">Peserta sedang mendengarkan pengarahan di Basecamp. Grup pertama di ruang ini: <b class="text-white">${first.label}</b>.</p>${upcoming(idx)}` }) };
    }
    // --------------------------------------------------------- PINDAH POS AWAL
    case 'PINDAH_AWAL': {
      if (subj) {
        const gs = GROUPS.filter((g) => g.subject === bcSubj);
        const infos = gs.map((g) => ({ g, mi: moveInfo(room, g.start) }));
        const line = infos.map(({ g, mi }) => `Grup ${g.side} menuju <b class="text-white">${mi.short}</b>`).join(' &nbsp;•&nbsp; ');
        const cards = infos.map(({ g, mi }) => `
          <div class="glass px-[2.5vw] py-[2vh] flex flex-col items-center gap-[1vh] min-w-[24vw]">
            <div class="font-bold tracking-widest text-ink-200 text-[clamp(1rem,1.8vw,1.8rem)]">GRUP ${g.side}</div>
            <div class="font-extrabold text-[clamp(3rem,8vw,8rem)] leading-none" style="color:${subj.color}">${mi.to}</div>
            <div class="text-[clamp(1rem,1.9vw,1.9rem)] text-ink-200">Lantai ${mi.toFloor}</div>
            ${stairBanner(mi)}
          </div>`).join('');
        return { tone: 'move', html: screen({
          eyebrow: `PINDAH POS AWAL · BASECAMP ${subj.label}`,
          title: 'MENUJU POS PERTAMA', sub: line,
          body: `<div class="flex flex-wrap justify-center gap-[2vw]">${cards}</div>` }) };
      }
      const g = occupant(room, 1);
      return { tone: 'move', html: screen({
        eyebrow: 'PINDAH POS AWAL', title: 'BERSIAP MENERIMA GRUP',
        sub: `Grup <b class="text-white">${g.label}</b> akan tiba di ruang <b class="text-white">${room}</b> untuk Putaran 1.`,
        body: upcoming(idx) }) };
    }
    // ----------------------------------------------------------- RONDE 1 SOAL
    case 'SOAL': {
      const r = phase.round, g = occupant(room, r);
      if (isRestRoom(room)) {
        return { tone: 'jeda', html: screen({
          eyebrow: `ISIAN SINGKAT · PUTARAN ${r}/${ROUNDS}`,
          title: 'SESI JEDA',
          sub: 'Silakan beristirahat, minum, dan tenangkan diri. Pengerjaan soal berlanjut di pos berikutnya.',
          body: subjChip(g.subject, ` · Grup ${g.side} beristirahat di ruang ini`) }) };
      }
      const q = questionNo(g, r); // fixed per room: P1 = Soal 1 ... P10 = Soal 10
      const src = imgData(g.subject, `r${q}`);
      return { compact: true, tone: 'none',
        top: `${chipS(`${SUBJECTS[g.subject].label} · Grup ${g.side}`, SUBJECTS[g.subject].color)}
              <span class="font-extrabold text-[clamp(1.1rem,2.3vw,2.5rem)] whitespace-nowrap">Soal ke-${q} dari 10</span>
              <span class="text-ink-300 font-semibold text-[clamp(.7rem,1vw,1.1rem)] whitespace-nowrap">PUTARAN ${r}/${ROUNDS}</span>${fitBtn()}`,
        html: `<div class="h-full w-full">${src ? zoomView(src, `Soal ${q} ${SUBJECTS[g.subject].label}`, S.fit) : missing(`Soal ${q}`)}</div>` };
    }
    // ------------------------------------------------------------ PINDAH POS
    case 'PINDAH': {
      const r = phase.round, g = occupant(room, r), to = nextRoom(room), mi = moveInfo(room, to);
      const incoming = occupant(room, r + 1);
      const nq = questionNo(g, r + 1);
      const toNote = isRestRoom(to) ? 'Pos Jeda — istirahat pada putaran berikutnya' : `Soal berikutnya: ke-${nq} dari 10`;
      return { tone: 'move', html: screen({
        eyebrow: `PINDAH POS · PUTARAN ${r}/${ROUNDS} SELESAI`,
        title: 'PINDAH POS',
        sub: `Grup <b class="text-white">${g.label}</b> menuju ruang berikutnya:`,
        body: `
          <div class="glass px-[3vw] py-[2vh] flex flex-col items-center gap-[1vh]">
            <div class="font-extrabold leading-none text-[clamp(4rem,11vw,11rem)]" style="color:${SUBJECTS[g.subject].color}">${to}</div>
            <div class="text-[clamp(1.1rem,2.2vw,2.2rem)] font-semibold">Lantai ${mi.toFloor}${isRestRoom(to) ? ' · SESI JEDA' : ''}</div>
            <div class="text-[clamp(.9rem,1.5vw,1.5rem)] text-ink-200">${toNote}</div>
          </div>
          ${stairBanner(mi)}
          <p class="text-[clamp(1rem,1.7vw,1.7rem)] text-ink-200">Grup berikutnya yang tiba di ruang ini: <b class="text-white">${incoming.label}</b> (dari ${prevRoom(room)})</p>` }) };
    }
    // ------------------------------------------------------------- TRANSISI
    case 'TRANSISI': {
      const g = occupant(room, ROUNDS), bc = basecampRoom(g.subject), mi = moveInfo(room, bc), sj = SUBJECTS[g.subject];
      const purpose = phase.nextType === 'URAIAN' ? 'Ronde Uraian' : 'penutupan';
      if (bc === room) {
        return { tone: 'round2', html: screen({
          eyebrow: 'RONDE ISIAN SINGKAT SELESAI', title: 'TETAP DI RUANGAN INI',
          sub: `Ruang ini adalah Basecamp <b style="color:${sj.color}">${sj.label}</b>. Bersiap untuk ${purpose}.`,
          body: upcoming(idx, 2) }) };
      }
      return { tone: 'round2', html: screen({
        eyebrow: `RONDE ISIAN SINGKAT SELESAI · GRUP ${g.label.toUpperCase()}`,
        title: `KEMBALI KE BASECAMP <span style="color:${sj.color}">${sj.label}</span>`,
        sub: `Kembali ke Basecamp <b class="text-white">${sj.label} di Ruang ${bc} (Lantai ${FLOOR[bc]})</b> untuk ${purpose}.`,
        body: `<div class="font-extrabold leading-none text-[clamp(4rem,10vw,10rem)]" style="color:${sj.color}">${bc}</div>${stairBanner(mi)}` }) };
    }
    // --------------------------------------------------------------- URAIAN
    case 'URAIAN': {
      if (!subj) {
        return { tone: 'round2', html: screen({
          eyebrow: 'RONDE URAIAN', title: 'RONDE URAIAN SEDANG BERLANGSUNG DI BASECAMP (P3–P8)',
          sub: 'Ruangan Tidak Digunakan untuk Sesi Ini', body: upcoming(idx) }) };
      }
      // Basecamps: NO questions on the IFP during Ronde Uraian - a giant timer only.
      return { timeronly: true, tone: 'round2', html: `
        <section class="h-full w-full relative flex flex-col items-center justify-center text-center fade-in">
          <div class="absolute left-[2vw] top-[2vh] flex items-center gap-[1vw]">
            <span class="font-extrabold leading-none px-[1vw] py-[.5vh] rounded-xl bg-star text-ink-900 text-[clamp(1.4rem,3vw,3rem)]">${room}</span>
            ${chip(`Basecamp ${subj.label}`, subj.color)}
          </div>
          <div class="tracking-[.4em] font-bold text-[clamp(1.2rem,2.8vw,3rem)] text-ink-200">RONDE URAIAN</div>
          <div id="bigTimer" class="mono font-extrabold leading-none" style="font-size:28vw">--:--</div>
          <div id="bigLabel" class="tracking-[.3em] font-bold text-[clamp(1.5rem,3.5vw,4rem)] h-[1.3em]"></div>
          <div class="absolute bottom-0 left-0 right-0 h-[1.4vh] bg-white/10"><div id="bigBar" class="h-full origin-left" style="transform:scaleX(0);background:#3DDBC0"></div></div>
        </section>` };
    }
    // ------------------------------------------------------------ PENUTUPAN
    case 'PENUTUPAN': {
      if (subj) {
        return { tone: 'done', html: screen({
          eyebrow: `PENUTUPAN · BASECAMP ${subj.label}`, title: 'BABAK FINAL SELESAI',
          sub: 'Silakan kumpulkan lembar jawaban kepada pengawas/logistik.' }) };
      }
      return { tone: 'done', html: screen({
        eyebrow: 'PENUTUPAN', title: 'RUANGAN TIDAK DIGUNAKAN UNTUK SESI INI',
        sub: 'Acara penutupan berlangsung di Basecamp (P3–P8).', body: upcoming(idx) }) };
    }
  }
  return { tone: 'none', html: '' };
}

// ------------------------------------------------------------------- render --
function render(status) {
  const stage = $('stage');
  S.zoom?.destroy(); S.zoom = null;
  const phase = (status === 'idle' || status === 'finished') ? null : S.phases[S.live.phaseIndex];
  const view = buildStage(status, phase);
  stage.style.setProperty('--stage-bg', TONES[view.tone] || TONES.none);
  stage.innerHTML = view.html;
  $('topChips').innerHTML = view.top || '';
  document.body.classList.toggle('compact', !!view.compact);
  document.body.classList.toggle('timeronly', !!view.timeronly);
  S.timeronly = !!view.timeronly;
  const vp = stage.querySelector('[data-zoom]');
  if (vp) {
    const img = vp.querySelector('img');
    S.zoom = attachZoom(vp, img, { fit: vp.dataset.fit === '1' });
    const fb = $('fitBtn');   // only offer "Lebar penuh" when the picture is taller than the panel
    if (fb) {
      const chk = () => {
        const tall = img.naturalWidth && (img.naturalHeight / img.naturalWidth) > (vp.clientHeight / vp.clientWidth) * 1.05;
        fb.classList.toggle('hidden', !(tall || S.fit));
      };
      if (img.complete) chk(); else img.addEventListener('load', chk, { once: true });
    }
  }

  const bc = BASECAMPS[S.room];
  $('roomId').textContent = S.room;
  $('roomSub').textContent = bc ? `Basecamp ${SUBJECTS[bc].label} · Lantai ${FLOOR[S.room]}`
    : (isRestRoom(S.room) ? `Pos Jeda · Lantai ${FLOOR[S.room]}` : `Pos Soal · Lantai ${FLOOR[S.room]}`);
  $('phaseLine').textContent = status === 'idle' ? 'MENUNGGU DIMULAI' : status === 'finished' ? 'ACARA SELESAI' : phaseHeadline(phase);
}

stageEvents();
function stageEvents() {
  $('app').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'fit') { S.fit = !S.fit; ls.set('cosmic_fit', S.fit ? 'width' : 'contain'); }
  });
}

// ------------------------------------------------------------- frame / timer --
let lastTxt = '', lastLabel = '', lastColor = '';
function frame() {
  const now = serverNow();
  const status = liveStatus(S.live, S.phases);
  const rem = remainingMs(S.live, now);

  if (S.room) {
    const phaseKey = `${status}:${S.live?.phaseIndex}`;
    if (phaseKey !== S.lastPhaseKey) S.lastPhaseKey = phaseKey;
    const key = [S.room, phaseKey, S.fit, S.imgVer, S.cfgVer].join('|');
    if (key !== S.lastKey) { S.lastKey = key; render(status); }

    const phase = S.live && S.live.phaseIndex >= 0 && S.live.phaseIndex < S.phases.length ? S.phases[S.live.phaseIndex] : null;
    let txt = '--:--', label = '', color = '#fff', pct = 0;
    if (status === 'finished') { txt = '00:00'; label = 'SELESAI'; }
    else if (status === 'idle') { label = 'MENUNGGU'; }
    else {
      txt = formatClock(rem);
      const dur = S.live.phaseDurationMs || phase.duration * 1000;
      pct = dur > 0 ? Math.max(0, Math.min(1, rem / dur)) : 0;
      if (status === 'frozen') label = 'DITAHAN';
      else if (status === 'paused') label = 'DIJEDA';
      else if (rem <= 0) { label = 'WAKTU HABIS'; color = '#FF5C6C'; }
      else if (rem <= 30000) color = '#FF5C6C';
      else if (rem <= 60000) color = '#FFB84D';
    }
    if (txt !== lastTxt) { $('timer').textContent = txt; $('freezeTime').textContent = txt; lastTxt = txt; }
    if (label !== lastLabel) { $('timerLabel').textContent = label; lastLabel = label; }
    if (color !== lastColor) {
      $('timer').style.color = color; $('timerLabel').style.color = color;
      $('bar').style.backgroundColor = color === '#fff' ? '#3DDBC0' : color;
      lastColor = color;
    }
    $('timer').classList.toggle('pulse-warn', status === 'running' && rem > 0 && rem <= 30000);
    $('bar').style.transform = `scaleX(${pct})`;
    $('timeup').classList.toggle('hidden', S.timeronly || !(status === 'running' && rem <= 0 && phase && (phase.type === 'SOAL' || phase.type === 'URAIAN')));
    if (S.timeronly) {           // Ronde Uraian: giant timer in the stage
      const bt = $('bigTimer');
      if (bt) {
        if (bt.dataset.t !== txt) { bt.textContent = txt; bt.dataset.t = txt; bt.style.fontSize = Math.min(28, 90 / (txt.length * 0.62)) + 'vw'; }
        if (bt.dataset.c !== color) { bt.style.color = color; $('bigLabel').style.color = color; $('bigBar').style.background = color === '#fff' ? '#3DDBC0' : color; bt.dataset.c = color; }
        bt.classList.toggle('pulse-warn', status === 'running' && rem > 0 && rem <= 30000);
        const bl = $('bigLabel'); if (bl.textContent !== label) bl.textContent = label;
        $('bigBar').style.transform = `scaleX(${pct})`;
      }
    }
    $('freeze').classList.toggle('hidden', status !== 'frozen');
    $('paused').classList.toggle('hidden', status !== 'paused');

    if (S.synced && S.live) watchBells(S.live, S.phases, rem);
  }
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ chrome --
function updateChrome() {
  $('muteBtn').textContent = isMuted() ? '🔇' : '🔊';
  const needTap = !bells.ready || (navigator.userActivation && !navigator.userActivation.hasBeenActive);
  $('soundHint').classList.toggle('hidden', !needTap || (isMuted() && isVoiceMuted()) || !S.room);
  $('netchip').classList.toggle('hidden', !S.room || (S.synced && navigator.onLine));
}
setInterval(updateChrome, 800);
$('muteBtn').addEventListener('click', () => { S.mute = !S.mute; ls.set(LS_MUTE, S.mute ? '1' : '0'); updateChrome(); });

// long-press lock -> setup overlay
let lpTimer = null;
const lock = $('lockBtn');
lock.addEventListener('pointerdown', () => { lpTimer = setTimeout(openSetup, 1500); });
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => lock.addEventListener(ev, () => clearTimeout(lpTimer)));

// ------------------------------------------------------------------- setup --
function buildSetup() {
  $('roomGrid').innerHTML = ROOM_IDS.map((id) => {
    const bc = BASECAMPS[id];
    const sub = bc ? `Basecamp ${SUBJECTS[bc].label}` : (isRestRoom(id) ? 'Pos Jeda' : 'Pos Soal');
    const dot = bc ? `<span class="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style="background:${SUBJECTS[bc].color}"></span>` : '';
    return `<button data-room="${id}" class="glass p-5 text-left hover:bg-white/10 transition ${S.room === id ? 'ring-2 ring-star' : ''}">
      <div class="font-extrabold text-4xl">${id}</div>
      <div class="mt-1 text-sm text-ink-200">${dot}${sub} · Lt. ${FLOOR[id]}</div></button>`;
  }).join('');
}
function openSetup() { buildSetup(); $('setup').classList.remove('hidden'); }
$('roomGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-room]');
  if (!b) return;
  const old = S.room;
  if (old && old !== b.dataset.room) writeHeartbeat(old, { lastSeenMs: 0 }).catch(() => {});
  S.room = b.dataset.room;
  ls.set(LS_ROOM, S.room);
  S.lastKey = '';
  $('setup').classList.add('hidden');
  bells.unlock();
  acquireWakeLock();
  document.documentElement.requestFullscreen?.().catch(() => {});
  beat();
});

// ---------------------------------------------------------------- heartbeat --
function beat() {
  if (!S.room) return;
  writeHeartbeat(S.room, {
    phaseIndex: S.live?.phaseIndex ?? null, wakeLock: !!wakeLock, imgs: S.images.size,
    muted: isMuted(), synced: S.synced, customAudio: Object.keys(bells.custom).length, idVoice: announcer.hasIndonesian, v: 3,
  }).catch(() => {});
}
setInterval(beat, 5000);

// -------------------------------------------------------------------- boot --
if (!S.room) openSetup(); else { acquireWakeLock(); beat(); }
requestAnimationFrame(frame);

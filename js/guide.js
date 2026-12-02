// ============================================================================
// COSMIC — guide.js  (Tour Guide pocket view, mobile-first, no images / no heartbeat)
// ============================================================================
import { subscribeLive, subscribeConfig, startClockSync, showConfigWarning } from './firebase-config.js';
import {
  GROUPS, SUBJECTS, ROUNDS, normalizeConfig, FLOOR, groupById, groupRoom, isRest, questionNo, basecampRoom,
  buildPhases, liveStatus, remainingMs, formatClock, serverNow, phaseHeadline, guideStep, moveInfo, roomLong,
} from './rotation-engine.js';

const $ = (id) => document.getElementById(id);
const LS = 'cosmic_group';
const lsGet = () => { try { return localStorage.getItem(LS); } catch { return null; } };
const lsSet = (v) => { try { localStorage.setItem(LS, v); } catch {} };

const S = { group: groupById(lsGet()) || null, phases: buildPhases(), live: null, synced: false, lastKey: '' };

showConfigWarning();
startClockSync();
subscribeConfig((cfg) => { if (cfg) { const c = normalizeConfig(cfg); S.phases = buildPhases(c.durations, c.order); } S.lastKey = ''; });
subscribeLive((live, meta) => { S.live = live; if (meta && !meta.fromCache) S.synced = true; });

// ------------------------------------------------------------------ picker --
function buildPicker() {
  $('groupGrid').innerHTML = GROUPS.map((g) => {
    const c = SUBJECTS[g.subject].color;
    return `<button data-g="${g.id}" class="glass p-4 text-left active:scale-[.98] transition" style="border-color:${c}55">
      <div class="text-xs font-bold" style="color:${c}">GRUP ${g.side}</div>
      <div class="text-xl font-extrabold">${SUBJECTS[g.subject].label}</div>
      <div class="text-xs text-ink-300 mt-1">Mulai di ${g.start}</div></button>`;
  }).join('');
}
$('groupGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-g]');
  if (!b) return;
  S.group = groupById(b.dataset.g); lsSet(S.group.id); S.lastKey = ''; show();
});
$('changeBtn').addEventListener('click', () => { S.group = null; show(); });
function show() {
  $('picker').classList.toggle('hidden', !!S.group);
  $('view').classList.toggle('hidden', !S.group);
  $('changeBtn').classList.toggle('hidden', !S.group);
  if (!S.group) buildPicker();
}

// -------------------------------------------------------------------- cards --
const roomBig = (room, color) => `<div class="mono font-extrabold text-6xl leading-none" style="color:${color}">${room}</div><div class="mt-1 font-semibold text-ink-200">Lantai ${FLOOR[room]}</div>`;
const label = (t, c = '#8E9AC4') => `<div class="text-[11px] tracking-[.22em] font-bold mb-2" style="color:${c}">${t}</div>`;
const stair = (mi) => mi && mi.changes
  ? `<div class="mt-3 px-3 py-2 rounded-xl bg-star text-ink-900 font-extrabold text-sm">⚠ ${mi.warning}</div>`
  : (mi && !mi.same ? `<div class="mt-3 text-sm text-ink-200">Satu lantai — tanpa tangga.</div>` : '');

function renderCards(status, phase) {
  const g = S.group, sj = SUBJECTS[g.subject], c = sj.color, bc = basecampRoom(g.subject);
  $('groupChip').innerHTML = `<div class="inline-flex items-center gap-2 px-3 py-1.5 rounded-full font-bold" style="background:${c}22;color:${c};border:1px solid ${c}55">● Grup ${sj.label} ${g.side}</div>`;
  $('phaseName').textContent = status === 'idle' ? 'MENUNGGU DIMULAI' : status === 'finished' ? 'ACARA SELESAI' : phaseHeadline(phase);

  if (status === 'idle') {
    $('nowCard').innerHTML = label('SEKARANG') + `<div class="font-bold text-lg">Menunggu acara dimulai</div><div class="text-ink-200 mt-1">Kumpulkan grup di Basecamp.</div>` + `<div class="mt-3">${roomBig(bc, c)}</div>`;
    const mi = moveInfo(bc, g.start);
    $('nextCard').innerHTML = label('BERIKUTNYA — POS AWAL (PUTARAN 1)', '#FFB84D') + roomBig(g.start, '#fff') + stair(mi);
    return;
  }
  if (status === 'finished') {
    $('nowCard').innerHTML = label('SEKARANG') + `<div class="font-extrabold text-2xl">Acara selesai 🎉</div><div class="text-ink-200 mt-1">Terima kasih, Tour Guide!</div>`;
    $('nextCard').innerHTML = '';
    return;
  }

  const st = guideStep(g, phase);
  const nxt = st.next;
  switch (st.kind) {
    case 'gather':
      $('nowCard').innerHTML = label('SEKARANG') + `<div class="font-bold text-lg">Kumpulkan grup di Basecamp</div><div class="mt-3">${roomBig(st.room, c)}</div><div class="mt-2 text-sm text-ink-200">Peserta mendengarkan pengarahan.</div>`;
      break;
    case 'work':
      $('nowCard').innerHTML = label('SEKARANG — PESERTA MENGERJAKAN SOAL') + roomBig(st.room, c) + `<div class="mt-3 inline-block px-3 py-1.5 rounded-lg bg-white/10 font-bold">Soal ke-${st.q} dari 10 · Putaran ${st.round}/${ROUNDS}</div>`;
      break;
    case 'rest':
      $('nowCard').innerHTML = label('SEKARANG — SESI JEDA', '#3DDBC0') + roomBig(st.room, '#3DDBC0') + `<div class="mt-3 text-ink-200">Grup beristirahat. Pastikan semua minum &amp; tenang. Putaran ${st.round}/${ROUNDS}.</div>`;
      break;
    case 'move':
      $('nowCard').innerHTML = label('ANTAR GRUP SEKARANG →', '#FFB84D') + `<div class="font-bold text-ink-200">Dari ${st.room}</div><div class="mt-1">${roomBig(st.move.to, '#FFB84D')}</div>` + stair(st.move);
      break;
    case 'stay':
      $('nowCard').innerHTML = label('SEKARANG') + `<div class="font-bold text-lg">${phase.type === 'PENUTUPAN' ? 'Pastikan lembar jawaban dikumpulkan' : 'Grup mengerjakan Ronde Uraian di Basecamp'}</div><div class="mt-3">${roomBig(st.room, c)}</div>`;
      break;
  }

  if (!nxt) { $('nextCard').innerHTML = label('BERIKUTNYA') + `<div class="text-ink-200">Acara selesai setelah fase ini.</div>`; return; }
  const isRotation = /Putaran/.test(nxt.label);
  const q = nxt.q ? ` · Soal ke-${nxt.q}` : (isRotation && nxt.q === null ? ' · Sesi Jeda' : '');
  if (nxt.move) {
    $('nextCard').innerHTML = label(`BERIKUTNYA — ${nxt.label.toUpperCase()}${q.toUpperCase()}`, '#FFB84D') + roomBig(nxt.move.to, '#fff') + stair(nxt.move);
  } else {
    $('nextCard').innerHTML = label('BERIKUTNYA') + `<div class="font-bold">${nxt.label}${q}</div>` + (nxt.label.startsWith('Putaran') && st.kind === 'move' && st.move ? `<div class="mt-1 text-ink-200 text-sm">Tiba di ${st.move.to} (Lt. ${st.move.toFloor}).</div>` : '');
  }
}

function renderRoute(status, phase) {
  const g = S.group, cur = phase && phase.round ? phase.round : (phase && (phase.type === 'TRANSISI' || phase.type === 'URAIAN' || phase.type === 'PENUTUPAN') ? ROUNDS + 1 : 0);
  $('route').innerHTML = Array.from({ length: ROUNDS }, (_, i) => i + 1).map((r) => {
    const room = groupRoom(g, r), rest = isRest(g, r), active = r === cur;
    return `<div class="rounded-xl px-2 py-2 text-center ${active ? 'bg-star text-ink-900' : 'bg-white/[.06]'} ${r < cur ? 'opacity-50' : ''}">
      <div class="text-[10px] font-bold opacity-70">R${r}</div><div class="mono font-extrabold text-lg">${room}</div>
      <div class="text-[10px] font-semibold">${rest ? 'JEDA' : `Soal ${questionNo(g, r)}`}</div></div>`;
  }).join('');
}

// -------------------------------------------------------------------- frame --
let lastTxt = '', lastNote = '';
function frame() {
  if (S.group) {
    const status = liveStatus(S.live, S.phases), rem = remainingMs(S.live, serverNow());
    const phase = S.live && S.live.phaseIndex >= 0 && S.live.phaseIndex < S.phases.length ? S.phases[S.live.phaseIndex] : null;
    const key = `${S.group.id}|${status}|${S.live?.phaseIndex}`;
    if (key !== S.lastKey) { S.lastKey = key; renderCards(status, phase); renderRoute(status, phase); }

    let txt = '--:--', note = '', color = '#fff', pct = 0;
    if (status === 'finished') txt = '00:00';
    else if (status !== 'idle') {
      txt = formatClock(rem);
      const dur = S.live.phaseDurationMs || phase.duration * 1000;
      pct = dur > 0 ? Math.max(0, Math.min(1, rem / dur)) : 0;
      if (status === 'frozen') { note = 'WAKTU DITAHAN SEMENTARA'; color = '#FF5C6C'; }
      else if (status === 'paused') { note = 'DIJEDA'; color = '#FFB84D'; }
      else if (rem <= 0) { note = 'WAKTU HABIS'; color = '#FF5C6C'; }
      else if (rem <= 30000) color = '#FF5C6C';
      else if (rem <= 60000) color = '#FFB84D';
    }
    if (txt !== lastTxt) { $('timer').textContent = txt; lastTxt = txt; }
    if (note !== lastNote) { $('timerNote').textContent = note; lastNote = note; }
    $('timer').style.color = color;
    $('timerNote').style.color = color;
    $('bar').style.transform = `scaleX(${pct})`;
  }
  requestAnimationFrame(frame);
}
setInterval(() => $('offline').classList.toggle('hidden', S.synced && navigator.onLine), 1000);

show();
requestAnimationFrame(frame);

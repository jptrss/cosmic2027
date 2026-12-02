// ============================================================================
// COSMIC — rotation-engine.js
// Pure logic shared by admin / room / guide. No Firebase, no DOM.
// Contains: subjects, rooms, floors, basecamps, the 12-group rotation matrix,
// rundown (phase) builder, and server-offset timer calculations.
// ============================================================================

const pad = (n) => String(n).padStart(2, '0');

export const EVENT_NAME = 'COSMIC';
export const EVENT_FULL = 'Competition of Science, Social, and Mathematics';

// ---------------------------------------------------------------- subjects --
export const SUBJECT_IDS = ['MTK_SD', 'IPA_SD', 'IPS_SD', 'MTK_SMP', 'IPA_SMP', 'IPS_SMP'];
export const SUBJECTS = {
  MTK_SD:  { id: 'MTK_SD',  label: 'MTK SD',  color: '#5B8DEF' },
  IPA_SD:  { id: 'IPA_SD',  label: 'IPA SD',  color: '#34D399' },
  IPS_SD:  { id: 'IPS_SD',  label: 'IPS SD',  color: '#FBBF24' },
  MTK_SMP: { id: 'MTK_SMP', label: 'MTK SMP', color: '#8B7CFF' },
  IPA_SMP: { id: 'IPA_SMP', label: 'IPA SMP', color: '#2DD4BF' },
  IPS_SMP: { id: 'IPS_SMP', label: 'IPS SMP', color: '#FB923C' },
};

// ------------------------------------------------------------------- rooms --
/** Circular Round-1 track (a group moves one step forward each rotation). */
export const TRACK = ['P1', 'P2', 'P3', 'P4', 'P5', 'J1', 'P6', 'P7', 'P8', 'P9', 'P10', 'J2'];
/** Display order for selectors / grids. */
export const ROOM_IDS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'J1', 'J2'];
export const ROUNDS = 12;

/**
 * Physical floors. J1 is on Lantai 3 next to Tangga Utara; J2 is on Lantai 2 next to Tangga Selatan.
 * Track therefore reads: Lt.2 (P1-P5) --up via Tangga Utara--> J1 + Lt.3 (P6-P10) --down via Tangga Selatan--> J2 --> P1.
 * Same convention everywhere (incl. basecamp moves): UP = Tangga Utara, DOWN = Tangga Selatan.
 */
export const FLOOR = {
  P1: 2, P2: 2, P3: 2, P4: 2, P5: 2, J2: 2,
  J1: 3, P6: 3, P7: 3, P8: 3, P9: 3, P10: 3,
};
export const STAIRS = { up: 'Tangga Utara', down: 'Tangga Selatan' };
export const REST_ROOMS = ['J1', 'J2'];
export const isRestRoom = (room) => REST_ROOMS.includes(room);

/** Basecamp room -> subject. Used in INTRO, RONDE URAIAN, KEMBALI KE BASECAMP, PENUTUPAN (and as the start of PINDAH POS AWAL). */
export const BASECAMPS = {
  P3: 'MTK_SD', P4: 'IPA_SD', P5: 'IPS_SD',
  P6: 'IPS_SMP', P7: 'IPA_SMP', P8: 'MTK_SMP',
};
export const BASECAMP_OF = Object.fromEntries(Object.entries(BASECAMPS).map(([room, s]) => [s, room]));
export const basecampRoom = (subjectId) => BASECAMP_OF[subjectId];
export const isBasecamp = (room) => room in BASECAMPS;

export const floorLabel = (room) => `Lt. ${FLOOR[room]}`;
export const roomLong = (room) => `Ruang ${room} (Lantai ${FLOOR[room]})`;

// ------------------------------------------------------------------ groups --
const START = {
  MTK_SD:  ['P1', 'P6'],
  MTK_SMP: ['P2', 'P7'],
  IPA_SD:  ['P3', 'P8'],
  IPA_SMP: ['P4', 'P9'],
  IPS_SD:  ['P5', 'P10'],
  IPS_SMP: ['J1', 'J2'],
};
/** 12 groups (A & B per subject) with their R1 starting room. */
export const GROUPS = SUBJECT_IDS.flatMap((sid) =>
  ['A', 'B'].map((side, i) => ({
    id: `${sid}_${side}`,
    subject: sid,
    side,
    label: `${SUBJECTS[sid].label} ${side}`,
    start: START[sid][i],
  }))
);
export const groupById = (id) => GROUPS.find((g) => g.id === id);

const trackIndex = (room) => TRACK.indexOf(room);
export const nextRoom = (room) => TRACK[(trackIndex(room) + 1) % TRACK.length];
export const prevRoom = (room) => TRACK[(trackIndex(room) + TRACK.length - 1) % TRACK.length];

/** Room a group occupies during rotation r (1..12). */
export const groupRoom = (group, r) => TRACK[(trackIndex(group.start) + r - 1) % TRACK.length];
export const isRest = (group, r) => isRestRoom(groupRoom(group, r));
/**
 * Question number is FIXED PER ROOM: P1 always shows Soal 1, P2 Soal 2 ... P10 Soal 10 (every rotation).
 * Null in J1/J2 (Sesi Jeda).
 */
export function questionNo(group, r) {
  const room = groupRoom(group, r);
  return isRestRoom(room) ? null : parseInt(room.slice(1), 10);
}
/** The (single) group inside `room` during rotation r. */
export const occupant = (room, r) => GROUPS.find((g) => groupRoom(g, r) === room);
/** Rotations (1..12) in which a group rests. */
export const restRounds = (group) => Array.from({ length: ROUNDS }, (_, i) => i + 1).filter((r) => isRest(group, r));

/** Movement helper: floor change + which staircase to use. */
export function moveInfo(from, to) {
  const ff = FLOOR[from], tf = FLOOR[to];
  const changes = ff !== tf;
  const up = tf > ff;
  const stair = changes ? (up ? STAIRS.up : STAIRS.down) : null;
  return {
    from, to, fromFloor: ff, toFloor: tf, same: from === to, changes,
    dir: changes ? (up ? 'naik' : 'turun') : null,
    stair,
    short: `${to} (Lt. ${tf}${changes ? ` via ${stair}` : ''})`,
    long: roomLong(to),
    warning: changes ? `${up ? 'NAIK' : 'TURUN'} ke Lantai ${tf} melalui ${stair.toUpperCase()}` : null,
  };
}

// ----------------------------------------------------------------- rundown --
export const DEFAULT_DURATIONS = {
  intro: 900, pindahAwal: 180, soal: 240, pindah: 90, transisi: 360, uraian: 1800, penutupan: 600,
};
export const DEFAULT_RULES = [
  'Duduk bersama kelompokmu dan dengarkan pengarahan dari pengawas.',
  'Dilarang membuka buku, catatan, maupun alat komunikasi selama pengerjaan soal.',
  'Tulis jawaban pada lembar jawaban yang tersedia dengan jelas dan rapi.',
  'Selalu ikuti Tour Guide kelompokmu saat berpindah pos.',
  'Jaga ketenangan di koridor dan tangga — peserta lain sedang mengerjakan soal.',
];

/** Order of the two big rounds (INTRO is always first, PENUTUPAN always last). */
export const ORDERS = {
  'isian-first': { label: 'Ronde Isian Singkat dulu → lalu Ronde Uraian', short: 'Isian Singkat → Uraian' },
  'uraian-first': { label: 'Ronde Uraian dulu → lalu Ronde Isian Singkat', short: 'Uraian → Isian Singkat' },
};

/** Spoken announcements (Indonesian). {n} = putaran number. Editable in Admin → Pengaturan. */
export const DEFAULT_VOICE_LINES = {
  intro: 'Pengarahan dimulai. Silakan dengarkan arahan dari pengawas.',
  pindahAwal: 'Pengarahan selesai. Saatnya pindah ke pos pertama.',
  pindahAwalSetelahUraian: 'Ronde Uraian selesai. Saatnya pindah ke pos pertama.',
  putaranMulai: 'Putaran {n} dimulai.',
  putaranSelesai: 'Putaran {n} selesai. Saatnya pindah pos.',
  isianSelesai: 'Putaran {n} selesai. Ronde Isian Singkat selesai. Silakan kembali ke basecamp.',
  uraianMulai: 'Ronde Uraian dimulai.',
  penutupanSetelahUraian: 'Ronde Uraian selesai. Silakan kumpulkan lembar jawaban kepada pengawas.',
  penutupanSetelahIsian: 'Seluruh ronde telah selesai. Silakan kumpulkan lembar jawaban kepada pengawas.',
  selesai: 'Acara selesai. Terima kasih atas partisipasi Anda.',
  warn: 'Waktu tersisa tiga puluh detik.',
};

export const DEFAULT_CONFIG = {
  durations: { ...DEFAULT_DURATIONS },
  pin: '2026',
  briefingRules: [...DEFAULT_RULES],
  order: 'isian-first',
  voiceLines: { ...DEFAULT_VOICE_LINES },
  voiceRate: 0.95,
};
/** Merge a (possibly partial / missing) Firestore config with defaults. Use everywhere the config is read. */
export function normalizeConfig(cfg) {
  const c = cfg || {};
  const rate = Number(c.voiceRate);
  return {
    ...DEFAULT_CONFIG, ...c,
    durations: { ...DEFAULT_DURATIONS, ...(c.durations || {}) },
    briefingRules: Array.isArray(c.briefingRules) && c.briefingRules.length ? c.briefingRules : [...DEFAULT_RULES],
    order: ORDERS[c.order] ? c.order : 'isian-first',
    voiceLines: { ...DEFAULT_VOICE_LINES, ...(c.voiceLines || {}) },
    voiceRate: Number.isFinite(rate) && rate >= 0.5 && rate <= 1.5 ? rate : 0.95,
  };
}

export const DEFAULT_LIVE = {
  phaseIndex: -1,        // -1 = not started, phases.length = finished
  phaseEndTime: 0,       // server-time ms when the phase ends (only valid while running)
  phaseDurationMs: 0,
  isFrozen: false,
  frozenKind: null,      // 'pause' | 'freeze'
  remainingOnFreeze: 0,
  autoAdvance: true,
  ifpMuted: false,       // mute bells on every IFP
  voiceMuted: false,     // mute spoken announcements on every IFP
  seq: 0,
};

export const PHASE_TITLES = {
  INTRO: 'INTRO / PENGARAHAN',
  PINDAH_AWAL: 'PINDAH POS AWAL',
  SOAL: 'PENGERJAAN SOAL',
  PINDAH: 'PINDAH POS',
  TRANSISI: 'KEMBALI KE BASECAMP',
  URAIAN: 'RONDE URAIAN',
  PENUTUPAN: 'PENUTUPAN',
};

/**
 * Flat list of every phase of the event, in order. Always 28 phases:
 *   INTRO
 *   order 'isian-first' : PINDAH_AWAL, 12 x (SOAL, PINDAH*), TRANSISI, URAIAN
 *   order 'uraian-first': URAIAN, PINDAH_AWAL, 12 x (SOAL, PINDAH*), TRANSISI
 *   PENUTUPAN
 * (*no PINDAH after the 12th putaran: TRANSISI is that walk back to the basecamp.)
 * Each phase also carries prevType / nextType so screens can word their instructions.
 */
export function buildPhases(durations = DEFAULT_DURATIONS, order = 'isian-first') {
  const d = { ...DEFAULT_DURATIONS, ...(durations || {}) };
  const list = [];
  const add = (p) => list.push({ ...p, index: list.length });
  const uraian = () => add({ type: 'URAIAN', section: 'uraian', label: 'Ronde Uraian', duration: d.uraian });
  const isian = () => {
    add({ type: 'PINDAH_AWAL', section: 'isian', label: 'Pindah Pos Awal', duration: d.pindahAwal });
    for (let r = 1; r <= ROUNDS; r++) {
      add({ type: 'SOAL', section: 'isian', round: r, label: `Putaran ${r} · Pengerjaan Soal`, duration: d.soal });
      if (r < ROUNDS) add({ type: 'PINDAH', section: 'isian', round: r, label: `Putaran ${r} · Pindah Pos`, duration: d.pindah });
    }
    add({ type: 'TRANSISI', section: 'isian', label: 'Kembali ke Basecamp', duration: d.transisi });
  };
  add({ type: 'INTRO', section: 'intro', label: 'Intro / Pengarahan', duration: d.intro });
  if (order === 'uraian-first') { uraian(); isian(); } else { isian(); uraian(); }
  add({ type: 'PENUTUPAN', section: 'closing', label: 'Penutupan', duration: d.penutupan });
  list.forEach((p, i) => { p.prevType = list[i - 1]?.type ?? null; p.nextType = list[i + 1]?.type ?? null; });
  return list;
}

export function phaseHeadline(phase) {
  if (!phase) return '';
  if (phase.round) return `ISIAN SINGKAT · PUTARAN ${phase.round}/${ROUNDS} · ${PHASE_TITLES[phase.type]}`;
  return PHASE_TITLES[phase.type];
}

/** Sentence announced after the bell that starts phase `idx` (idx >= phases.length = event finished). */
/** Which announcement a phase uses: { key, n } (key = a voiceLines key; n = putaran number or null). */
export function voiceKeyFor(phases, idx) {
  if (idx >= phases.length) return { key: 'selesai', n: null };
  const ph = phases[idx];
  switch (ph.type) {
    case 'INTRO': return { key: 'intro', n: null };
    case 'PINDAH_AWAL': return { key: ph.prevType === 'URAIAN' ? 'pindahAwalSetelahUraian' : 'pindahAwal', n: null };
    case 'SOAL': return { key: 'putaranMulai', n: ph.round };
    case 'PINDAH': return { key: 'putaranSelesai', n: ph.round };
    case 'TRANSISI': return { key: 'isianSelesai', n: null };
    case 'URAIAN': return { key: 'uraianMulai', n: null };
    case 'PENUTUPAN': return { key: ph.prevType === 'URAIAN' ? 'penutupanSetelahUraian' : 'penutupanSetelahIsian', n: null };
    default: return null;
  }
}

export function voiceTextFor(phases, idx, lines = DEFAULT_VOICE_LINES) {
  const L = { ...DEFAULT_VOICE_LINES, ...(lines || {}) };
  const fmt = (t, n) => String(t).replace(/\{n\}/g, String(n));
  if (idx >= phases.length) return L.selesai;
  const ph = phases[idx];
  switch (ph.type) {
    case 'INTRO': return L.intro;
    case 'PINDAH_AWAL': return ph.prevType === 'URAIAN' ? L.pindahAwalSetelahUraian : L.pindahAwal;
    case 'SOAL': return fmt(L.putaranMulai, ph.round);
    case 'PINDAH': return fmt(L.putaranSelesai, ph.round);
    case 'TRANSISI': return fmt(L.isianSelesai, ROUNDS);
    case 'URAIAN': return L.uraianMulai;
    case 'PENUTUPAN': return ph.prevType === 'URAIAN' ? L.penutupanSetelahUraian : L.penutupanSetelahIsian;
    default: return '';
  }
}

/** Which groups should be shown "in" a room during a given phase (admin matrix). */
export function roomOccupants(room, phase) {
  if (!phase) return [];
  switch (phase.type) {
    case 'INTRO': case 'PINDAH_AWAL': case 'URAIAN': case 'PENUTUPAN':
      return isBasecamp(room) ? GROUPS.filter((g) => g.subject === BASECAMPS[room]) : [];
    case 'SOAL': case 'PINDAH': {
      const g = occupant(room, phase.round);
      return g ? [g] : [];
    }
    case 'TRANSISI': {
      const g = occupant(room, ROUNDS);
      return g ? [g] : [];
    }
    default: return [];
  }
}

/** What a Tour Guide must do with `group` during `phase` (idle/finished handled by the caller). */
export function guideStep(group, phase) {
  const bc = basecampRoom(group.subject);
  const toStart = () => ({ label: 'Pos awal (Putaran 1)', move: moveInfo(bc, group.start), q: questionNo(group, 1) });
  switch (phase.type) {
    case 'INTRO':
      return { kind: 'gather', room: bc, next: phase.nextType === 'URAIAN' ? { label: 'Ronde Uraian (tetap di Basecamp)' } : toStart() };
    case 'PINDAH_AWAL':
      return { kind: 'move', room: bc, move: moveInfo(bc, group.start), next: { label: 'Putaran 1', q: questionNo(group, 1) } };
    case 'SOAL': {
      const r = phase.round, room = groupRoom(group, r);
      const dest = r < ROUNDS ? groupRoom(group, r + 1) : bc;
      return {
        kind: isRestRoom(room) ? 'rest' : 'work', room, round: r, q: questionNo(group, r),
        next: { label: r < ROUNDS ? `Putaran ${r + 1}` : 'Kembali ke Basecamp', move: moveInfo(room, dest), q: r < ROUNDS ? questionNo(group, r + 1) : null },
      };
    }
    case 'PINDAH': {
      const r = phase.round, room = groupRoom(group, r);
      return { kind: 'move', room, round: r, move: moveInfo(room, groupRoom(group, r + 1)), next: { label: `Putaran ${r + 1}`, q: questionNo(group, r + 1) } };
    }
    case 'TRANSISI': {
      const room = groupRoom(group, ROUNDS);
      return { kind: 'move', room, move: moveInfo(room, bc), next: { label: phase.nextType === 'URAIAN' ? 'Ronde Uraian' : 'Penutupan' } };
    }
    case 'URAIAN':
      return { kind: 'stay', room: bc, next: phase.nextType === 'PINDAH_AWAL' ? toStart() : { label: 'Penutupan' } };
    case 'PENUTUPAN':
    default:
      return { kind: 'stay', room: bc, next: null };
  }
}

// ----------------------------------------------------- timer / server clock --
let serverOffset = 0; // serverTime - localTime, in ms (set by firebase-config.syncServerClock)
export const setServerOffset = (ms) => { serverOffset = Number.isFinite(ms) ? ms : 0; };
export const getServerOffset = () => serverOffset;
export const serverNow = () => Date.now() + serverOffset;

/** Milliseconds remaining in the current phase (may be negative once expired). */
export function remainingMs(live, now = serverNow()) {
  if (!live || live.phaseIndex < 0) return 0;
  if (live.isFrozen) return Math.max(0, live.remainingOnFreeze || 0);
  return (live.phaseEndTime || 0) - now;
}

/** 'idle' | 'running' | 'paused' | 'frozen' | 'finished' */
export function liveStatus(live, phases) {
  if (!live || live.phaseIndex < 0) return 'idle';
  if (live.phaseIndex >= phases.length) return 'finished';
  if (live.isFrozen) return live.frozenKind === 'freeze' ? 'frozen' : 'paused';
  return 'running';
}

export function formatClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}
/** "04:00" | "1:30:00" | "240" -> seconds (NaN if invalid). */
export function parseDuration(str) {
  const t = String(str).trim();
  if (!t) return NaN;
  if (/^\d+$/.test(t)) return parseInt(t, 10);
  const parts = t.split(':').map((x) => x.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return NaN;
  const n = parts.map(Number);
  return n.length === 2 ? n[0] * 60 + n[1] : n[0] * 3600 + n[1] * 60 + n[2];
}
/** Parse "+45", "-10", "45" -> signed seconds (NaN if invalid). */
export function parseSignedSeconds(str) {
  const t = String(str).trim().replace(/d$/i, '');
  return /^[+-]?\d+$/.test(t) ? parseInt(t, 10) : NaN;
}
export const totalSeconds = (phases) => phases.reduce((a, p) => a + p.duration, 0);

// ------------------------------------------------------------ image slots --
export const ROUND1_SLOTS = Array.from({ length: 10 }, (_, i) => `r${i + 1}`);
export const ESSAY_SLOTS = ['e1', 'e2', 'e3'];
export const ALL_SLOTS = [...ROUND1_SLOTS, ...ESSAY_SLOTS];
export const imageKey = (subjectId, slot) => `${subjectId}/${slot}`;

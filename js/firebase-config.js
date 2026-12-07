// ============================================================================
// COSMIC — firebase-config.js
// Centralised Firebase v10 modular SDK setup. Firestore ONLY (no Storage / Auth).
//
// 1) Firebase console -> Project settings -> "Your apps" -> Web app -> copy config.
// 2) Paste the values below (replace every YOUR_... placeholder).
// 3) Firestore Database -> create database -> apply the rules in /firestore.rules
// ============================================================================
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, onSnapshot, setDoc, getDocs, getDocFromServer, deleteDoc, runTransaction, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { SUBJECT_IDS, setServerOffset, serverNow } from './rotation-engine.js';

const firebaseConfig = {
  apiKey: "AIzaSyAYldU6wKnAhSm-Hdu1aVns6lbgKHXe7Bc",
  authDomain: "gen-lang-client-0785381999.firebaseapp.com",
  projectId: "gen-lang-client-0785381999",
  storageBucket: "gen-lang-client-0785381999.firebasestorage.app",
  messagingSenderId: "278789533856",
  appId: "1:278789533856:web:c36dbaefd38184f67059c5"
};
// Nama database Firestore. Isi '(default)' bila memakai database bawaan, atau nama database
// yang kamu buat di Firebase Console (mis. 'cosmic2027').
export const DATABASE_ID = 'cosmic2027';

export const CONFIGURED = !String(firebaseConfig.apiKey).startsWith('YOUR_');

const app = initializeApp(firebaseConfig);

// Offline-tolerant cache shared across tabs; falls back to the default instance if unsupported.
let db;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  }, DATABASE_ID);
} catch (e) {
  console.warn('[COSMIC] persistent cache unavailable, using default Firestore.', e);
  db = getFirestore(app, DATABASE_ID);
}
export { db, doc, collection, onSnapshot, setDoc, deleteDoc, runTransaction, getDocs };

// ---------------------------------------------------------------- refs -----
export const liveRef = () => doc(db, 'competition', 'liveState');
export const configRef = () => doc(db, 'competition', 'config');

/** Live competition state. cb(data|null, metadata). fromCache flips to false once the server confirmed it. */
export const subscribeLive = (cb) =>
  onSnapshot(liveRef(), { includeMetadataChanges: true }, (s) => cb(s.exists() ? s.data() : null, s.metadata, s),
    (e) => console.error('[liveState]', e));

export const subscribeConfig = (cb) =>
  onSnapshot(configRef(), { includeMetadataChanges: true }, (s) => cb(s.exists() ? s.data() : null, s.metadata, s),
    (e) => { console.error('[config]', e); cb(undefined, null, null, e); });

/**
 * Listen to question images of all 6 subjects.
 * Layout: questions/{subjectId}            (metadata doc)
 *         questions/{subjectId}/images/{r1..r10, e1..e3}  { data: 'data:image/...;base64,...', w, h, bytes, updatedAt }
 * (Images live in a sub-collection because Firestore documents are capped at 1 MiB.)
 * onChange receives a Map("MTK_SD/r1" -> docData).
 */
export function watchQuestionImages(onChange) {
  const store = new Map();
  let t = null;
  const unsubs = SUBJECT_IDS.map((sid) =>
    onSnapshot(collection(db, 'questions', sid, 'images'), (snap) => {
      snap.docChanges().forEach((ch) => {
        const key = `${sid}/${ch.doc.id}`;
        if (ch.type === 'removed') store.delete(key); else store.set(key, ch.doc.data());
      });
      clearTimeout(t);
      t = setTimeout(() => onChange(store), 60);
    }, (e) => console.error('[questions]', sid, e))
  );
  return () => unsubs.forEach((u) => u());
}

// ------------------------------------------------------------ custom audio ---
/**
 * Custom bell files (optional). Layout:
 *   audio/{start|move|warn}                { kind, name, mime, bytes, chunks, updatedAt }
 *   audio/{kind}/parts/{0..n-1}            { n, d: <base64 slice> }
 * Files are split into 700k-char slices because one Firestore document is capped at 1 MiB.
 */
export const AUDIO_MAX_BYTES = 2000000;
const AUDIO_CHUNK = 700000;

const fileToBase64 = (file) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(',')[1] || '');
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(file);
});

export async function saveAudio(kind, file) {
  if (file.size > AUDIO_MAX_BYTES) throw new Error(`File terlalu besar (maks ${AUDIO_MAX_BYTES / 1000000} MB)`);
  const b64 = await fileToBase64(file);
  const chunks = [];
  for (let i = 0; i < b64.length; i += AUDIO_CHUNK) chunks.push(b64.slice(i, i + AUDIO_CHUNK));
  for (let i = 0; i < chunks.length; i++) await setDoc(doc(db, 'audio', kind, 'parts', String(i)), { n: i, d: chunks[i] });
  // meta last: clients only (re)load once the meta document changes
  await setDoc(doc(db, 'audio', kind), {
    kind, name: file.name, mime: file.type || 'audio/mpeg', bytes: file.size, chunks: chunks.length, updatedAt: Date.now(),
  });
  // drop stale slices from a previous, longer file
  const old = await getDocs(collection(db, 'audio', kind, 'parts'));
  await Promise.all(old.docs.filter((d) => d.data().n >= chunks.length).map((d) => deleteDoc(d.ref || doc(db, 'audio', kind, 'parts', d.id))));
}

export async function deleteAudio(kind) {
  await deleteDoc(doc(db, 'audio', kind)); // meta first => every client falls back to the default bell
  const parts = await getDocs(collection(db, 'audio', kind, 'parts'));
  await Promise.all(parts.docs.map((d) => deleteDoc(doc(db, 'audio', kind, 'parts', d.id))));
}

async function fetchAudioBuffer(meta) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const snap = await getDocs(collection(db, 'audio', meta.kind, 'parts'));
    const parts = snap.docs.map((d) => d.data()).filter((p) => p.n < meta.chunks).sort((a, b) => a.n - b.n);
    if (parts.length === meta.chunks) {
      const bin = atob(parts.map((p) => p.d).join(''));
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8.buffer;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('audio parts incomplete');
}

/** onAudio(kind, { arrayBuffer, meta } | null). Called once per change (and once on load). */
export function watchCustomAudio(onAudio) {
  const seen = new Map();
  return onSnapshot(collection(db, 'audio'), (snap) => {
    snap.docChanges().forEach(async (ch) => {
      const kind = ch.doc.id, meta = ch.doc.data();
      if (ch.type === 'removed') { seen.delete(kind); onAudio(kind, null); return; }
      if (seen.get(kind) === meta.updatedAt) return;
      seen.set(kind, meta.updatedAt);
      try { onAudio(kind, { arrayBuffer: await fetchAudioBuffer({ ...meta, kind }), meta }); }
      catch (e) { console.warn('[audio] load failed', kind, e); seen.delete(kind); }
    });
  }, (e) => console.error('[audio]', e));
}

// ----------------------------------------------------------- server clock ---
/**
 * Estimates (serverTime - localTime) using a serverTimestamp() round-trip and keeps the
 * smallest-RTT sample. Result is stored in rotation-engine (serverNow()).
 * Nothing in the competition is ever ticked through Firestore: every client counts down
 * locally against `phaseEndTime`.
 */
export async function syncServerClock(samples = 3) {
  let id = null;
  try { id = sessionStorage.getItem('cosmic_clock_id'); } catch {}
  if (!id) {
    id = Math.random().toString(36).slice(2, 10);
    try { sessionStorage.setItem('cosmic_clock_id', id); } catch {}
  }
  const ref = doc(db, 'meta', `clock_${id}`);
  let best = null;
  for (let i = 0; i < samples; i++) {
    try {
      const t0 = Date.now();
      await setDoc(ref, { t: serverTimestamp(), n: i });
      const t1 = Date.now();
      const snap = await getDocFromServer(ref);
      const serverMs = snap.data()?.t?.toMillis?.();
      if (!serverMs) continue;
      const rtt = t1 - t0;
      const offset = serverMs - (t0 + t1) / 2; // commit happens ~mid-way through the write round trip
      if (!best || rtt < best.rtt) best = { rtt, offset };
    } catch (e) { /* offline: keep previous offset */ }
  }
  if (best) setServerOffset(best.offset);
  return best;
}
/** Re-sync now and every `everyMs` (default 5 min). */
export function startClockSync(everyMs = 300000) {
  syncServerClock();
  return setInterval(syncServerClock, everyMs);
}

/** Room heartbeat -> rooms/{roomId}. Timestamp is server-adjusted local time (no extra read needed). */
export function writeHeartbeat(roomId, data = {}) {
  return setDoc(doc(db, 'rooms', roomId), { roomId, lastSeenMs: serverNow(), ...data }, { merge: true });
}

/** Shows a red banner when firebase-config.js still has placeholders. */
export function showConfigWarning() {
  if (CONFIGURED) return;
  const el = document.createElement('div');
  el.className = 'fixed bottom-3 left-1/2 -translate-x-1/2 z-[200] px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold shadow-xl';
  el.textContent = 'Firebase belum dikonfigurasi — isi js/firebase-config.js';
  document.body.appendChild(el);
}

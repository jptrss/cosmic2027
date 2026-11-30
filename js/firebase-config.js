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
  doc, collection, onSnapshot, setDoc, getDocFromServer, deleteDoc, runTransaction, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { SUBJECT_IDS, setServerOffset, serverNow } from './rotation-engine.js';

const firebaseConfig = {
  apiKey: 'YOUR_API_KEY',                       // <-- paste
  authDomain: 'YOUR_PROJECT_ID.firebaseapp.com', // <-- paste
  projectId: 'YOUR_PROJECT_ID',                 // <-- paste
  storageBucket: 'YOUR_PROJECT_ID.appspot.com', // (unused, kept for completeness)
  messagingSenderId: 'YOUR_SENDER_ID',          // <-- paste
  appId: 'YOUR_APP_ID',                         // <-- paste
};

export const CONFIGURED = !String(firebaseConfig.apiKey).startsWith('YOUR_');

const app = initializeApp(firebaseConfig);

// Offline-tolerant cache shared across tabs; falls back to the default instance if unsupported.
let db;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (e) {
  console.warn('[COSMIC] persistent cache unavailable, using default Firestore.', e);
  db = getFirestore(app);
}
export { db, doc, collection, onSnapshot, setDoc, deleteDoc, runTransaction };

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

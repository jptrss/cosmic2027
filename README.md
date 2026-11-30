# COSMIC — Competition Management App

Static site (HTML + ES Modules + Tailwind CDN), **no build step**. Real-time via Firebase Firestore.

| Page | Purpose |
|---|---|
| `index.html` | Landing portal (3 role cards) |
| `admin.html` | Mission Control (PIN `2026` by default) |
| `room.html` | IFP kiosk for P1–P10, J1, J2 |
| `guide.html` | Tour Guide pocket view (12 groups) |
| `js/rotation-engine.js` | Rotation matrix, basecamps, floors, rundown, timer maths |
| `js/firebase-config.js` | Firebase v10.12 Firestore setup, server-clock sync, heartbeat |

## Setup (5 minutes)
1. Firebase console → create project → **Firestore Database** (production mode, any region near Jakarta, e.g. `asia-southeast2`).
2. Project settings → *Your apps* → add **Web app** → copy the config into `js/firebase-config.js`.
3. Firestore → **Rules** → paste `firestore.rules` → Publish.
4. Deploy: drag this folder into Vercel (or `vercel --prod`). No settings needed.
5. Open `/admin.html` → PIN `2026` → the first load creates `competition/config` and `competition/liveState`.
6. **Bank Soal** tab → upload 10 rotation + 3 essay images for each of the 6 subjects.
7. On each IFP open `/room.html`, tap its room once (fullscreen + sound + wake-lock activate).

## Firestore layout
```
competition/config      { durations{...sec}, pin, briefingRules[] }
competition/liveState   { phaseIndex, phaseEndTime, phaseDurationMs, isFrozen, frozenKind,
                          remainingOnFreeze, autoAdvance, ifpMuted, seq }
questions/{subjectId}                 { subject, updatedAt }
questions/{subjectId}/images/{slot}   { data:'data:image/webp;base64,…', w, h, bytes }   slot = r1..r10, e1..e3
rooms/{roomId}          { lastSeenMs, phaseIndex, wakeLock, imgs, muted }   (heartbeat every 5 s)
meta/clock_{id}         { t: serverTimestamp }   (server-clock offset probe)
```
`subjectId` ∈ `MTK_SD, IPA_SD, IPS_SD, MTK_SMP, IPA_SMP, IPS_SMP`.
Images sit in a sub-collection (not all in one document) because a Firestore document is capped at 1 MiB.

## How timing works
* Firestore never receives countdown ticks. Admin writes `phaseEndTime` once per phase change.
* Each client estimates `serverOffset` (via a `serverTimestamp()` round trip, re-synced every 5 min) and renders `phaseEndTime − serverNow()` every animation frame.
* Pause/Freeze store `remainingOnFreeze`; resume writes a new `phaseEndTime`.
* **AUTO-ADVANCE runs in the admin tab.** Keep one admin tab open (preferably its own visible window — browsers throttle hidden tabs). If it closes, rooms show `WAKTU HABIS` until someone presses NEXT.

## Rundown (28 phases ≈ 2 h 08 m 30 s with defaults)
INTRO 15:00 → PINDAH POS AWAL 03:00 → 12 × (SOAL 04:00 → PINDAH 01:30) → TRANSISI RONDE 2 06:00 → RONDE 2 30:00 → PENUTUPAN 10:00.
The PINDAH POS after R12 is skipped: TRANSISI RONDE 2 is that movement (everyone walks to their basecamp).

## Stairs
Going up (Lt. 2 → 3) = **Tangga Selatan**, going down (Lt. 3 → 2) = **Tangga Utara** (J1 → P6 up, J2 → P1 down).

## Free-tier budget (Spark plan, 20 k writes / 50 k reads per day)
The 12 heartbeats every 5 s are ~17 k writes in a 2 h event, and the admin reads each of them. That fits, but **don't run long rehearsals with all 12 screens open on the same day**; heartbeat rate is the `setInterval(beat, 5000)` in `js/room.js`.

## Notes / limits
* PIN is a client-side lock only. Rules are open for event day — lock the project afterwards.
* Wake Lock needs HTTPS (Vercel is) and a recent Chromium/Safari. Audio needs one tap after a page reload (a hint chip appears).
* Pages need internet to load (Tailwind/Firebase CDNs). Firestore's local cache keeps already-loaded data usable through short Wi-Fi drops.

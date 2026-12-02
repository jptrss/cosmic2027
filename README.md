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
rooms/{roomId}          { lastSeenMs, phaseIndex, wakeLock, imgs, muted, customAudio }   (heartbeat every 5 s)
audio/{kind}            { name, mime, bytes, chunks, updatedAt }  +  audio/{kind}/parts/{n} { n, d }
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
Urutan ronde dipilih di Admin → **Pengaturan → Urutan Ronde** (terkunci selama acara berjalan; ubah sebelum Mulai atau setelah Reset):
* **Isian Singkat dulu:** INTRO → PINDAH POS AWAL → 12 × (SOAL 04:00 → PINDAH 01:30) → KEMBALI KE BASECAMP 06:00 → RONDE URAIAN 30:00 → PENUTUPAN.
* **Uraian dulu:** INTRO → RONDE URAIAN 30:00 (di basecamp) → PINDAH POS AWAL → 12 × (SOAL → PINDAH) → KEMBALI KE BASECAMP → PENUTUPAN.

Pindah pos setelah Putaran 12 dilewati: "Kembali ke Basecamp" adalah perpindahan itu. Selama **Ronde Uraian**, IFP di basecamp hanya menampilkan **timer besar** (tanpa soal); ruangan lain menampilkan "Ronde Uraian sedang berlangsung di basecamp". Slot gambar uraian (e1–e3) tidak dipakai lagi; data lama di Firestore dibiarkan.

## Lantai, tangga & urutan soal
* **J1 = Lantai 3** (dekat Tangga Utara), **J2 = Lantai 2** (dekat Tangga Selatan).
  Jalur: P1–P5 (Lt.2) → **naik via Tangga Utara** → J1 → P6–P10 (Lt.3) → **turun via Tangga Selatan** → J2 → P1.
  Konvensi yang sama dipakai di semua perpindahan (juga ke/dari Basecamp): naik = Tangga Utara, turun = Tangga Selatan
  (ubah di `STAIRS` pada `js/rotation-engine.js` bila perlu).
* **Soal tetap per ruang:** P1 selalu Soal 1, P2 Soal 2 … P10 Soal 10, di setiap putaran (J1/J2 = Sesi Jeda).
  Di Bank Soal, slot "Soal N" = gambar yang tampil di ruang PN.

## Suara bel
Bel bawaan (sintesis): Start ≈ 6 dtk, Pindah Pos ≈ 9 dtk, Peringatan 30 dtk ≈ 3,5 dtk.
Admin → **Pengaturan → Suara Bel**: unggah audio sendiri (mp3/wav/ogg/m4a, maks. 2 MB) per jenis bel; diputar penuh di semua IFP & Admin.
Disimpan di Firestore `audio/{start|move|warn}` + `audio/{kind}/parts/{n}` (dipecah per 700 KB). Jika rules proyek kamu dibatasi per koleksi, tambahkan:
```
match /audio/{k} { allow read, write: if true; }
match /audio/{k}/parts/{p} { allow read, write: if true; }
```

## Pengumuman suara
Setelah setiap bel selesai, layar membacakan kalimat Bahasa Indonesia, mis. "Ronde Uraian dimulai.", "Putaran 1 dimulai.", "Putaran 1 selesai. Saatnya pindah pos." (istilah: **Putaran**). Juga untuk peringatan 30 detik dan penutupan.
Semua kalimat bisa diubah di Admin → Pengaturan → **Pengumuman Suara** (`{n}` = nomor putaran; tombol ▶ Tes), plus kecepatan bicara dan pilihan voice. Bisa dimatikan: di Admin (lokal) atau untuk semua IFP (tab Kontrol → Suara).
Catatan penting:
* Suara memakai Web Speech API milik browser — tiap IFP/komputer admin perlu punya **voice Indonesia** (Windows: Settings → Speech → Add voices → Indonesian; Android: Google TTS → Indonesia). Tanpa itu suara terdengar beraksen asing; Matriks Ruangan menandai IFP tanpa voice Indonesia.
* Setelah halaman di-reload, ketuk layar sekali agar browser mengizinkan suara/bel.
* Pengaturan (urutan, kalimat, kecepatan) disimpan di `competition/config`; mute IFP di `competition/liveState.voiceMuted`.

## Tampilan soal di IFP
Layar soal memakai header satu baris tipis (~6% tinggi layar: ruang, grup, "Soal ke-X dari 10", timer); gambar mengisi seluruh area di bawahnya.
Bila gambar lebih tinggi daripada panel, tombol **↔ Lebar penuh** muncul: gambar selebar panel penuh dan bisa digeser naik/turun (pilihan diingat per perangkat).

## Free-tier budget (Spark plan, 20 k writes / 50 k reads per day)
The 12 heartbeats every 5 s are ~17 k writes in a 2 h event, and the admin reads each of them. That fits, but **don't run long rehearsals with all 12 screens open on the same day**; heartbeat rate is the `setInterval(beat, 5000)` in `js/room.js`.

## Notes / limits
* PIN is a client-side lock only. Rules are open for event day — lock the project afterwards.
* Wake Lock needs HTTPS (Vercel is) and a recent Chromium/Safari. Audio needs one tap after a page reload (a hint chip appears).
* Pages need internet to load (Tailwind/Firebase CDNs). Firestore's local cache keeps already-loaded data usable through short Wi-Fi drops.

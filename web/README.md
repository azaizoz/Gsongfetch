# songfetch web app

Personal web front end for songfetch: login, library, album page and player
(Phase 1), add album or single song, preview, job queue and Downloads
(Phase 2 + PLAN-V2 Phase 2), and
review of doubtful downloads with keep/delete (Phase 3), and an
installable PWA with offline saved music (Phase 4), and playlists with
player settings (PLAN-V2 Phase 3), and YouTube playlist import
(PLAN-V2 Phase 4), and all songs of an artist (PLAN-V2 Phase 5), and
Discover: public YouTube playlists for library artists, no account,
cached in `data/web/discover.json` for 24h (PLAN-V2 Phase 6). Flask serves the API and the built React frontend from one port,
bound to `127.0.0.1` only. Tailscale Serve provides HTTPS on your tailnet.
Never expose it to the public internet, and never use Tailscale Funnel.

The library is the files in `data/music/` (or `$SONGFETCH_MUSIC` when set),
with tags read by mutagen. There is no database.

## Setup (on the home PC)

```bash
cd ~/songfetch
./setup.sh                                   # yt-dlp venv, if not done yet
venv/bin/pip install -r server/requirements.txt
cd web && npm install && npm run build && cd ..
```

## Choose your password

Run this in your own terminal. It asks twice with echo off and writes
`~/.config/songfetch/env` with chmod 600. The password never goes in chat
or git.

```bash
cd ~/songfetch && venv/bin/python server/set_password.py
```

## Run it as a service

```bash
mkdir -p ~/.config/systemd/user
cp ~/songfetch/server/songfetch-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now songfetch-web
systemctl --user status songfetch-web
```

## HTTPS over Tailscale

```bash
tailscale serve --bg http://127.0.0.1:8770
tailscale serve status
```

Then open `https://fedora.taila8b181.ts.net/` on your phone or PC
(your PC's MagicDNS name; check `tailscale status` if it ever changes).
If `tailscale serve` asks for HTTPS certificates, enable them in the
Tailscale admin console (DNS page) and run the command again.

## Run manually (no service)

```bash
cd ~/songfetch
set -a; . ~/.config/songfetch/env; set +a
venv/bin/python -m server        # http://127.0.0.1:8770
```

Frontend development: `cd web && npm run dev` (proxies `/api` to port 8770).
Rebuild after frontend changes: `cd web && npm run build`.

## Tests

```bash
cd ~/songfetch
venv/bin/python -m unittest discover -s server/tests -v
cd web && npm run typecheck && npm run build && npm test
```

Tests use temp folders and tagged files made with mutagen; the Deezer
lookup and the songfetch runner are faked. They never contact YouTube or
Deezer and never download anything.

## Configuration

Environment variables (in `~/.config/songfetch/env`, chmod 600):

| Variable | Meaning |
|---|---|
| `SONGFETCH_PASSWORD_HASH` | werkzeug password hash (set by `set_password.py`) |
| `SONGFETCH_SESSION_SECRET` | session cookie signing secret (same script) |
| `SONGFETCH_DATA` | data folder, default `~/songfetch/data` |
| `SONGFETCH_MUSIC` | music folder, default `$SONGFETCH_DATA/music` |
| `SONGFETCH_PORT` | port on 127.0.0.1, default `8770` |

## IDs

Track ID = `t_` + sha256 prefix of the normalized
`albumartist|album|disc|track|artist|title` — the disc number is included,
so disc 1 track 1 and disc 2 track 1 differ. Album ID = `a_` + sha256 prefix
of `albumartist|album|year`. If two files have identical tags, each colliding
ID gets a short suffix from its path relative to the music folder, so IDs
never collide. File paths are never taken from user input; stream and cover
endpoints look IDs up in a fresh scan.

## Phase 2: add album or single song, preview, downloads

Endpoints (all need login; POSTs also need the CSRF token):

| Endpoint | Purpose |
|---|---|
| `POST /api/preview` | Deezer lookup for `{artist, album, year?, genre?}`; writes nothing. Returns cover, tracks, size estimate and warnings (different name found, already queued, already in library, tracks left out). Not found is `200` with `found: false`. |
| `POST /api/jobs` | Re-runs the lookup server-side, writes the next batch file(s) in `data/batches/` and queues a download job. `409` if every track is already queued or in the library, `422` if not found. |
| `GET /api/jobs` | Jobs newest-first with progress from the batch files, `data/get_log.jsonl` and `data/verify.jsonl`. |
| `POST /api/jobs/<id>/retry` | Rerun a paused or failed job's **same** batch. |
| `POST /api/song-search` | Deezer track search for `{artist?, title}`; up to 5 matches (cover, artist, album, duration), each flagged `alreadyOwned` (by song key) / `alreadyQueued`. Writes nothing. |
| `POST /api/song-preview` | Preview one picked song by `{dzId}` only; the track and its real album are re-fetched server-side. Same payload shape as `/api/preview` plus `kind: "song"`, `title`, `albumArtist`, `duration`. Writes nothing. |
| `POST /api/song-jobs` | Queue one picked song by `{dzId}` as a one-row batch in the exact album-row format (real album name/artist kept in tags and folders), same queue, sound check and Review as albums. `409` if already in the library or already queued, `422` if not found on Deezer. |

Single-song Deezer calls are bounded (one attempt, 8s timeout, capped
response, fixed `api.deezer.com` host) and rate-limited to 20 calls per
minute per IP across search/preview/create (`429`). An already-owned
song is shown as "Already in your library" and is never downloadable
again; adding its whole album later fetches only the missing songs
(already-queued / already-owned checks). Job records carry
`kind: "album" | "song"` (absent on older jobs = album) and, for songs,
`title`; Downloads names a song job by its song.

Artist/album/year/genre and song artist/title reject `|`,
newlines/control characters and a leading `#`; year must be four
digits. Batch numbers and job IDs are server-generated; no path or
shell command is built from user input, and song title/artist/album/
cover are never taken from the client — only the Deezer track ID is.

Queue state lives in `data/web/jobs.json` (written atomically, survives
restarts; a job left running/busy is requeued on startup because `get.py`
skips finished songs). Job logs are in `data/web/logs/<job-id>.log`.
One job runs at a time, FIFO, as `songfetch run NN` per batch.

States: `queued` waiting its turn; `running` downloading; `busy` a manual
`songfetch run` holds `data/run.lock`, so the job waits instead of failing;
`paused` songfetch exited 75 (YouTube kept refusing — it already retried
internally with 20-minute waits before giving up, and the Downloads screen
says so while it waits); `failed` another error; `done`. Retry reruns the
same batch: `wishlist.py` skips songs any batch already queued, so adding
the same album again is refused with `409` — retry is the way back.

To test Phase 2: open the site, **Add**, enter an artist and album,
**Find album**, check the preview and warnings, **Confirm request**, then
watch **Downloads** (it polls while a job is active). When it finishes, the
album appears in the Library. For a single song: **Add**, switch to
**Song**, search, pick one of the matches, check the preview, **Confirm
request**; only that song downloads, under its real album.

## Phase 3: review doubtful downloads

Downloads the sound check could not confirm land in `data/review/NN/`
instead of the music folder. The **Review** screen (nav badge shows
how many are waiting) lists each one with its real cover and the
honest reason it needs a listen: the sound difference from the album
preview, the video title and channel it came from, and how its length
differs from the album version. Play it in the normal player, then
**Keep** or **Delete** (Delete asks first).

Endpoints (all need login; the POST also needs the CSRF token):

| Endpoint | Purpose |
|---|---|
| `GET /api/review` | Undecided review items joined from `data/added.jsonl`, the batch file, `data/get_log.jsonl`, `data/verify.jsonl` and the file tags, with `reasons` (soundErr, verifyState, videoTitle, channel, lengthDiffSec, expectedDuration, summary). |
| `GET /api/review/<id>/stream` | Stream that review file (Range supported). ID lookup only; unknown or decided IDs are `404`. |
| `POST /api/review/<id>` | `{action: "keep"}` moves it into the music folder (`safe(albumArtist)/safe(album)/`, same naming as `get.py add`, collision suffix if needed); `{action: "delete"}` removes the file from the review folder. Bad action `400`, unknown `404`, already decided `409`. |

`songfetch add` records the final path of every file it moves
as an append-only row in `data/added.jsonl`
(`{id, batch, st: music|review, path, when}`); its CLI output is
unchanged. Keep appends a `st: "music"` row with the final path.
Decisions are recorded atomically in `data/web/review.json`, and
decided items never list again. Files that were already in
`data/review/` before `added.jsonl` existed still list: they are
matched to a batch row by batch folder and tags/filename when
possible, and shown with whatever is known otherwise. No path is
ever taken from user input — the client sends only the review ID
(`r_<batch>_<song id>`, or a hash of the relative path when unmatched)
and the action, and resolved paths are checked inside the review and
music folders before anything is moved or deleted.

## Phase 4: PWA + offline saved music

The app is an installable PWA: `web/public/manifest.webmanifest`
(standalone, `#101110` theme), 192/512 + maskable icons matching the lime
wave logo, and a hand-written service worker (`web/public/sw.js`, no new
dependency). Open the site over Tailscale HTTPS on your phone and use
"Add to Home Screen" / "Install app" in the browser menu.

How offline works:

- **App shell:** the service worker precaches `index.html`, the hashed
  JS/CSS bundle, manifest, icons and the self-hosted fonts in a versioned
  cache. Navigations are cache-first with a timed background
  revalidation, and hashed assets are cache-first, so the shell renders
  immediately even when the home PC accepts connections but never
  answers (Tailscale up, PC asleep). Every request — service worker and
  page alike — has a short timeout (status 3s soft / 15s hard, most API
  calls 5–8s, Deezer-backed preview/job creation 20s, download-to-device
  aborts after 15s without bytes), and boot never blocks the first
  screen on the network: saved music renders first, server data merges
  in when it answers. A timeout is treated as "unreachable", never as
  "session invalid"; only an actual answer from the server sends you
  to the login screen. After an update, open the app once while the
  home PC is reachable so the new service worker installs. A new worker skips waiting and claims
  clients, and the page reloads once, so updates never strand you on an
  old shell. The server sends `no-cache` for `/`, `/sw.js` and the
  manifest, immutable caching for hashed `/assets/*`.
- **`/api/*` is never cached**, so the app can honestly tell "home PC
  unreachable" apart from "signed out".
- **Saved music:** "Download to device" (album page, album cards, single
  tracks) copies the audio + cover into IndexedDB on that device, with
  per-album progress. Saving is atomic — every missing track is fetched
  first, then written in one transaction, so a failure (including running
  out of device storage, which gets a friendly message) never leaves a
  partial album. Already-saved tracks are skipped; saved badges show on
  albums and tracks; removing saved music never touches the library.
- **Offline screen:** saved albums/tracks with real storage numbers
  (saved-music bytes, browser usage/quota from `storage.estimate()`,
  persistent-storage state). Playback uses Blob URLs in the same player —
  seek, next/previous, shuffle, repeat and Media Session artwork all work
  offline. Object URLs are revoked when saved items are removed.
- **Server unreachable:** the app opens from the service-worker cache with
  no login, lands on Offline, shows "Home PC is unreachable", and Library /
  Downloads / Review / Add show honest offline states. It rechecks
  every few seconds and comes back online by itself.
- **Session expired but server reachable:** you get the login screen for
  server data, and "Listen to saved music" opens the saved library without
  signing in. The same applies after signing out.
- **Fonts:** DM Sans + Manrope are self-hosted variable woff2 files in
  `web/public/fonts/` (SIL OFL 1.1; licence texts beside them). No Google
  Fonts requests remain, and the CSP is tightened to `font-src 'self'`,
  `style-src 'self' 'unsafe-inline'`, `worker-src 'self'`,
  `manifest-src 'self'` (Deezer cover hosts stay allowed for previews).

Limits: saved music lives in the browser's storage for this origin, so it
is per device/browser and can be evicted under storage pressure if the
browser refuses persistent storage (the Offline screen says which). Very
large albums are fetched fully before the atomic write, so saving needs
roughly the album's size in free memory/storage headroom. Offline playback
covers saved tracks only — the rest of the library still needs the home PC.

## PLAN-V2 Phase 3: playlists and player

Playlists store song keys (plus a title/artist snapshot), never copies
of files, in `data/web/playlists.json` (atomic write). Create, rename
and delete playlists; add songs from All music, an album page, the
library, or the playlist's own song picker; reorder with up/down;
deleting a playlist deletes no music. An entry whose song is not in
the library yet keeps its place, is marked "Not downloaded yet", and
is skipped when playing.

Player settings — auto-continue (when a playlist ends, continue with
the next one in your list), shuffle (random order without repeating
until every song has played), and repeat off / playlist / one — are
saved on the home PC in the same file, so phone and desktop share
them. Changes made offline are kept on the device and sync when the
home PC is reachable again.

Offline, "Download playlist" stores each song once on the device,
even if several playlists use it. Saved albums, playlists and
All-music saves are tracked as collections in IndexedDB; removing one
deletes audio only when no other saved collection still needs that
song. The Offline screen lists saved playlists in list order, and
offline playback skips songs that are not saved.

## PLAN-V2 Phase 4: import a YouTube playlist

In **Playlists → Import from YouTube**, paste a public or unlisted
YouTube / YouTube Music playlist link. The home PC reads it with
yt-dlp (no account, no cookies; private playlists, Watch Later,
Liked and radio/mix lists cannot be imported) and matches every song
on Deezer. The preview writes nothing and shows, in the original
order:

- **Already have** — in your library by song key; linked, never
  downloaded again.
- **Matched** — same artist, title and version (live/remix/… must
  agree) with a close length. Ticked by default; untick any song.
- **Doubtful** — length differs, only a different version exists, or
  several versions fit. **Not ticked by default**: pick the version
  you want, or leave it out.
- **Not found** — no Deezer match, or the video is deleted/private.
  These cannot be imported.

Confirming creates the playlist immediately in the original order
(duplicates kept, downloaded once; if the name already exists a
number is added) and queues one grouped download job for only the
missing songs, through the same queue, sound check and Review as
albums. Songs still downloading keep their place in the playlist,
marked "Not downloaded yet", and appear when ready. Playlists are
capped at the first 500 songs. A preview stays valid for 15 minutes
and can be confirmed once.

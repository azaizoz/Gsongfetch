<p align="center">
  <img src="docs/assets/banner.svg" alt="Gsongfetch — whole albums, fetched, checked, and playable anywhere on your tailnet" width="100%">
</p>

<p align="center">
  <img src="docs/assets/tagline.svg" alt="Fetch a whole album in one request · Sound-checked against the album preview · Your library, on your phone, over Tailscale · Saved music keeps playing with the PC off" width="92%">
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.10%2B-101110?style=for-the-badge&logo=python&logoColor=dafa86">
  <img alt="Flask" src="https://img.shields.io/badge/Flask-backend-101110?style=for-the-badge&logo=flask&logoColor=dafa86">
  <img alt="React" src="https://img.shields.io/badge/React-19-101110?style=for-the-badge&logo=react&logoColor=dafa86">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-101110?style=for-the-badge&logo=typescript&logoColor=dafa86">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind-4-101110?style=for-the-badge&logo=tailwindcss&logoColor=dafa86">
  <img alt="PWA" src="https://img.shields.io/badge/PWA-installable-101110?style=for-the-badge&logo=pwa&logoColor=dafa86">
  <img alt="Tests" src="https://img.shields.io/badge/tests-71%20passing-dafa86?style=for-the-badge&logo=githubactions&logoColor=101110">
  <img alt="Licence" src="https://img.shields.io/badge/licence-none%20yet-555555?style=for-the-badge">
</p>

<p align="center">
  <b><a href="#-what-it-is">What it is</a></b> ·
  <b><a href="#-screenshots">Screenshots</a></b> ·
  <b><a href="#-features">Features</a></b> ·
  <b><a href="#-how-it-works">How it works</a></b> ·
  <b><a href="#-quick-start">Quick start</a></b> ·
  <b><a href="#-security-model">Security</a></b> ·
  <b><a href="#-offline-behaviour">Offline</a></b> ·
  <b><a href="#-project-structure">Structure</a></b> ·
  <b><a href="#-tests">Tests</a></b> ·
  <b><a href="#-licence">Licence</a></b>
</p>

> [!IMPORTANT]
> **Gsongfetch is a fork.** The original album downloader — the scripts in
> `tools/`, `run.sh` and `setup.sh` — is
> [**songfetch**](https://github.com/omarbounawarapy/songfetch) by
> [Omar Bounawara](https://github.com/omarbounawarapy). All credit for the
> fetching, tagging and sound-checking engine goes to him. This fork adds a
> personal web app on top of it: a Flask backend (`server/`) and an
> installable React PWA (`web/`) for browsing, playing, queueing, reviewing
> and saving albums offline — plus two small, behaviour-preserving changes to
> the scripts (a reusable lookup function in `wishlist.py`, and final-path
> recording in `get.py add`).

<p align="center"><img src="docs/assets/divider.svg" alt="" width="100%"></p>

## 🎧 What it is

Give it an artist and an album. Gsongfetch looks the album up on Deezer
(track list, cover, previews), finds each song on YouTube with
[yt-dlp](https://github.com/yt-dlp/yt-dlp), downloads it, tags it with the
cover and full metadata, and then **sound-checks it against the album
preview** with a chromaprint fingerprint — so a live version, a remix or the
wrong recording doesn't silently land in your library. Anything the check
can't confirm waits for your ears in a **Review** queue instead.

The web app turns that engine into a personal music service that lives on
your home PC:

- 📚 **Library** built straight from your files and their tags — no database.
- ▶️ **Player** with queue, shuffle, repeat, seek and lock-screen controls.
- ⬇️ **Add album** with a real preview (cover, tracks, size, warnings)
  before anything is downloaded.
- 📥 **Downloads** queue with per-track progress, pause/retry states and
  honest explanations.
- 🔍 **Review** for doubtful downloads, with the real reason each one needs
  a listen.
- 📱 **Offline** saved music that keeps playing — and seeking — with the PC
  off, in airplane mode, even when the server hangs instead of answering.

It is a **single-user, self-hosted** app. Your PC is the server, your phone
and PC are the clients, and the only way in is your own
[Tailscale](https://tailscale.com) network over HTTPS. Nothing is exposed to
the public internet.

> [!WARNING]
> Downloading from YouTube is against its terms of service, and most music
> is under copyright. What you do with this is up to you.

## 🚧 When YouTube blocks downloads

YouTube limits how much one visitor downloads (about 300 videos an hour as a
guest, 2000 signed in) and sometimes asks to confirm you are not a bot. The
download then pauses, the app shows why and when to resume, and it can send a
system notification while it is open.

To add cookies: sign in to YouTube with a spare account in a private window,
open `youtube.com/robots.txt` in that tab, export the cookies in Netscape
format, close the window, and save the file as `data/cookies.txt`. YouTube can
ban an account used this way, and the file must stay private.

## 📸 Screenshots

<p align="center">
  <img src="docs/screenshots/library-desktop.jpg" alt="Library on desktop, with the featured album" width="100%">
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/album-desktop.jpg" alt="Album page with track list and Download to device"><br><sub><b>Album page</b> — play, or save the whole album to your device.</sub></td>
    <td width="50%"><img src="docs/screenshots/add-album-desktop.jpg" alt="Add album with preview panel"><br><sub><b>Add album</b> — preview cover, tracks, size and warnings before confirming.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/downloads-desktop.jpg" alt="Downloads queue with two finished albums"><br><sub><b>Downloads</b> — one job at a time, per-track progress, retry reruns the same batch.</sub></td>
    <td width="50%"><img src="docs/screenshots/review-desktop.jpg" alt="Review queue with sound-check reasons"><br><sub><b>Review</b> — doubtful downloads with the honest reason: sound difference, source video, length drift.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="38%"><img src="docs/screenshots/library-mobile.jpg" alt="Library on a phone-width screen"><br><sub><b>Library, phone width.</b></sub></td>
    <td width="62%"><img src="docs/screenshots/offline-desktop.jpg" alt="Offline screen while the home PC is unreachable"><br><sub><b>Offline</b> — home PC unreachable, saved music still available with real storage numbers.</sub></td>
  </tr>
  <tr>
    <td width="38%"><img src="docs/screenshots/offline-mobile.jpg" alt="Offline saved music on a phone-width screen, playing"><br><sub><b>Saved music playing offline</b>, phone width.</sub></td>
    <td width="62%" valign="top">

**About these screenshots:** desktop and 390&nbsp;px browser captures of the
real app. Library and Downloads show a real collection; Review and Offline
were captured on a test instance with a small seeded library, so the counts
are smaller than a real one. The design — dark `#101110`, lime `#dafa86`,
DM Sans + Manrope — is the same on every screen.

  </td>
  </tr>
</table>

<p align="center"><img src="docs/assets/divider.svg" alt="" width="100%"></p>

## ✨ Features

| Screen | What it does |
|---|---|
| **Library** | Featured album (most recently added), search, sort, grid/list, real embedded covers, saved-to-device badges. |
| **Album** | Full track list with disc/track numbers, play album, download album or single tracks to the device. |
| **Player** | Real `<audio>` playback with Range streaming, seek, next/previous, shuffle, repeat, Media Session (lock-screen controls and artwork). |
| **Add album** | Deezer preview that writes nothing: matched name, cover, track list, size estimate, and warnings (different name found, already queued, already in library, tracks left out). |
| **Downloads** | FIFO job queue that survives restarts; `queued → running → done`, `busy` while a manual run holds the lock, `paused` when YouTube keeps refusing (exit 75), `failed` otherwise. Retry reruns the **same** batch. |
| **Review** | Doubtful downloads with cover, sound-difference %, source video title/channel and length drift. Play, **Keep** (moves into the library, collision-safe naming) or **Delete** (asks first). |
| **Offline** | Saved albums/tracks in IndexedDB, real storage usage and persistent-storage state, blob playback with seek and Media Session — no login needed when the PC is off. |
| **PWA** | Installable, hand-written service worker, self-hosted fonts, cache-first shell: first screen never blocks on the network. |

Under the hood:

- **No database.** The library is the files in `data/music/` (or
  `$SONGFETCH_MUSIC`) read through their tags with
  [mutagen](https://mutagen.readthedocs.io). Web state is small JSON files
  under `data/web/`, written atomically.
- **One download at a time**, exactly like the CLI. The queue runs
  `./run.sh NN` per batch and reads progress from the batch files,
  `data/get_log.jsonl` and `data/verify.jsonl`.
- **IDs never collide** and never come from user input: track IDs include
  the disc number, identical-tag files get a path-hash suffix, and stream /
  cover endpoints look IDs up in a fresh scan.
- **Every request has a short timeout** — service worker and page alike —
  so a hanging server (Tailscale up, PC asleep) opens the app from cache in
  about a second instead of spinning for 30+ seconds.

## 🛠 Built with

<p align="center">
  <img src="https://skillicons.dev/icons?i=py,flask,react,ts,tailwind,vite,linux,bash&theme=dark" alt="Python, Flask, React, TypeScript, Tailwind CSS, Vite, Linux, Bash">
</p>

| Layer | Tech |
|---|---|
| Downloader engine | Python + Bash, yt-dlp, Deezer track lists/covers/previews, ffmpeg chromaprint sound check, mutagen tagging |
| Backend | Flask + Waitress, one port, serves the API and the built frontend, binds `127.0.0.1` only |
| Frontend | React 19, TypeScript, Tailwind CSS 4, Vite, hand-written service worker, IndexedDB |
| Access | Tailscale Serve (HTTPS on your tailnet only), systemd user service |
| Fonts | DM Sans + Manrope, self-hosted (SIL OFL 1.1) — no Google Fonts requests |

## 🔁 How it works

```mermaid
flowchart LR
    subgraph phone["📱 Phone / PC browser"]
        PWA["React PWA<br/>library · player · downloads<br/>review · offline (IndexedDB)"]
    end
    subgraph home["🏠 Home PC"]
        FLASK["Flask backend<br/>127.0.0.1:8770"]
        QUEUE["Job queue<br/>data/web/jobs.json"]
        ENGINE["songfetch engine<br/>wishlist.py → run.sh → get.py"]
        MUSIC[("data/music/<br/>tagged files + covers")]
        REVIEW[("data/review/<br/>doubtful downloads")]
    end
    DEEZER["Deezer<br/>track list · cover · previews"]
    YT["YouTube<br/>via yt-dlp"]

    PWA -- "HTTPS over Tailscale Serve" --> FLASK
    FLASK --> QUEUE --> ENGINE
    ENGINE -- "lookup / preview" --> DEEZER
    ENGINE -- "download" --> YT
    ENGINE -- "sound check OK" --> MUSIC
    ENGINE -- "unsure" --> REVIEW
    MUSIC -- "tags + Range stream" --> FLASK
    REVIEW -- "keep / delete" --> FLASK
```

1. **Preview** — the backend reuses the engine's own lookup to show what
   would be queued. Nothing is written yet.
2. **Queue** — confirming writes the next batch file and queues one job.
   The worker runs `./run.sh NN`; finished songs are skipped on reruns, so
   retrying a paused job continues where it stopped.
3. **Fetch + tag** — each song is downloaded, converted and tagged with
   title, artist, album, year, genre, disc/track and cover.
4. **Sound check** — the download's chromaprint fingerprint is compared
   with the Deezer album preview. Confirmed songs move into the library;
   doubtful ones land in `data/review/` with their evidence attached.
5. **Listen** — stream from the PC with seek, or save albums to the device
   and listen with the PC off.

<p align="center"><img src="docs/assets/divider.svg" alt="" width="100%"></p>

## 🚀 Quick start

### Needs

Linux with Python 3.10+, ffmpeg (built with chromaprint for the sound check;
`setup.sh` tells you if yours has it) and Node.js for the web frontend.

### CLI only (the original songfetch)

```bash
git clone https://github.com/azaizoz/Gsongfetch.git
cd Gsongfetch
./setup.sh
cp albums-example.txt albums.txt   # one album per line: artist|album|year|genre
venv/bin/python tools/wishlist.py albums.txt        # preview what would be queued
venv/bin/python tools/wishlist.py albums.txt --go   # write the batches
./run.sh                                            # fetch them
```

Stop with Ctrl+C and restart whenever you like: finished songs are skipped,
songs with an error are retried on the next run, and doubtful ones wait in
`data/review/`.

### Web app (this fork)

```bash
cd ~/Gsongfetch
./setup.sh                                    # yt-dlp venv, if not done yet
venv/bin/pip install -r server/requirements.txt
cd web && npm install && npm run build && cd ..
venv/bin/python server/set_password.py         # choose your password (echo off)
```

`set_password.py` writes only a password **hash** and a session secret to
`~/.config/songfetch/env` with `chmod 600`. The password itself never goes
in chat, code or git.

Run it as a service and put it on your tailnet:

```bash
mkdir -p ~/.config/systemd/user
cp server/songfetch-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now songfetch-web

tailscale serve --bg http://127.0.0.1:8770    # HTTPS, tailnet only
tailscale serve status
```

Then open your PC's MagicDNS address (`https://<pc-name>.<tailnet>.ts.net/`)
on your phone, sign in, and use **Add to Home Screen / Install app**.
Full setup, configuration, endpoints and behaviour notes live in
[`web/README.md`](web/README.md).

> [!CAUTION]
> Never expose the app to the public internet and never use Tailscale
> Funnel. It binds `127.0.0.1` on purpose; Tailscale Serve is the door.

### Linux desktop app

The same app in its own window, with a menu entry, no browser or Tailscale
needed. It needs GTK 4 and WebKitGTK 6.0 for Python on top of the above:

```bash
sudo dnf install python3-gobject gtk4 webkitgtk6.0        # Fedora
sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-webkit-6.0   # Debian/Ubuntu
./linux/install.sh      # builds, asks for a password once, adds the menu entry
```

The app starts the server when it is not already running and stops it when you
close the window, unless a download is still going. It uses the same data
folder and settings as the web app. Server output goes to
`~/.local/state/songfetch/server.log`. The menu entry points at this checkout,
so rerun `install.sh` after moving it; `./linux/install.sh --uninstall` removes
the entry.

## 🔐 Security model

- **Single user, password login.** Hash + session secret come from an
  environment file (`chmod 600`), never from code or git.
- **Cookies** are `HttpOnly`, `Secure` (except for plain HTTP on the PC itself,
  which the desktop app uses), `SameSite=Lax`; POSTs need a CSRF
  token; login is rate-limited (5/min/IP) and the counter resets on success.
- **Strict CSP** and security headers; the only external images allowed are
  Deezer cover hosts for previews. Fonts are self-hosted.
- **No path or shell command is ever built from user input.** Artist /
  album / year / genre reject `|`, newlines/control characters and a
  leading `#`; batch numbers and job IDs are server-generated; review
  keep/delete resolves paths and checks they stay inside the review/music
  folders before touching anything.
- **`/api/*` is never cached** by the service worker, so "home PC
  unreachable" can never be confused with "signed out": a timeout opens
  your saved music, and only an actual answer from the server saying the
  session is invalid sends you to the login screen.

## 📴 Offline behaviour

- **Download to device** copies audio + cover into IndexedDB, atomically:
  every missing track is fetched first, then written in one transaction, so
  a failure — including a full device — never leaves half an album.
- **Server off or hanging:** the app opens from the service-worker cache
  with no login, lands on Offline, and saved tracks play and seek. It
  rechecks in the background and comes back online by itself.
- **Session expired but server reachable:** you get the login screen for
  server data, and *Listen to saved music* still opens the saved library.
- **Honest limits:** saved music lives in that browser's storage for this
  origin — per device/browser, and it can be evicted under storage pressure
  if the browser refuses persistent storage (the Offline screen shows
  which). Saving a large album needs roughly its size in free headroom.
  Offline covers saved tracks only; the rest of the library needs the PC.

<p align="center"><img src="docs/assets/divider.svg" alt="" width="100%"></p>

## 🗂 Project structure

```text
Gsongfetch/
├── tools/                  # original engine (Omar's songfetch)
│   ├── wishlist.py         #   album lookup + batch writing (lookup() reused by the API)
│   ├── get.py              #   download, tag, verify, add (records data/added.jsonl)
│   ├── names.py            #   shared paths and naming
│   └── album_map.py
├── run.sh                  # batch runner (data/run.lock, exit 75 = YouTube refusing)
├── setup.sh                # venv + yt-dlp + chromaprint check
├── server/                 # Flask backend (this fork)
│   ├── app.py              #   routes, auth, CSP, SPA serving
│   ├── library.py          #   library from files/tags, stream + cover by ID
│   ├── jobs.py             #   preview + FIFO job queue
│   ├── review.py           #   doubtful downloads, keep/delete
│   ├── set_password.py     #   password hash + session secret → ~/.config/songfetch/env
│   ├── songfetch-web.service
│   └── tests/              #   61 backend tests, no network
├── web/                    # React PWA (this fork)
│   ├── src/components/     #   Library, Album, Player, AddAlbum, Downloads, Review, Offline
│   ├── src/hooks/          #   library / jobs / review / player / offline state
│   ├── src/offline.ts      #   IndexedDB saved music
│   ├── src/timeout.ts      #   bounded requests everywhere
│   └── public/sw.js        #   hand-written service worker (API never cached)
├── docs/                   # README banner, dividers and screenshots
└── data/                   # runtime only, never committed (music, batches, logs, web state)
```

## 🧪 Tests

```bash
venv/bin/python -m unittest discover -s server/tests -v   # 61 backend tests
cd web && npm run typecheck && npm run build && npm test  # typecheck, build, 10 unit tests
```

Tests run on temporary folders with tagged files made by mutagen; the Deezer
lookup and the `run.sh` runner are faked. **They never contact YouTube or
Deezer and never download anything.** The offline flow is additionally
verified in a real browser against a server that accepts connections but
never answers: the shell and saved music render in ~0.1s, saved tracks play
and seek, and a slow-but-answering server still reaches the login screen.

## ⚠️ Known limits

- Single user by design; there are no accounts, sharing or multi-device sync
  beyond your own tailnet.
- Saved music is per browser/device and can be evicted if persistent
  storage is refused (see [Offline behaviour](#-offline-behaviour)).
- After an update, open the app once while the PC is reachable so the new
  service worker installs.
- The downloader depends on yt-dlp keeping up with YouTube; when YouTube
  refuses repeatedly, jobs pause (exit 75) instead of hammering it.

## 📄 Licence

There is **no licence file** in this repository or in the
[upstream songfetch](https://github.com/omarbounawarapy/songfetch), which
means default copyright applies: all rights reserved by the respective
authors, and no permission to copy, modify or redistribute is granted by
this README. If you are Omar — adding a licence (for example MIT) upstream
would make forks like this one clean for everyone. The self-hosted fonts
(DM Sans, Manrope) are under the SIL Open Font License 1.1, with licence
texts beside them in `web/public/fonts/`.

## 🙏 Acknowledgements

- [**Omar Bounawara**](https://github.com/omarbounawarapy) — author of the
  original [songfetch](https://github.com/omarbounawarapy/songfetch), the
  engine this whole app stands on.
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) for fetching,
  [Deezer](https://www.deezer.com) for track lists, covers and previews,
  [Chromaprint](https://acoustid.org/chromaprint) for the sound check, and
  [mutagen](https://mutagen.readthedocs.io) for tags.
- README style inspired by
  [SAPTARSHI-coder's profile README](https://github.com/SAPTARSHI-coder/SAPTARSHI-coder)
  — animated banner, badges and dividers — rebuilt here as self-hosted SVG
  assets in `docs/assets/` so nothing depends on a third-party image server
  (badges and tech icons are the only external images:
  [shields.io](https://shields.io) and [skillicons.dev](https://skillicons.dev)).

<p align="center"><img src="docs/assets/divider.svg" alt="" width="100%"></p>

<p align="center"><sub>Built for one listener, on one home PC, reachable from one tailnet. 🎧</sub></p>

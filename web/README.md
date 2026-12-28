# songfetch web app

Personal web front end for songfetch: login, library, album page and player
(Phase 1), add album, preview, job queue and Downloads (Phase 2), and
review of doubtful downloads with keep/delete (Phase 3). Flask serves the API and the built React frontend from one port,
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
cd web && npm run typecheck && npm run build
```

Tests use temp folders and tagged files made with mutagen; the Deezer
lookup and the `run.sh` runner are faked. They never contact YouTube or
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

## Phase 2: add album, preview, downloads

Endpoints (all need login; POSTs also need the CSRF token):

| Endpoint | Purpose |
|---|---|
| `POST /api/preview` | Deezer lookup for `{artist, album, year?, genre?}`; writes nothing. Returns cover, tracks, size estimate and warnings (different name found, already queued, already in library, tracks left out). Not found is `200` with `found: false`. |
| `POST /api/jobs` | Re-runs the lookup server-side, writes the next batch file(s) in `data/batches/` and queues a download job. `409` if every track is already queued or in the library, `422` if not found. |
| `GET /api/jobs` | Jobs newest-first with progress from the batch files, `data/get_log.jsonl` and `data/verify.jsonl`. |
| `POST /api/jobs/<id>/retry` | Rerun a paused or failed job's **same** batch. |

Artist/album/year/genre reject `|`, newlines/control characters and a
leading `#`; year must be four digits. Batch numbers and job IDs are
server-generated; no path or shell command is built from user input.

Queue state lives in `data/web/jobs.json` (written atomically, survives
restarts; a job left running/busy is requeued on startup because `get.py`
skips finished songs). Job logs are in `data/web/logs/<job-id>.log`.
One job runs at a time, FIFO, as `./run.sh NN` per batch.

States: `queued` waiting its turn; `running` downloading; `busy` a manual
`./run.sh` holds `data/run.lock`, so the job waits instead of failing;
`paused` `run.sh` exited 75 (YouTube kept refusing — it already retried
internally with 20-minute waits before giving up, and the Downloads screen
says so while it waits); `failed` another error; `done`. Retry reruns the
same batch: `wishlist.py` skips songs any batch already queued, so adding
the same album again is refused with `409` — retry is the way back.

To test Phase 2: open the site, **Add album**, enter an artist and album,
**Find album**, check the preview and warnings, **Confirm request**, then
watch **Downloads** (it polls while a job is active). When it finishes, the
album appears in the Library.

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

`tools/get.py add` now records the final path of every file it moves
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

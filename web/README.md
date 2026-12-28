# songfetch web app

Personal web front end for songfetch: login, library, album page and player
(Phase 1). Flask serves the API and the built React frontend from one port,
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

Tests use temp folders and tagged files made with mutagen; they never
contact YouTube or Deezer.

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

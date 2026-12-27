#!/bin/bash
# Download every batch (or the ones you name: ./run.sh 01 02). Rerun to resume.
# Pass 1: songs found in YouTube Music albums. Pass 2: the rest, searched one by one.
# When YouTube refuses 5 songs in a row it waits 20 minutes, up to 5 times.
cd "$(dirname "$0")" || exit 1
PY=venv/bin/python
[ -x $PY ] || { echo "run ./setup.sh first"; exit 1; }
D="${SONGFETCH_DATA:-data}"; mkdir -p "$D"
exec 9> "$D/run.lock"; flock -n 9 || { echo "already running"; exit 1; }
[ $# -gt 0 ] || set -- $(ls "$D/batches" 2>/dev/null | sed -n 's/\.jsonl$//p')
[ $# -gt 0 ] || { echo "no batches yet: see README.md, step 2"; exit 1; }

get() {
  for try in 1 2 3 4 5 6; do
    $PY tools/get.py get "$1"; r=$?
    [ $r = 0 ] && return
    [ $r = 75 ] && [ $try -lt 6 ] || exit $r
    echo "waiting 20 minutes, $(date +%T)"; sleep 1200
  done
}
finish() { $PY tools/get.py verify "$1"; $PY tools/get.py add "$1"; }

for n; do $PY tools/album_map.py "$n"; KNOWN_ONLY=1 get "$n"; finish "$n"; done
for n; do get "$n"; finish "$n"; done
$PY tools/get.py status

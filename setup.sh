#!/bin/bash
# Makes a Python environment in venv/ with the newest yt-dlp. Rerun to update it: old versions stop working with YouTube.
cd "$(dirname "$0")" || exit 1
for t in python3 ffmpeg node flock; do command -v $t >/dev/null || { echo "missing: $t (install it first)"; exit 1; }; done
ffmpeg -v quiet -muxers | grep chromaprint >/dev/null || echo "note: this ffmpeg has no chromaprint, so the sound check cannot run"
[ -d venv ] || python3 -m venv venv || exit 1
venv/bin/pip install -q -U 'yt-dlp[default]' mutagen numpy || exit 1
echo "ready, yt-dlp $(venv/bin/yt-dlp --version)"

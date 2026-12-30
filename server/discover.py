"""Discover suggestions from YouTube (PLAN-V2 Phase 6).

What can be read without an account (checked live, no cookies):
yt-dlp flat extraction of the public YouTube playlist search
(``results?search_query=<artist>&sp=EgIQAw%3D%3D``, the "Playlist"
filter) returns titled public playlists, including YouTube Music
auto playlists (OLAK5uy_ albums, RDCLAK5uy_ curated lists). That is
what Discover is built on: no new dependency, no login, no cookies.
It is NOT a personalised YouTube Music home feed, and the UI says so.

Flow: top artists from the library (read-only scan, most songs
first, capped) -> one bounded yt-dlp playlist search per artist ->
strictly validated playlist IDs (the Phase 4 import validator is the
final gate, so every suggestion can open the Phase 4 preview) ->
cached in ``data/web/discover.json`` (atomic write, 24h TTL).
Nothing downloads by itself: a suggestion only opens the existing
import preview. If YouTube fails, a stale cache is served labelled
as stale; with no cache the section is simply empty/unavailable and
the rest of the app keeps working.

Security: artist names come from file tags and titles/IDs from
YouTube; both are untrusted text. The search URL is built here from
the sanitised, bounded artist name (never pasted text), yt-dlp gets
an argv list (no shell, no cookies), a timeout, a capped entry
count and capped output. Titles with control characters or overlong
titles are dropped; IDs must match a strict prefix pattern AND pass
the Phase 4 validator; the canonical playlist URL is rebuilt from
the validated ID. The cache file is re-validated on every read.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from .library import scan_songs
from .ytimport import ImportError_, canonical_url, clean_text
from .ytimport import parse_playlist_url

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAX_ARTISTS = 6            # library artists searched per refresh
PER_ARTIST = 6             # suggestions kept per artist
FETCH_ENTRIES = 12         # raw search entries read per artist
MAX_TOTAL = 24             # suggestions kept overall
CACHE_TTL = 24 * 3600.0    # seconds a cache stays fresh
YTDLP_TIMEOUT = 30.0       # per artist search
YTDLP_MAX_BYTES = 4 * 1024 * 1024
SEARCH_WORKERS = 3         # parallel artist searches
MAX_TITLE = 200            # longer raw titles are dropped, not cut
MAX_ARTIST = 80

# Strict prefixes: user/official playlists, YouTube Music album
# playlists and YouTube Music curated playlists. Radio/mix (RD...),
# Watch Later and Liked never match.
_ID_PREFIX_RE = re.compile(r"^(PL|OLAK5uy_|RDCLAK5uy_)[A-Za-z0-9_-]+$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_SKIP_ARTISTS = {"", "unknown artist", "various artists", "various"}


class DiscoverError(Exception):
    """One artist search failed (the caller degrades gracefully)."""


def valid_playlist_id(playlist_id):
    """Strict pattern + the Phase 4 import validator as final gate."""
    if not isinstance(playlist_id, str) \
            or not _ID_PREFIX_RE.match(playlist_id):
        return False
    try:
        return parse_playlist_url(
            {"url": canonical_url(playlist_id)}) == playlist_id
    except ImportError_:
        return False


def sanitize_artist(value):
    """Library artist -> bounded one-line search text ('' to skip)."""
    artist = clean_text(value, MAX_ARTIST)
    if artist.casefold() in _SKIP_ARTISTS:
        return ""
    return artist


def top_artists(songs, cap=MAX_ARTISTS):
    """Most-songs-first library artists, deduped case-insensitively."""
    counts = {}
    display = {}
    for song in songs or []:
        if not isinstance(song, dict):
            continue
        artist = sanitize_artist(song.get("artist"))
        if not artist:
            continue
        key = artist.casefold()
        counts[key] = counts.get(key, 0) + 1
        display.setdefault(key, artist)
    ranked = sorted(counts, key=lambda k: (-counts[k], k))
    return [display[key] for key in ranked[:cap]]


def search_url(artist):
    """Public YouTube playlist search for one sanitised artist."""
    query = urllib.parse.quote_plus(artist)
    # sp=EgIQAw%3D%3D is YouTube's "Playlist" search filter.
    return ("https://www.youtube.com/results?search_query=" + query
            + "&sp=EgIQAw%3D%3D")


def _ytdlp_argv(artist):
    binary = os.path.join(ROOT, "venv", "bin", "yt-dlp")
    if not os.path.isfile(binary):
        binary = shutil.which("yt-dlp") or binary
    return [binary,
            "--flat-playlist",
            "--dump-single-json",
            "--no-warnings",
            "--no-cache-dir",
            "--ignore-errors",
            "--socket-timeout", "15",
            "--playlist-end", str(FETCH_ENTRIES),
            search_url(artist)]


def run_search(artist):
    """One artist playlist search via yt-dlp: argv only, no shell, no
    cookies, bounded time/output. Returns the raw entry list."""
    try:
        proc = subprocess.run(
            _ytdlp_argv(artist),
            capture_output=True, timeout=YTDLP_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        raise DiscoverError("search could not run")
    if len(proc.stdout or b"") > YTDLP_MAX_BYTES:
        raise DiscoverError("search result too large")
    if proc.returncode != 0 or not proc.stdout:
        raise DiscoverError("search failed")
    try:
        data = json.loads(proc.stdout.decode("utf-8", "replace"))
    except ValueError:
        raise DiscoverError("search result unreadable")
    if not isinstance(data, dict) \
            or not isinstance(data.get("entries"), list):
        raise DiscoverError("search result unreadable")
    return data["entries"][:FETCH_ENTRIES]


def _entry_playlist_id(raw):
    for field in ("id", "playlist_id"):
        value = raw.get(field)
        if valid_playlist_id(value):
            return value
    url = raw.get("url")
    if isinstance(url, str) and len(url) <= 1000:
        try:
            playlist_id = parse_playlist_url({"url": url})
        except ImportError_:
            return None
        if valid_playlist_id(playlist_id):
            return playlist_id
    return None


def _entry_count(raw):
    for field in ("playlist_count", "n_entries", "video_count"):
        value = raw.get(field)
        if isinstance(value, int) and not isinstance(value, bool) \
                and 0 < value <= 100000:
            return value
    return None


def parse_entries(artist, raw_entries, seen=None, cap=PER_ARTIST):
    """Raw search entries -> validated suggestions for one artist.

    ``seen`` (playlist IDs already kept, across artists) is updated
    in place so a playlist is suggested once, under the first artist
    that surfaced it."""
    if seen is None:
        seen = set()
    suggestions = []
    for raw in raw_entries or []:
        if len(suggestions) >= cap:
            break
        if not isinstance(raw, dict):
            continue
        title = raw.get("title")
        if not isinstance(title, str) or len(title) > MAX_TITLE \
                or _CONTROL_RE.search(title):
            continue
        title = clean_text(title, 120)
        playlist_id = _entry_playlist_id(raw)
        if not title or not playlist_id or playlist_id in seen:
            continue
        seen.add(playlist_id)
        uploader = clean_text(
            raw.get("uploader") or raw.get("channel"), MAX_ARTIST)
        suggestions.append({
            "artist": artist,
            "title": title,
            "playlistId": playlist_id,
            "url": canonical_url(playlist_id),
            "count": _entry_count(raw),
            "uploader": uploader or None,
        })
    return suggestions


def _validate_suggestion(raw, artist):
    """One cached suggestion, re-validated; None when unusable."""
    if not isinstance(raw, dict):
        return None
    playlist_id = raw.get("playlistId")
    title = raw.get("title")
    if not valid_playlist_id(playlist_id) \
            or not isinstance(title, str) or len(title) > MAX_TITLE \
            or _CONTROL_RE.search(title):
        return None
    title = clean_text(title, 120)
    if not title:
        return None
    count = raw.get("count")
    if not isinstance(count, int) or isinstance(count, bool) \
            or not 0 < count <= 100000:
        count = None
    uploader = clean_text(raw.get("uploader"), MAX_ARTIST)
    return {
        "artist": artist,
        "title": title,
        "playlistId": playlist_id,
        # Rebuilt from the validated ID, never trusted from disk.
        "url": canonical_url(playlist_id),
        "count": count,
        "uploader": uploader or None,
    }


class DiscoverManager:
    def __init__(self, data_dir, music_dir, search_fn=None,
                 songs_fn=None, ttl=CACHE_TTL, now_fn=None):
        self.data_dir = data_dir
        self.music_dir = music_dir
        self.path = os.path.join(data_dir, "web", "discover.json")
        self._search_fn = search_fn or run_search
        self._songs_fn = songs_fn
        self.ttl = ttl
        self._now = now_fn or time.time
        self._lock = threading.Lock()

    # -- cache ---------------------------------------------------------
    def _load_cache(self):
        """Validated cache dict, or None (missing/corrupt = no cache;
        a bad cache must never break the app or be served as-is)."""
        try:
            with open(self.path, encoding="utf8") as handle:
                raw = json.load(handle)
        except (OSError, ValueError):
            return None
        if not isinstance(raw, dict) \
                or not isinstance(raw.get("fetchedAt"), (int, float)) \
                or isinstance(raw.get("fetchedAt"), bool) \
                or not isinstance(raw.get("groups"), list):
            return None
        groups = []
        seen = set()
        total = 0
        for group in raw["groups"][:MAX_ARTISTS]:
            if not isinstance(group, dict):
                continue
            artist = sanitize_artist(group.get("artist"))
            if not artist or not isinstance(
                    group.get("suggestions"), list):
                continue
            suggestions = []
            for item in group["suggestions"][:PER_ARTIST]:
                if total >= MAX_TOTAL:
                    break
                valid = _validate_suggestion(item, artist)
                if valid is None \
                        or valid["playlistId"] in seen:
                    continue
                seen.add(valid["playlistId"])
                suggestions.append(valid)
                total += 1
            if suggestions:
                groups.append({"artist": artist,
                               "suggestions": suggestions})
        return {"fetchedAt": float(raw["fetchedAt"]),
                "groups": groups}

    def _save_cache(self, fetched_at, groups):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        payload = {"version": 1, "fetchedAt": fetched_at,
                   "groups": groups}
        with open(tmp, "w", encoding="utf8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=1)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.path)

    # -- fetch ---------------------------------------------------------
    def _library_artists(self):
        if self._songs_fn is not None:
            songs = self._songs_fn()
        else:
            # No data_dir: a read-only scan (no index rewrite).
            songs = scan_songs(self.music_dir)
        return top_artists(songs)

    def _fetch(self, artists):
        """(groups, any_success). One artist failing never sinks the
        others; all failing is reported so the caller can go stale."""
        results = {}

        def search(artist):
            try:
                return artist, self._search_fn(artist), True
            except Exception:
                return artist, [], False

        if len(artists) > 1:
            with ThreadPoolExecutor(
                    max_workers=SEARCH_WORKERS) as pool:
                for artist, entries, ok in pool.map(search, artists):
                    results[artist] = (entries, ok)
        elif artists:
            artist, entries, ok = search(artists[0])
            results[artist] = (entries, ok)
        groups = []
        seen = set()
        total = 0
        any_success = False
        # Fair share of the total cap, so later artists are not
        # starved by the first ones (6 artists -> 4 each, 4 -> 6).
        per_artist = min(PER_ARTIST,
                         max(1, MAX_TOTAL // max(1, len(artists))))
        for artist in artists:      # library order, not finish order
            entries, ok = results.get(artist, ([], False))
            any_success = any_success or ok
            if not ok or total >= MAX_TOTAL:
                continue
            suggestions = parse_entries(artist, entries, seen,
                                        cap=per_artist)
            suggestions = suggestions[:MAX_TOTAL - total]
            total += len(suggestions)
            if suggestions:
                groups.append({"artist": artist,
                               "suggestions": suggestions})
        return groups, any_success

    # -- view ----------------------------------------------------------
    def _view(self, groups, fetched_at, stale, available=True,
              reason=None):
        total = sum(len(g["suggestions"]) for g in groups)
        return {
            "available": available,
            "stale": stale,
            "reason": reason,
            "fetchedAt": (
                datetime.fromtimestamp(fetched_at, timezone.utc)
                .isoformat(timespec="seconds")
                if fetched_at else None),
            "artists": [g["artist"] for g in groups],
            "groups": groups,
            "total": total,
        }

    def discover(self, refresh=False):
        """Suggestions view; never raises for YouTube/cache trouble."""
        with self._lock:
            cache = self._load_cache()
            now = self._now()
            if cache and not refresh \
                    and now - cache["fetchedAt"] < self.ttl:
                return self._view(cache["groups"],
                                  cache["fetchedAt"], stale=False)
            try:
                artists = self._library_artists()
            except Exception:
                artists = []
            if not artists:
                # Empty library: nothing to base suggestions on. A
                # previous cache is not served for artists that are
                # no longer there.
                return self._view([], None, stale=False,
                                  available=False,
                                  reason="no_artists")
            groups, any_success = self._fetch(artists)
            if any_success:
                try:
                    self._save_cache(now, groups)
                except OSError:
                    pass        # suggestions still served uncached
                return self._view(groups, now, stale=False)
            if cache:
                return self._view(cache["groups"],
                                  cache["fetchedAt"], stale=True)
            return self._view([], None, stale=False, available=False,
                              reason="unavailable")

"""Phase 2: album preview, download job queue and progress.

PLAN-V2 Phase 4 adds a grouped import job: the missing songs of a
YouTube playlist become batch rows in exactly the album row format
(chunked at the usual batch size) under one job, so the same queue,
pacing, sound check and Review apply. See server/ytimport.py.

PLAN-V2 Phase 5 adds an artist job: the missing songs of a whole
discography (server/artist.py) become batch rows in exactly the album
row format, chunked small (25 songs) under one job so it can be paused
or cancelled between batches. Pause holds the job ("held") before the
next batch; cancel stops the remaining batches ("cancelled") and keeps
what already downloaded. Both states and the next-batch position are
persisted in jobs.json, so they survive a restart.

PLAN-V2 Phase 2 adds single-song search/preview/jobs on the same queue:
a picked Deezer track becomes a one-row batch in exactly the album row
format, so run.sh/get.py (matching, sound check, Review, added.jsonl)
and the Phase 1 song-key owned check work unchanged. The client only
ever sends a Deezer track ID; title/artist/album/cover are re-fetched
server-side and treated as untrusted text.

One job at a time, FIFO. Jobs live in $SONGFETCH_DATA/web/jobs.json
(written atomically) and survive restarts: a job left running/busy is
requeued on startup because get.py skips songs already downloaded.
The worker runs ./run.sh NN per batch (never a shell, never user input
in a path or command). If a manual run holds data/run.lock the job
waits in state "busy". Exit code 75 (YouTube kept refusing; run.sh
already retried internally with 20-minute waits) -> "paused", retry
reruns the same batch. Exit code 76 (YouTube asks to sign in, waiting
will not help) pauses the same way. data/block.json says what was
refused; it is kept on the job as "block". wishlist.py skips songs any batch already
queued, so a duplicate request is refused instead of re-batched.
"""
import fcntl
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from . import songkeys
from .library import scan_songs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACTIVE_STATES = ("queued", "running", "busy")
BLOCK_KINDS = ("bot", "rate", "forbidden", "unknown")
RATE_LIMIT_MINUTES = 60   # yt-dlp: YouTube's rate limit lasts up to an hour
BLOCK_NOTES = {
    "bot": "YouTube asks to confirm you are not a bot. Add your cookies, "
           "then press Retry.",
    "rate": "YouTube's hourly limit was reached. Wait about an hour, then "
            "press Retry.",
    "forbidden": "YouTube refused the downloads (403). Update yt-dlp with "
                 "./setup.sh, then press Retry.",
    "unknown": "Several downloads failed in a row. Check your connection, "
               "then press Retry.",
}
BATCH_RE = re.compile(r"^\d{2,}$")
# Single-song Deezer calls are bounded: one attempt, short timeout,
# capped body, fixed host. (The album lookup keeps wishlist's own
# deezer() pacing/retries untouched.)
DEEZER_TIMEOUT = 8.0
DEEZER_MAX_BYTES = 1024 * 1024
SONG_SEARCH_FETCH = 15     # candidates fetched; at most 5 are shown
SONG_SEARCH_SHOW = 5
ARTIST_CHUNK = 25        # songs per batch in an artist request


class JobError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _clean_input_field(body, field, cap):
    value = body.get(field, "")
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise JobError(400, "%s must be text" % field)
    value = value.strip()
    if len(value) > cap:
        raise JobError(400, "%s is too long" % field)
    if "|" in value or value.startswith("#") or any(
            ord(c) < 32 or ord(c) == 127 for c in value):
        raise JobError(400, "%s contains characters that are not allowed"
                       % field)
    return value


def validate_album_input(body):
    """Return {artist, album, year, genre} or raise JobError(400)."""
    if not isinstance(body, dict):
        raise JobError(400, "artist and album are required")
    out = {field: _clean_input_field(body, field, cap)
           for field, cap in (("artist", 200), ("album", 200),
                              ("year", 4), ("genre", 100))}
    if not out["artist"] or not out["album"]:
        raise JobError(400, "artist and album are required")
    if out["year"] and not re.fullmatch(r"\d{4}", out["year"]):
        raise JobError(400, "year must be four digits")
    return out


def validate_song_search_input(body):
    """Return {artist, title} (artist optional) or raise JobError(400).

    Same character rules as the album form: no "|", no newline/control
    characters, no leading "#"."""
    if not isinstance(body, dict):
        raise JobError(400, "song title is required")
    out = {"artist": _clean_input_field(body, "artist", 200),
           "title": _clean_input_field(body, "title", 200)}
    if not out["title"]:
        raise JobError(400, "song title is required")
    return out


def validate_song_id_input(body):
    """Return the picked Deezer track ID or raise JobError(400).

    Only the ID comes from the client; everything else about the song
    is re-fetched from Deezer server-side."""
    dz_id = body.get("dzId") if isinstance(body, dict) else None
    if isinstance(dz_id, bool) or not isinstance(dz_id, int) \
            or not 1 <= dz_id <= 999999999999:
        raise JobError(400, "a valid song id is required")
    return dz_id


def _deezer_get(path):
    """One bounded Deezer API call. {} = not found; JobError(502) when
    Deezer cannot be reached or answers nonsense. The host is fixed;
    `path` is built server-side from validated input only."""
    request = urllib.request.Request(
        "https://api.deezer.com/" + path,
        headers={"User-Agent": "songfetch/0.1"})
    try:
        with urllib.request.urlopen(request,
                                    timeout=DEEZER_TIMEOUT) as response:
            raw = response.read(DEEZER_MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {}
        raise JobError(502, "Deezer lookup failed, try again")
    except (urllib.error.URLError, TimeoutError, OSError):
        raise JobError(502, "Deezer lookup failed, try again")
    if len(raw) > DEEZER_MAX_BYTES:
        raise JobError(502, "Deezer lookup failed, try again")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise JobError(502, "Deezer lookup failed, try again")
    if not isinstance(data, dict):
        raise JobError(502, "Deezer lookup failed, try again")
    error = data.get("error")
    if isinstance(error, dict):
        if error.get("code") == 800:      # Deezer: no data
            return {}
        raise JobError(502, "Deezer lookup failed, try again")
    return data


def _deezer_text(value, cap=300):
    """Untrusted Deezer text -> clean string, or "" when unusable.
    Control characters become spaces; over-long values are refused
    (never truncated into a different song identity)."""
    if not isinstance(value, str):
        return ""
    text = "".join(c if ord(c) >= 32 and ord(c) != 127 else " "
                   for c in value).strip()
    return text if len(text) <= cap else ""


def _deezer_cover_url(value):
    """Only https covers on Deezer's image hosts are kept (the CSP
    allows exactly those); anything else becomes "" (no cover)."""
    if not isinstance(value, str) or len(value) > 500:
        return ""
    try:
        parsed = urllib.parse.urlsplit(value)
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host.endswith(".dzcdn.net") \
            or parsed.username or parsed.password:
        return ""
    return value


def _deezer_int(value, default=0, cap=10 ** 12):
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value if 0 <= value <= cap else default


def _song_candidate(raw):
    """Validate one Deezer track dict (search result or track fetch).

    Returns {dz, title, artist, album, album_id, duration, cover_url,
    tn, disc} or None. The Deezer title is kept as-is: a picked live /
    remix / remaster version stays that version (Phase 1 identity)."""
    if not isinstance(raw, dict):
        return None
    dz = _deezer_int(raw.get("id"))
    title = _deezer_text(raw.get("title"))
    artist = _deezer_text((raw.get("artist") or {}).get("name")
                          if isinstance(raw.get("artist"), dict) else "")
    album = raw.get("album") if isinstance(raw.get("album"), dict) else {}
    album_title = _deezer_text(album.get("title"))
    duration = _deezer_int(raw.get("duration"), cap=4 * 3600)
    if not dz or not title or not artist or not album_title \
            or not duration:
        return None
    cover = ""
    for key in ("cover_xl", "cover_big", "cover_medium", "cover"):
        cover = _deezer_cover_url(album.get(key))
        if cover:
            break
    return {"dz": dz, "title": title, "artist": artist,
            "album": album_title,
            "album_id": _deezer_int(album.get("id")),
            "duration": duration, "cover_url": cover,
            "tn": _deezer_int(raw.get("track_position"), 1, 999) or 1,
            "disc": _deezer_int(raw.get("disk_number"), 1, 99) or 1}


def _wishlist():
    tools = os.path.join(ROOT, "tools")
    if tools not in sys.path:
        sys.path.insert(0, tools)
    import wishlist
    return wishlist


def _load_jsonl(path):
    rows = []
    if os.path.exists(path):
        with open(path, encoding="utf8") as handle:
            for line in handle:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass
    return rows


def preview_payload(entry, request):
    """Shape one wishlist.lookup() album entry for the API."""
    dropped = entry["dropped"]
    by_reason = {}
    for row in dropped:
        by_reason[row["reason"]] = by_reason.get(row["reason"], 0) + 1
    warnings = []
    if not entry["found"]:
        warnings.append("Album not found on Deezer. Check the spelling.")
    if entry["check"] and entry["matched"]:
        warnings.append("Different name found: %s - %s. Check this match "
                        "before you confirm."
                        % (entry["matched"]["artist"],
                           entry["matched"]["title"]))
    if by_reason.get("already queued"):
        warnings.append("%d track(s) already queued in an earlier batch "
                        "and will be skipped." % by_reason["already queued"])
    if by_reason.get("already owned"):
        if not entry["tracks"]:
            warnings.append("Every track is already in your library — "
                            "nothing to download.")
        else:
            warnings.append("%d track(s) already in your library and "
                            "will be skipped."
                            % by_reason["already owned"])
    for reason in ("bonus disc", "live / demo / remix", "odd length"):
        if by_reason.get(reason):
            warnings.append("%d track(s) left out (%s)."
                            % (by_reason[reason], reason))
    matched = entry["matched"] or {}
    return {
        "found": entry["found"],
        "check": entry["check"],
        "artist": matched.get("artist") or request["artist"],
        "album": matched.get("title") or request["album"],
        "requestedArtist": request["artist"],
        "requestedAlbum": request["album"],
        "year": request["year"] or matched.get("year") or "",
        "genre": request["genre"],
        "coverUrl": matched.get("cover_url") or None,
        "tracks": [{"title": t["title"], "artist": t["artist"],
                    "disc": t["disc"], "track": t["tn"],
                    "duration": t["dur"]} for t in entry["tracks"]],
        "trackCount": len(entry["tracks"]),
        "droppedCount": len(dropped),
        "alreadyQueued": by_reason.get("already queued", 0),
        "alreadyOwned": by_reason.get("already owned", 0),
        "estimatedSizeMb": round(entry["size_mb"], 1),
        "warnings": warnings,
    }


class JobManager:
    def __init__(self, data_dir, music_dir, lookup_fn=None, runner=None,
                 poll_interval=2.0, deezer_fn=None, free_bytes_fn=None):
        self.data_dir = data_dir
        self.music_dir = music_dir
        self.batches_dir = os.path.join(data_dir, "batches")
        self.web_dir = os.path.join(data_dir, "web")
        self.jobs_path = os.path.join(self.web_dir, "jobs.json")
        self.logs_dir = os.path.join(self.web_dir, "logs")
        self._lookup_fn = lookup_fn
        self._deezer_fn = deezer_fn
        self._free_bytes_fn = free_bytes_fn
        self._runner = runner or self._default_runner
        self.poll_interval = poll_interval
        self._lock = threading.RLock()
        self._wake = threading.Event()
        self._worker = None
        self._jobs = self._load()
        recovered = False
        for job in self._jobs:
            if job["state"] in ("running", "busy"):
                job["state"] = "queued"
                recovered = True
        if recovered:
            self._save()

    # -- persistence ---------------------------------------------------
    def _load(self):
        try:
            with open(self.jobs_path, encoding="utf8") as handle:
                jobs = json.load(handle).get("jobs", [])
            return [j for j in jobs if isinstance(j, dict) and j.get("id")]
        except (OSError, ValueError, AttributeError):
            return []

    def _save(self):
        os.makedirs(self.web_dir, exist_ok=True)
        tmp = self.jobs_path + ".tmp"
        with open(tmp, "w", encoding="utf8") as handle:
            json.dump({"jobs": self._jobs}, handle, ensure_ascii=False,
                      indent=1)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.jobs_path)

    def _update(self, job, **fields):
        with self._lock:
            job.update(fields)
            self._save()

    # -- lookup ----------------------------------------------------------
    def lookup(self, request):
        if self._lookup_fn is not None:
            entry = self._lookup_fn(request)
        else:
            wishlist = _wishlist()
            have = wishlist.owned(self.music_dir) \
                if os.path.isdir(self.music_dir) else set()
            result = wishlist.lookup(
                [(request["artist"], request["album"],
                  request["year"], request["genre"])],
                have=have, batches_dir=self.batches_dir)
            entry = result["albums"][0]
        return self._filter_owned(entry)

    def _filter_owned(self, entry):
        """PLAN-V2 Phase 1: check every candidate's song key first.

        A track already in the library (same Deezer ID, or same main
        artist + title core + version tokens within +/-2s) is linked,
        never queued or stored again; it moves to dropped with reason
        "already owned". A duplicate inside the same request is dropped
        as "already queued". wishlist's own already-queued / already-
        owned drops are preserved untouched. Server layer only: the CLI
        (tools/) is unchanged."""
        if not entry.get("found") or not entry.get("tracks"):
            return entry
        try:
            songs = scan_songs(self.music_dir, self.data_dir)
        except Exception:
            songs = []
        kept, dropped, seen = [], list(entry["dropped"]), []
        changed = False
        for row in entry["tracks"]:
            dz = row.get("dz") or songkeys.dz_from_row_id(row.get("id"))
            owned = songkeys.find_owned(
                songs, dz=dz, artist=row.get("artist", ""),
                title=row.get("title", ""), duration=row.get("dur", 0))
            if owned is not None:
                dropped.append({"id": row.get("id"),
                                "title": row.get("title"),
                                "reason": "already owned"})
                changed = True
                continue
            identity = songkeys.title_identity(row.get("artist", ""),
                                               row.get("title", ""))
            duplicate = any(
                (dz and other_dz == dz)
                or (other_identity == identity
                    and songkeys._durations_match(other_dur,
                                                  row.get("dur", 0)))
                for other_dz, other_identity, other_dur in seen)
            if duplicate:
                dropped.append({"id": row.get("id"),
                                "title": row.get("title"),
                                "reason": "already queued"})
                changed = True
                continue
            seen.append((dz, identity, row.get("dur", 0)))
            kept.append(row)
        if not changed:
            return entry
        entry = dict(entry)
        entry["tracks"] = kept
        entry["dropped"] = dropped
        entry["size_mb"] = sum(float(r.get("dur") or 0)
                               for r in kept) * 0.0162
        return entry

    def preview(self, request):
        return preview_payload(self.lookup(request), request)

    # -- single song (PLAN-V2 Phase 2) --------------------------------
    def _deezer(self, path):
        if self._deezer_fn is not None:
            return self._deezer_fn(path)
        return _deezer_get(path)

    def _library_songs(self):
        try:
            return scan_songs(self.music_dir, self.data_dir)
        except Exception:
            return []

    def _queued_batches_for(self, dz, artist, title, duration):
        """Batch names already containing this song: same Deezer ID, or
        same Phase 1 identity (main artist + title core + version
        tokens) within +/-2s. Batches are never re-queued, exactly as
        wishlist.lookup treats album tracks."""
        if not os.path.isdir(self.batches_dir):
            return []
        identity = songkeys.title_identity(artist, title)
        found = []
        for name in sorted(os.listdir(self.batches_dir)):
            if not re.fullmatch(r"\d+\.jsonl", name):
                continue
            for row in _load_jsonl(os.path.join(self.batches_dir, name)):
                row_dz = row.get("dz") or songkeys.dz_from_row_id(
                    row.get("id"))
                if (dz and row_dz == dz) or (
                        songkeys.title_identity(row.get("artist", ""),
                                                row.get("title", ""))
                        == identity
                        and songkeys._durations_match(row.get("dur", 0),
                                                      duration)):
                    found.append(name[:-6])
                    break
        return found

    # -- PLAN-V2 Phase 4 helpers (server/ytimport.py) ----------------
    def library_songs(self):
        return self._library_songs()

    def queued_batches_for(self, dz, artist, title, duration):
        return self._queued_batches_for(dz, artist, title, duration)

    def deezer(self, path):
        """Bounded Deezer read for server/artist.py (same client as
        the single-song search)."""
        return self._deezer(path)

    def free_disk_bytes(self):
        """Free bytes on the music folder's filesystem."""
        if self._free_bytes_fn is not None:
            return int(self._free_bytes_fn())
        path = os.path.abspath(self.music_dir)
        while not os.path.isdir(path):
            parent = os.path.dirname(path)
            if parent == path:
                break
            path = parent
        return shutil.disk_usage(path).free

    def fetch_song_row(self, dz_id):
        return self._fetch_song_row(dz_id)

    def search_candidates(self, artist, title):
        """Raw validated Deezer candidates for one song (Phase 2
        search, unshaped): [{dz, title, artist, album, album_id,
        duration, cover_url, tn, disc}]. Writes nothing."""
        query = ((artist or "") + " " + (title or "")).strip()
        data = self._deezer("search?limit=%d&q=%s" % (
            SONG_SEARCH_FETCH, urllib.parse.quote(query)))
        rows = data.get("data") if isinstance(data, dict) else None
        if rows is None and data:
            raise JobError(502, "Deezer lookup failed, try again")
        results, seen = [], set()
        for raw in rows or []:
            candidate = _song_candidate(raw)
            if candidate is None or candidate["dz"] in seen:
                continue
            seen.add(candidate["dz"])
            results.append(candidate)
        return results

    def create_import_job(self, rows, playlist_name):
        """One grouped job for a YouTube playlist's missing songs.

        Rows are batch rows in the album format (from
        fetch_song_row), already deduped by the caller; owned/queued
        songs are re-checked under the lock and dropped, so a song is
        never downloaded or queued twice. Returns the job view, or
        None when nothing is left to download."""
        wishlist = _wishlist()
        with self._lock:
            songs = self._library_songs()
            kept = []
            for row in rows:
                if songkeys.find_owned(
                        songs, dz=row["dz"], artist=row["artist"],
                        title=row["title"], duration=row["dur"]) is not None:
                    continue
                if self._queued_batches_for(
                        row["dz"], row["artist"], row["title"],
                        row["dur"]):
                    continue
                kept.append(row)
            if not kept:
                return None
            batches = wishlist.write_batches(
                kept, batches_dir=self.batches_dir)
            job = {
                "id": "job_" + secrets.token_hex(6),
                "kind": "import",
                "title": playlist_name,
                "artist": "YouTube playlist",
                "album": playlist_name,
                "year": "",
                "genre": "",
                "coverUrl": next(
                    (r["cover_url"] for r in kept if r.get("cover_url")),
                    None),
                "matchedArtist": None,
                "matchedAlbum": playlist_name,
                "batches": batches,
                "state": "queued",
                "createdAt": _now(),
                "startedAt": None,
                "finishedAt": None,
                "error": None,
                "retryCount": 0,
            }
            self._jobs.append(job)
            self._save()
        self._wake.set()
        return self.job_view(job)

    def create_artist_job(self, rows, artist_name, artist_id, cover_url,
                          release_count, estimated_size_mb):
        """One grouped, chunked job for an artist's missing songs.

        Rows are batch rows in the album format (from
        server/artist.py), already deduped across editions; owned /
        queued songs are re-checked under the lock and dropped, so a
        song is never downloaded or queued twice. Batches hold
        ARTIST_CHUNK songs so pause/cancel land between batches.
        Raises JobError(409) when nothing is left to download."""
        wishlist = _wishlist()
        with self._lock:
            songs = self._library_songs()
            kept, seen = [], []
            for row in rows:
                if songkeys.find_owned(
                        songs, dz=row["dz"], artist=row["artist"],
                        title=row["title"], duration=row["dur"]) is not None:
                    continue
                if self._queued_batches_for(
                        row["dz"], row["artist"], row["title"],
                        row["dur"]):
                    continue
                identity = songkeys.title_identity(row["artist"],
                                                   row["title"])
                if any((row["dz"] and other_dz == row["dz"])
                       or (other_identity == identity
                           and songkeys._durations_match(other_dur,
                                                         row["dur"]))
                       for other_dz, other_identity, other_dur in seen):
                    continue
                seen.append((row["dz"], identity, row["dur"]))
                kept.append(row)
            if not kept:
                raise JobError(409, "Nothing new to download: every "
                                    "picked song is already in your "
                                    "library or already queued.")
            batches = wishlist.write_batches(
                kept, size=ARTIST_CHUNK, batches_dir=self.batches_dir)
            job = {
                "id": "job_" + secrets.token_hex(6),
                "kind": "artist",
                "title": artist_name,
                "artist": artist_name,
                "album": "%d release(s)" % release_count,
                "year": "",
                "genre": "",
                "coverUrl": cover_url,
                "matchedArtist": artist_name,
                "matchedAlbum": None,
                "artistId": artist_id,
                "releaseCount": release_count,
                "totalSongs": len(kept),
                "estimatedSizeMb": estimated_size_mb,
                "chunkSize": ARTIST_CHUNK,
                "nextBatch": 0,
                "pauseRequested": False,
                "cancelRequested": False,
                "batches": batches,
                "state": "queued",
                "createdAt": _now(),
                "startedAt": None,
                "finishedAt": None,
                "error": None,
                "retryCount": 0,
            }
            self._jobs.append(job)
            self._save()
        self._wake.set()
        return self.job_view(job)

    def search_songs(self, request):
        """Up to 5 Deezer matches for {artist, title}, each flagged
        alreadyOwned (by song key) / alreadyQueued. Writes nothing."""
        query = (request["artist"] + " " + request["title"]).strip()
        data = self._deezer("search?limit=%d&q=%s" % (
            SONG_SEARCH_FETCH, urllib.parse.quote(query)))
        rows = data.get("data") if isinstance(data, dict) else None
        if rows is None and data:
            raise JobError(502, "Deezer lookup failed, try again")
        songs = self._library_songs()
        results, seen = [], set()
        for raw in rows or []:
            candidate = _song_candidate(raw)
            if candidate is None or candidate["dz"] in seen:
                continue
            seen.add(candidate["dz"])
            owned = songkeys.find_owned(
                songs, dz=candidate["dz"], artist=candidate["artist"],
                title=candidate["title"], duration=candidate["duration"])
            queued = bool(self._queued_batches_for(
                candidate["dz"], candidate["artist"], candidate["title"],
                candidate["duration"]))
            results.append({
                "dzId": candidate["dz"],
                "title": candidate["title"],
                "artist": candidate["artist"],
                "album": candidate["album"],
                "albumId": candidate["album_id"] or None,
                "duration": candidate["duration"],
                "coverUrl": candidate["cover_url"] or None,
                "alreadyOwned": owned is not None,
                "ownedAlbum": owned.get("album") if owned else None,
                "alreadyQueued": queued,
            })
            if len(results) >= SONG_SEARCH_SHOW:
                break
        return {"results": results, "count": len(results)}

    def _fetch_song_row(self, dz_id):
        """Re-fetch the picked track (and its album for the real album
        artist / year / genre / cover) and build a batch row in exactly
        the album-row format. Returns (row, meta)."""
        track = self._deezer("track/%d" % dz_id)
        candidate = _song_candidate(track)
        if candidate is None or candidate["dz"] != dz_id:
            raise JobError(422, "Song not found on Deezer.")
        album_artist = candidate["artist"]
        year = ""
        release = track.get("release_date")
        if isinstance(release, str) and re.match(r"\d{4}", release):
            year = release[:4]
        genre = ""
        cover_url = candidate["cover_url"]
        if candidate["album_id"]:
            try:
                album = self._deezer("album/%d" % candidate["album_id"])
            except JobError:
                album = {}      # track data alone is enough to queue
            if isinstance(album, dict) \
                    and _deezer_int(album.get("id")) == candidate["album_id"]:
                artist = album.get("artist")
                name = _deezer_text(artist.get("name"), 200) \
                    if isinstance(artist, dict) else ""
                if name:
                    album_artist = name
                release = album.get("release_date")
                if isinstance(release, str) \
                        and re.match(r"\d{4}", release):
                    year = release[:4]
                genres = album.get("genres")
                genre_rows = genres.get("data") \
                    if isinstance(genres, dict) else None
                if isinstance(genre_rows, list) and genre_rows \
                        and isinstance(genre_rows[0], dict):
                    genre = _deezer_text(genre_rows[0].get("name"), 100)
                cover_url = _deezer_cover_url(album.get("cover_xl")) \
                    or cover_url
        row = dict(id="dz%d" % candidate["dz"], dz=candidate["dz"],
                   title=candidate["title"], artist=candidate["artist"],
                   aa=album_artist, album=candidate["album"],
                   tn=candidate["tn"], disc=candidate["disc"],
                   dur=candidate["duration"], genre=genre, year=year,
                   dz_album=candidate["album_id"], cover_url=cover_url)
        meta = {"title": candidate["title"], "artist": candidate["artist"],
                "albumArtist": album_artist, "album": candidate["album"],
                "year": year, "genre": genre, "coverUrl": cover_url or None,
                "duration": candidate["duration"]}
        return row, meta

    def _song_entry(self, dz_id):
        """One-track entry shaped like a wishlist.lookup album entry, run
        through the same already-owned filter as albums, plus the
        already-queued batch check. Returns (entry, meta, queued)."""
        row, meta = self._fetch_song_row(dz_id)
        entry = {"input": {"artist": meta["albumArtist"],
                           "album": meta["album"], "year": meta["year"],
                           "genre": meta["genre"]},
                 "found": True, "check": False,
                 "matched": {"artist": meta["albumArtist"],
                             "title": meta["album"],
                             "cover_url": row["cover_url"],
                             "year": meta["year"],
                             "dz_album": row["dz_album"]},
                 "tracks": [row], "dropped": [],
                 "size_mb": row["dur"] * 0.0162}
        entry = self._filter_owned(entry)
        queued = []
        if entry["tracks"]:
            queued = self._queued_batches_for(
                row["dz"], row["artist"], row["title"], row["dur"])
            if queued:
                entry = dict(entry)
                entry["tracks"] = []
                entry["dropped"] = list(entry["dropped"]) + [{
                    "id": row["id"], "title": row["title"],
                    "reason": "already queued"}]
                entry["size_mb"] = 0.0
        return entry, meta, queued

    def preview_song(self, dz_id):
        """Preview payload consistent with the album preview, plus the
        song fields. Writes nothing."""
        entry, meta, _queued = self._song_entry(dz_id)
        payload = preview_payload(entry, entry["input"])
        payload.update({
            "kind": "song",
            "dzId": dz_id,
            "title": meta["title"],
            "artist": meta["artist"],
            "albumArtist": meta["albumArtist"],
            "album": meta["album"],
            "duration": meta["duration"],
        })
        if payload["alreadyOwned"]:
            payload["warnings"] = [
                "Already in your library — nothing to download."]
        elif payload["alreadyQueued"]:
            payload["warnings"] = [
                "Already queued in an earlier batch. See Downloads; "
                "retry that download instead of adding it again."]
        else:
            payload["warnings"] = []
        return payload

    def create_song_job(self, dz_id):
        entry, meta, queued = self._song_entry(dz_id)
        if not entry["tracks"]:
            if any(d["reason"] == "already owned"
                   for d in entry["dropped"]):
                raise JobError(409, "Already in your library: %s - %s. "
                                    "Nothing to download."
                               % (meta["artist"], meta["title"]))
            if queued:
                raise JobError(
                    409, "Already queued in an earlier batch. Retry that "
                         "download instead of adding it again.",
                    batches=queued)
            raise JobError(409, "Nothing new to download.")
        row = entry["tracks"][0]
        wishlist = _wishlist()
        with self._lock:
            # Re-check under the lock so two quick confirms cannot
            # queue the same song twice.
            queued = self._queued_batches_for(
                row["dz"], row["artist"], row["title"], row["dur"])
            if queued:
                raise JobError(
                    409, "Already queued in an earlier batch. Retry that "
                         "download instead of adding it again.",
                    batches=queued)
            batches = wishlist.write_batches([row],
                                             batches_dir=self.batches_dir)
            job = {
                "id": "job_" + secrets.token_hex(6),
                "kind": "song",
                "title": meta["title"],
                "artist": meta["artist"],
                "album": meta["album"],
                "year": meta["year"],
                "genre": meta["genre"],
                "coverUrl": meta["coverUrl"],
                "matchedArtist": meta["albumArtist"],
                "matchedAlbum": meta["album"],
                "batches": batches,
                "state": "queued",
                "createdAt": _now(),
                "startedAt": None,
                "finishedAt": None,
                "error": None,
                "retryCount": 0,
            }
            self._jobs.append(job)
            self._save()
        self._wake.set()
        return self.job_view(job)

    # -- jobs ------------------------------------------------------------
    def create_job(self, request):
        entry = self.lookup(request)
        if not entry["found"]:
            raise JobError(422, "Album not found on Deezer. "
                                "Check the spelling.")
        if not entry["tracks"]:
            queued_ids = {d["id"] for d in entry["dropped"]
                          if d["reason"] == "already queued"}
            batches = self._batches_containing(queued_ids)
            if queued_ids:
                raise JobError(
                    409, "Every track is already queued in an earlier "
                         "batch. Retry that download instead of adding "
                         "it again.", batches=batches)
            if any(d["reason"] == "already owned"
                   for d in entry["dropped"]):
                raise JobError(409, "Nothing new to download: every "
                                    "track is already in your library "
                                    "or was left out.")
            raise JobError(409, "Nothing new to download: every track "
                                "was left out.")
        wishlist = _wishlist()
        with self._lock:
            batches = wishlist.write_batches(entry["tracks"],
                                             batches_dir=self.batches_dir)
            matched = entry["matched"] or {}
            job = {
                "id": "job_" + secrets.token_hex(6),
                "kind": "album",
                "artist": request["artist"],
                "album": request["album"],
                "year": request["year"] or matched.get("year") or "",
                "genre": request["genre"],
                "coverUrl": matched.get("cover_url") or None,
                "matchedArtist": matched.get("artist"),
                "matchedAlbum": matched.get("title"),
                "batches": batches,
                "state": "queued",
                "createdAt": _now(),
                "startedAt": None,
                "finishedAt": None,
                "error": None,
                "retryCount": 0,
            }
            self._jobs.append(job)
            self._save()
        self._wake.set()
        return self.job_view(job)

    def _batches_containing(self, track_ids):
        found = []
        if not track_ids or not os.path.isdir(self.batches_dir):
            return found
        for name in sorted(os.listdir(self.batches_dir)):
            if not re.fullmatch(r"\d+\.jsonl", name):
                continue
            rows = _load_jsonl(os.path.join(self.batches_dir, name))
            if any(row.get("id") in track_ids for row in rows):
                found.append(name[:-6])
        return found

    def retry(self, job_id):
        with self._lock:
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            if job is None:
                raise JobError(404, "job not found")
            done_with_errors = (
                job["state"] == "done"
                and self._progress(job)["error"] > 0)
            if job["state"] not in ("paused", "failed")                     and not done_with_errors:
                raise JobError(409, "only a paused, failed or "
                                    "done-with-errors download "
                                    "can be retried")
            job["state"] = "queued"
            job["error"] = None
            job["block"] = None
            job["finishedAt"] = None
            if job.get("kind") == "artist":
                job["pauseRequested"] = False
                job["cancelRequested"] = False
            if done_with_errors and job.get("kind") == "artist":
                # Every batch ran; rerun them all so only the missing
                # songs are fetched (get.py skips downloaded ones).
                job["nextBatch"] = 0
            job["retryCount"] = job.get("retryCount", 0) + 1
            self._save()
        self._wake.set()
        return self.job_view(job)

    # -- artist job control (PLAN-V2 Phase 5) --------------------------
    def _find_job(self, job_id):
        job = next((j for j in self._jobs if j["id"] == job_id), None)
        if job is None:
            raise JobError(404, "job not found")
        return job

    def _artist_job(self, job_id):
        job = self._find_job(job_id)
        if job.get("kind") != "artist":
            raise JobError(409, "only an artist download can be "
                                "paused, resumed or cancelled")
        return job

    def pause(self, job_id):
        """Hold an artist job before its next batch. A batch already
        running finishes first; nothing is interrupted mid-batch."""
        with self._lock:
            job = self._artist_job(job_id)
            if job["state"] in ("queued", "busy"):
                job["state"] = "held"
                job["pauseRequested"] = False
            elif job["state"] == "running":
                job["pauseRequested"] = True
            else:
                raise JobError(409, "only a waiting or downloading "
                                    "artist request can be paused")
            self._save()
        return self.job_view(job)

    def resume(self, job_id):
        with self._lock:
            job = self._artist_job(job_id)
            if job["state"] != "held":
                raise JobError(409, "only a held artist request "
                                    "can be resumed")
            job["state"] = "queued"
            job["pauseRequested"] = False
            job["cancelRequested"] = False
            job["finishedAt"] = None
            job["error"] = None
            self._save()
        self._wake.set()
        return self.job_view(job)

    def cancel(self, job_id):
        """Cancel the remaining batches of an artist job. Songs
        already downloaded stay; a batch already running finishes
        first, then the rest never starts."""
        with self._lock:
            job = self._artist_job(job_id)
            if job["state"] == "running":
                job["cancelRequested"] = True
                job["pauseRequested"] = False
            elif job["state"] in ("queued", "busy", "held",
                                  "paused", "failed"):
                job["state"] = "cancelled"
                job["pauseRequested"] = False
                job["cancelRequested"] = False
                job["finishedAt"] = _now()
            else:
                raise JobError(409, "this download can no longer "
                                    "be cancelled")
            self._save()
        return self.job_view(job)

    def list_jobs(self):
        with self._lock:
            jobs = list(self._jobs)
        return [self.job_view(job) for job in reversed(jobs)]

    def active_count(self):
        with self._lock:
            return sum(1 for j in self._jobs if j["state"] in ACTIVE_STATES)

    # -- progress --------------------------------------------------------
    def _progress(self, job):
        rows = []
        for batch in job["batches"]:
            if BATCH_RE.match(batch):
                rows.extend(_load_jsonl(os.path.join(
                    self.batches_dir, batch + ".jsonl")))
        log_rows = _load_jsonl(os.path.join(self.data_dir, "get_log.jsonl"))
        verify_rows = _load_jsonl(os.path.join(self.data_dir,
                                               "verify.jsonl"))
        states, last_song = {}, None
        for row in log_rows:
            if row.get("batch") in job["batches"]:
                last_song = row.get("song") or last_song
                previous = states.get(row.get("id"))
                if previous in ("ok", "nomatch") and row.get("st") == "error":
                    continue
                states[row.get("id")] = row.get("st")
        verified = {row.get("id"): row.get("st") for row in verify_rows}
        tracks, counts = [], {"ok": 0, "nomatch": 0, "error": 0, "todo": 0,
                              "verifiedOk": 0, "verifiedReview": 0,
                              "verifiedBad": 0}
        for row in rows:
            st = states.get(row["id"])
            vst = verified.get(row["id"])
            if vst:
                if vst.startswith("ok"):
                    counts["verifiedOk"] += 1
                    status = "done"
                elif vst == "bad":
                    counts["verifiedBad"] += 1
                    status = "review"
                else:
                    counts["verifiedReview"] += 1
                    status = "review"
            elif st == "ok":
                status = "downloaded"
            elif st == "nomatch":
                status = "nomatch"
            elif st == "error":
                status = "error"
            else:
                status = "waiting"
            if st in ("ok", "nomatch", "error"):
                counts[st] += 1
            else:
                counts["todo"] += 1
            tracks.append({"id": row["id"], "title": row["title"],
                           "artist": row["artist"], "disc": row["disc"],
                           "track": row["tn"], "duration": row["dur"],
                           "status": status})
        total = len(rows)
        finished = counts["ok"] + counts["nomatch"]
        # A track only counts as an error while its latest state is
        # error and no verify row superseded it (status "error").
        error_count = sum(1 for t in tracks if t["status"] == "error")
        return {
            "total": total,
            "ok": counts["ok"],
            "nomatch": counts["nomatch"],
            "error": error_count,
            "todo": counts["todo"],
            "verifiedOk": counts["verifiedOk"],
            "verifiedReview": counts["verifiedReview"],
            "verifiedBad": counts["verifiedBad"],
            "percent": round(100 * finished / total) if total else 0,
            "currentSong": last_song,
            "tracks": tracks,
        }

    def job_view(self, job):
        progress = self._progress(job)
        view = dict(job)
        view["progress"] = progress
        view["errorCount"] = progress["error"]
        view["hasErrors"] = progress["error"] > 0
        view["displayState"] = (
            "done_with_errors"
            if job["state"] == "done" and view["hasErrors"]
            else job["state"])
        block = None
        if job["state"] == "paused":
            block = job.get("block")
        elif job["state"] == "running" and self._waiting(job):
            block = self._read_block()
        view["block"] = self._block_view(block, job["state"])
        view["note"] = self._note(job, progress["error"])
        if job.get("kind") == "artist":
            view["batchCount"] = len(job["batches"])
            view["completedBatches"] = min(
                max(int(job.get("nextBatch") or 0), 0),
                len(job["batches"]))
        return view

    def _note(self, job, error_count=0):
        if job["state"] == "held":
            return ("Paused by you. Songs already downloaded are kept; "
                    "press Resume to continue with the next batch.")
        if job["state"] == "cancelled":
            return ("Cancelled. Songs already downloaded are kept; "
                    "the remaining batches were not downloaded.")
        if job["state"] == "running" and job.get("cancelRequested"):
            return ("Cancelling after the current batch finishes. "
                    "Songs already downloaded are kept.")
        if job["state"] == "running" and job.get("pauseRequested"):
            return "Pausing after the current batch finishes."
        if job["state"] == "busy":
            return ("Waiting: another download (started by hand) is "
                    "running on your home PC.")
        if job["state"] == "paused":
            kind = (job.get("block") or {}).get("kind", "unknown")
            return ("Paused: %s Songs already downloaded are kept."
                    % BLOCK_NOTES.get(kind, BLOCK_NOTES["unknown"]))
        if job["state"] == "done" and error_count:
            return ("%d song(s) could not be downloaded. Press Retry "
                    "to fetch only the missing songs." % error_count)
        if job["state"] == "running":
            if self._waiting(job):
                return ("YouTube is refusing requests; waiting before "
                        "trying again (this can take a while).")
        return None

    def _waiting(self, job):
        """run.sh is sitting out one of its 20-minute pauses."""
        return "waiting 20 minutes" in self._log_tail(job["id"], lines=5)

    def _read_block(self):
        """What get.py last saw YouTube refuse, or None."""
        try:
            with open(os.path.join(self.data_dir, "block.json"),
                      encoding="utf8") as handle:
                block = json.load(handle)
            kind, when = block["kind"], block["when"]
            datetime.strptime(when, "%Y-%m-%dT%H:%M:%SZ")
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return {"kind": kind if kind in BLOCK_KINDS else "unknown",
                "when": when}

    def _block_view(self, block, state):
        if not block:
            return None
        retry_at = None
        if block["kind"] == "rate":
            when = datetime.strptime(block["when"], "%Y-%m-%dT%H:%M:%SZ")
            retry_at = (when + timedelta(minutes=RATE_LIMIT_MINUTES)
                        ).strftime("%Y-%m-%dT%H:%M:%SZ")
        cookies = os.path.join(os.path.abspath(self.data_dir), "cookies.txt")
        return {"kind": block["kind"], "when": block["when"],
                "retryAt": retry_at, "waiting": state == "running",
                "cookiesPath": cookies,
                "hasCookies": os.path.exists(cookies)}

    def _log_tail(self, job_id, lines=20):
        path = os.path.join(self.logs_dir, job_id + ".log")
        try:
            with open(path, encoding="utf8", errors="replace") as handle:
                return "".join(handle.readlines()[-lines:]).strip()
        except OSError:
            return ""

    # -- worker ----------------------------------------------------------
    def lock_held(self):
        lock_path = os.path.join(self.data_dir, "run.lock")
        if not os.path.exists(lock_path):
            return False
        try:
            with open(lock_path, "r+") as handle:
                try:
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    return True
                fcntl.flock(handle, fcntl.LOCK_UN)
                return False
        except OSError:
            return False

    def queue_busy(self):
        return self.lock_held() or self.active_count() > 0

    def start(self):
        if self._worker is None:
            self._worker = threading.Thread(target=self._work, daemon=True,
                                            name="songfetch-jobs")
            self._worker.start()
        self._wake.set()

    def _next_queued(self):
        with self._lock:
            return next((j for j in self._jobs if j["state"] == "queued"),
                        None)

    def _work(self):
        while True:
            job = self._next_queued()
            if job is None:
                self._wake.wait(timeout=30)
                self._wake.clear()
                continue
            self.run_job(job)

    def _stop_requested(self, job):
        """Apply a pending pause/cancel between batches. Returns True
        when the worker must stop this job now. Persisted flags make
        a pause/cancel asked before a restart land before the next
        batch runs after it."""
        with self._lock:
            if job["state"] == "cancelled" or job.get("cancelRequested"):
                job["state"] = "cancelled"
                job["pauseRequested"] = False
                job["cancelRequested"] = False
                job["finishedAt"] = _now()
                self._save()
                return True
            if job["state"] == "held" or job.get("pauseRequested"):
                job["state"] = "held"
                job["pauseRequested"] = False
                self._save()
                return True
        return False

    def run_job(self, job):
        """Run one job to a terminal/paused state. Used by the worker
        thread; tests call it directly with a fake runner. Artist
        jobs resume at their persisted next batch and honour
        pause/cancel between batches; other jobs run every batch
        exactly as before."""
        self._update(job, startedAt=job.get("startedAt") or _now())
        start = 0
        if job.get("kind") == "artist":
            start = min(max(int(job.get("nextBatch") or 0), 0),
                        len(job["batches"]))
        for index in range(start, len(job["batches"])):
            batch = job["batches"][index]
            if not BATCH_RE.match(batch):
                self._update(job, state="failed",
                             error="invalid batch record",
                             finishedAt=_now())
                return
            if job.get("kind") == "artist" and self._stop_requested(job):
                return
            while self.lock_held():
                if job.get("kind") == "artist" \
                        and self._stop_requested(job):
                    return
                if job["state"] != "busy":
                    self._update(job, state="busy")
                time.sleep(self.poll_interval)
            if job.get("kind") == "artist" and self._stop_requested(job):
                return
            self._update(job, state="running")
            code = self._runner(job, batch)
            if code in (75, 76):
                self._update(job, state="paused", finishedAt=_now(),
                             block=self._read_block(),
                             error="YouTube kept refusing requests.")
                return
            if code != 0:
                tail = self._log_tail(job["id"], lines=3)
                self._update(job, state="failed", finishedAt=_now(),
                             error=tail[-300:] or
                             "download failed (exit %s)" % code)
                return
            if job.get("kind") == "artist":
                self._update(job, nextBatch=index + 1)
                if index + 1 < len(job["batches"]) \
                        and self._stop_requested(job):
                    return
        if job.get("kind") == "artist":
            self._update(job, state="done", finishedAt=_now(),
                         error=None, pauseRequested=False,
                         cancelRequested=False)
        else:
            self._update(job, state="done", finishedAt=_now(),
                         error=None)

    def _default_runner(self, job, batch):
        os.makedirs(self.logs_dir, exist_ok=True)
        env = dict(os.environ)
        env["SONGFETCH_DATA"] = self.data_dir
        env["SONGFETCH_MUSIC"] = self.music_dir
        log_path = os.path.join(self.logs_dir, job["id"] + ".log")
        with open(log_path, "a", encoding="utf8") as log:
            log.write("=== %s run.sh %s ===\n" % (_now(), batch))
            log.flush()
            proc = subprocess.run(["./run.sh", batch], cwd=ROOT, env=env,
                                  stdout=log, stderr=subprocess.STDOUT)
        return proc.returncode

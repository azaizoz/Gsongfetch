"""Import a YouTube / YouTube Music playlist (PLAN-V2 Phase 4).

Flow: paste a public or unlisted playlist link -> preview (already
have / matched / doubtful / not found, nothing written) -> confirm
creates the playlist immediately in the original order and queues
downloads only for the missing songs, through the same job queue,
batch format, sound check and Review as albums and single songs.
Unfinished entries store the predicted ``dz:<id>`` key plus a
title/artist snapshot, so they keep their place and appear when the
download lands (Phase 3 unresolved entries).

Security: the pasted link is untrusted. Only https links on
youtube.com / www / m / music.youtube.com / youtu.be with a bounded
``list`` playlist ID are accepted (no credentials, no odd ports, no
watch-later/liked/radio lists, which need an account or never end).
yt-dlp is only ever given the canonical playlist URL built here from
the validated ID -- never the pasted text -- as an argv list (no
shell), with no cookies, a timeout, a capped entry count and capped
output. Titles/artists from YouTube and Deezer are untrusted text:
control characters stripped, length bounded.

Matching (per entry, against Deezer, reusing the Phase 2 search):
- already have: the Phase 1 song-key identity (main artist + title
  core + version tokens, duration within +/-2s), or a Deezer
  candidate whose Deezer ID / identity is already in the library.
  Linked, never downloaded again.
- matched (confident): a candidate with the same main artist, same
  title core, same version tokens (live/remix/... must agree) and
  duration within 3s of the YouTube video. Several such candidates
  that are the same song on different albums (durations within 2s of
  each other) count as one match; the first is used and its album is
  shown in the preview.
- doubtful: plausible candidates exist but none is confident --
  duration off, version mismatch, artist mismatch, weak title, or
  several confident-looking versions of different lengths. Doubtful
  songs are NOT ticked by default; the user picks a candidate (or
  leaves them out).
- not found: no plausible Deezer candidate (or the video is
  deleted/private, or its lookup failed). Not selectable; it cannot
  keep a place in the playlist because there is no song key for it.

The preview itself is kept in memory only (bounded count, 15-minute
expiry, one-time use): preview writes no playlist, batch or job.
Confirm re-validates everything against the stored preview and
re-fetches each picked song from Deezer server-side; the client only
sends entry positions and, for doubtful songs, the picked Deezer ID
from the preview's own candidate list.
"""
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from . import songkeys
from .jobs import JobError
from .playlists import MAX_ENTRIES as PLAYLIST_MAX_ENTRIES
from .playlists import PlaylistError, validate_entry, validate_name

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAX_ENTRIES = 500            # import cap; longer playlists are cut here
PREVIEW_TTL = 15 * 60.0      # seconds a preview stays confirmable
MAX_PREVIEWS = 8             # in-memory previews kept at once
YTDLP_TIMEOUT = 60.0
YTDLP_MAX_BYTES = 16 * 1024 * 1024
MATCH_DURATION_TOLERANCE = 3.0
MAX_CANDIDATES = 5
MATCH_WORKERS = 3            # parallel Deezer searches during preview

_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com",
          "music.youtube.com", "youtu.be"}
_PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{10,64}$")
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
# Bracketed noise that is not part of the song: "(Official Video)" etc.
_NOISE_WORDS = {"official", "video", "audio", "lyrics", "lyric",
                "visualizer", "visualiser", "mv", "hd", "4k", "music"}


class ImportError_(Exception):
    """Friendly import failure (named to avoid shadowing ImportError)."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def clean_text(value, cap=200):
    """Untrusted text -> one clean bounded line ('' when unusable)."""
    if not isinstance(value, str):
        return ""
    text = _CONTROL_RE.sub(" ", value)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:cap].strip()


def parse_playlist_url(body):
    """Validated playlist ID from a pasted link, or ImportError_.

    Only the ID survives; the canonical URL is rebuilt from it, so
    redirect tricks, credentials and lookalike hosts never reach
    yt-dlp."""
    url = body.get("url") if isinstance(body, dict) else None
    if not isinstance(url, str) or not url.strip():
        raise ImportError_("Paste a YouTube playlist link first.")
    url = url.strip()
    if len(url) > 1000 or _CONTROL_RE.search(url) \
            or any(c.isspace() for c in url):
        raise ImportError_("That does not look like a playlist link.")
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError:
        raise ImportError_("That does not look like a playlist link.")
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in _HOSTS \
            or parsed.username or parsed.password \
            or port not in (None, 443):
        raise ImportError_(
            "Only https youtube.com / music.youtube.com / youtu.be "
            "playlist links are accepted.")
    playlist_id = None
    if host == "music.youtube.com" \
            and parsed.path.startswith("/browse/VL"):
        playlist_id = parsed.path[len("/browse/VL"):]
    else:
        if host == "youtu.be":
            if not _VIDEO_ID_RE.match(parsed.path.lstrip("/")):
                raise ImportError_("That link has no playlist in it.")
        elif parsed.path not in ("/playlist", "/watch", "/"):
            raise ImportError_("That link has no playlist in it.")
        values = urllib.parse.parse_qs(parsed.query).get("list") or []
        if len(values) != 1:
            raise ImportError_(
                "That link has no playlist in it. Open the playlist "
                "and copy its link (it contains list=...).")
        playlist_id = values[0]
    if not playlist_id or not _PLAYLIST_ID_RE.match(playlist_id):
        raise ImportError_("That playlist link is not valid.")
    if playlist_id in ("WL", "LL") or (
            playlist_id.startswith("RD")
            and not playlist_id.startswith("RDCLAK5uy_")):
        raise ImportError_(
            "Watch Later, Liked and radio/mix lists cannot be "
            "imported. Save the songs as a public or unlisted "
            "playlist first.")
    return playlist_id


def canonical_url(playlist_id):
    return "https://www.youtube.com/playlist?list=" + playlist_id


def _ytdlp_argv(playlist_id, max_entries=MAX_ENTRIES):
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
            "--playlist-end", str(max_entries + 1),
            canonical_url(playlist_id)]


def run_ytdlp(playlist_id, max_entries=MAX_ENTRIES):
    """Read a playlist with yt-dlp: argv only, no shell, no cookies,
    bounded time and output. Returns the parsed JSON dict."""
    try:
        proc = subprocess.run(
            _ytdlp_argv(playlist_id, max_entries),
            capture_output=True, timeout=YTDLP_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        raise ImportError_(
            "The playlist could not be read. Check the link and try "
            "again.", 502)
    if len(proc.stdout or b"") > YTDLP_MAX_BYTES:
        raise ImportError_("That playlist is too large to import.", 422)
    if proc.returncode != 0 or not proc.stdout:
        raise ImportError_(
            "The playlist could not be read. It must be public or "
            "unlisted (private playlists need an account, which is "
            "not used here).", 422)
    import json
    try:
        data = json.loads(proc.stdout.decode("utf-8", "replace"))
    except ValueError:
        raise ImportError_(
            "The playlist could not be read. Try again.", 502)
    if not isinstance(data, dict) \
            or not isinstance(data.get("entries"), list):
        raise ImportError_(
            "The playlist could not be read. It must be public or "
            "unlisted.", 422)
    return data


def _clean_match_title(title):
    """Title for matching: drop bracketed upload noise such as
    "(Official Video)" / "[Lyrics]"; version tokens stay."""
    def sub(match):
        words = songkeys.normalize_text(match.group(1)).split()
        if words and all(w in _NOISE_WORDS for w in words):
            return " "
        return match.group(0)
    text = re.sub(r"[\(\[]([^\)\]]*)[\)\]]", sub, title)
    return re.sub(r"\s+", " ", text).strip(" -|")


def _entry_artist_title(raw):
    """(artist, title) from one flat yt-dlp entry, sanitized."""
    title = clean_text(raw.get("title"))
    artist = ""
    for field in ("artist", "creator", "uploader", "channel"):
        artist = clean_text(raw.get(field))
        if artist:
            break
    if not artist and isinstance(raw.get("artists"), list) \
            and raw["artists"]:
        first = raw["artists"][0]
        artist = clean_text(first.get("name") if isinstance(first, dict)
                            else first)
    if artist.endswith(" - Topic"):
        artist = artist[:-len(" - Topic")].strip()
    if not artist and " - " in title:
        head, _, tail = title.partition(" - ")
        if head.strip() and tail.strip():
            artist, title = head.strip(), tail.strip()
    return artist, title


def _entry_duration(raw):
    value = raw.get("duration")
    if isinstance(value, bool) \
            or not isinstance(value, (int, float)):
        return 0
    return int(value) if 0 < value <= 4 * 3600 else 0


def sanitize_playlist_name(value):
    name = clean_text(value, 200)
    name = name[:80].strip()
    return name or "YouTube playlist"


def _candidate_view(candidate, queued=False):
    return {
        "dzId": candidate["dz"],
        "title": candidate["title"],
        "artist": candidate["artist"],
        "album": candidate["album"],
        "duration": candidate["duration"],
        "coverUrl": candidate["cover_url"] or None,
        "alreadyQueued": queued,
    }


class ImportManager:
    def __init__(self, jobs, playlists, ytdlp_fn=None,
                 max_entries=MAX_ENTRIES, preview_ttl=PREVIEW_TTL):
        self.jobs = jobs
        self.playlists = playlists
        self._ytdlp_fn = ytdlp_fn
        self.max_entries = max_entries
        self.preview_ttl = preview_ttl
        self._previews = {}      # id -> preview record (memory only)
        self._lock = threading.Lock()

    # -- preview -------------------------------------------------------
    def preview(self, body):
        playlist_id = parse_playlist_url(body)
        if self._ytdlp_fn is not None:
            data = self._ytdlp_fn(playlist_id)
        else:
            data = run_ytdlp(playlist_id, self.max_entries)
        if not isinstance(data, dict) \
                or not isinstance(data.get("entries"), list):
            raise ImportError_(
                "The playlist could not be read. It must be public "
                "or unlisted.", 422)
        raw_entries = data["entries"]
        truncated = len(raw_entries) > self.max_entries
        raw_entries = raw_entries[:self.max_entries]
        if not raw_entries:
            raise ImportError_("That playlist is empty.", 422)
        name = sanitize_playlist_name(data.get("title"))
        songs = self.jobs.library_songs()
        entries = [self._prepare_entry(raw) for raw in raw_entries]
        # Match in parallel (bounded); order is preserved. Identical
        # artist/title pairs share one Deezer search.
        cache = {}
        cache_lock = threading.Lock()

        def search(artist, title):
            key = (songkeys.main_artist(artist),
                   songkeys.normalize_text(title))
            with cache_lock:
                if key in cache:
                    return cache[key]
            try:
                found = self.jobs.search_candidates(artist, title)
            except JobError:
                found = None        # per-entry lookup failure
            with cache_lock:
                cache[key] = found
            return found

        def match(entry):
            if entry["status"] is not None:
                return entry
            return self._match(entry, songs, search)

        if len(entries) > 1:
            with ThreadPoolExecutor(max_workers=MATCH_WORKERS) as pool:
                entries = list(pool.map(match, entries))
        else:
            entries = [match(entries[0])]
        preview_id = "imp_" + secrets.token_hex(8)
        record = {
            "id": preview_id,
            "playlistId": playlist_id,
            "name": name,
            "truncated": truncated,
            "entries": entries,
            "expires": time.monotonic() + self.preview_ttl,
        }
        with self._lock:
            self._prune()
            while len(self._previews) >= MAX_PREVIEWS:
                oldest = min(self._previews.values(),
                             key=lambda r: r["expires"])
                del self._previews[oldest["id"]]
            self._previews[preview_id] = record
        return self._preview_view(record)

    def _prune(self):
        now = time.monotonic()
        for key in [k for k, r in self._previews.items()
                    if r["expires"] <= now]:
            del self._previews[key]

    def _prepare_entry(self, raw):
        if not isinstance(raw, dict):
            raw = {}
        artist, title = _entry_artist_title(raw)
        video_id = raw.get("id")
        entry = {
            "videoId": video_id if isinstance(video_id, str)
                       and _VIDEO_ID_RE.match(video_id) else None,
            "title": title or "Unknown song",
            "artist": artist,
            "duration": _entry_duration(raw),
            "status": None,
            "reason": None,
            "key": None,          # owned song key
            "ownedTitle": None,
            "ownedArtist": None,
            "ownedAlbum": None,
            "match": None,        # confident candidate dict
            "candidates": [],     # doubtful candidate dicts
        }
        if entry["videoId"] is None or not title \
                or title.lower() in ("[deleted video]",
                                     "[private video]"):
            entry["status"] = "notfound"
            entry["reason"] = "unavailable"
        return entry

    def _match(self, entry, songs, search):
        artist = entry["artist"]
        title = _clean_match_title(entry["title"])
        duration = entry["duration"]
        # Already have it, by Phase 1 identity, before any search.
        if artist and duration:
            owned = songkeys.find_owned(
                songs, artist=artist, title=title, duration=duration)
            if owned is not None:
                return self._mark_owned(entry, owned)
        candidates = search(artist, title)
        if candidates is None:
            entry["status"] = "notfound"
            entry["reason"] = "lookup_failed"
            return entry
        identity = songkeys.title_identity(artist, title)
        scored = []
        for candidate in candidates:
            cand_identity = songkeys.title_identity(
                candidate["artist"], candidate["title"])
            core_eq = bool(identity[1]) and cand_identity[1] == identity[1]
            artist_eq = bool(identity[0]) \
                and cand_identity[0] == identity[0]
            version_eq = cand_identity[2] == identity[2]
            diff = abs(candidate["duration"] - duration) \
                if duration else None
            scored.append({
                "candidate": candidate,
                "core_eq": core_eq,
                "artist_eq": artist_eq,
                "version_eq": version_eq,
                "diff": diff,
            })
        # A candidate already in the library (by Deezer ID or Phase 1
        # identity) with the same title core: already have it, even
        # when the YouTube duration is off.
        for item in scored:
            if not item["core_eq"]:
                continue
            candidate = item["candidate"]
            owned = songkeys.find_owned(
                songs, dz=candidate["dz"], artist=candidate["artist"],
                title=candidate["title"],
                duration=candidate["duration"])
            if owned is not None and item["artist_eq"]:
                return self._mark_owned(entry, owned)
        strong = [item for item in scored
                  if item["core_eq"] and item["artist_eq"]
                  and item["version_eq"] and item["diff"] is not None
                  and item["diff"] <= MATCH_DURATION_TOLERANCE]
        if strong:
            first = strong[0]["candidate"]
            same_song = all(
                abs(item["candidate"]["duration"] - first["duration"])
                <= songkeys.DURATION_TOLERANCE for item in strong)
            if same_song:
                entry["status"] = "matched"
                entry["match"] = first
                return entry
            # Same title/artist, different lengths: which version?
            entry["status"] = "doubtful"
            entry["reason"] = "multiple"
            entry["candidates"] = [item["candidate"]
                                   for item in strong[:MAX_CANDIDATES]]
            return entry
        plausible = []
        for item in scored:
            if item["core_eq"]:
                plausible.append(item)
            elif item["artist_eq"] and identity[1]:
                cand_core = songkeys.title_identity(
                    item["candidate"]["artist"],
                    item["candidate"]["title"])[1]
                mine = set(identity[1].split())
                theirs = set(cand_core.split())
                if mine and theirs and len(mine & theirs) \
                        / max(len(mine), len(theirs)) >= 0.5:
                    plausible.append(item)
        if not plausible:
            entry["status"] = "notfound"
            entry["reason"] = "no_match"
            return entry
        plausible.sort(key=lambda item: (
            not item["core_eq"], not item["artist_eq"],
            not item["version_eq"],
            item["diff"] if item["diff"] is not None else 10 ** 9))
        best = plausible[0]
        if not best["version_eq"]:
            reason = "version_mismatch"
        elif not best["artist_eq"]:
            reason = "artist_mismatch"
        elif best["diff"] is None or best["diff"] \
                > MATCH_DURATION_TOLERANCE:
            reason = "duration_off"
        else:
            reason = "weak_match"
        entry["status"] = "doubtful"
        entry["reason"] = reason
        entry["candidates"] = [item["candidate"]
                               for item in plausible[:MAX_CANDIDATES]]
        return entry

    def _mark_owned(self, entry, owned):
        entry["status"] = "owned"
        entry["key"] = owned["key"]
        entry["ownedTitle"] = owned.get("title")
        entry["ownedArtist"] = owned.get("artist")
        entry["ownedAlbum"] = owned.get("album")
        return entry

    def _preview_view(self, record):
        entries = []
        counts = {"owned": 0, "matched": 0, "doubtful": 0,
                  "notfound": 0}
        for index, entry in enumerate(record["entries"]):
            counts[entry["status"]] += 1
            view = {
                "index": index,
                "title": entry["title"],
                "artist": entry["artist"],
                "duration": entry["duration"],
                "status": entry["status"],
                "reason": entry["reason"],
                "match": None,
                "candidates": [],
                "ownedAlbum": entry["ownedAlbum"],
            }
            if entry["status"] == "matched":
                view["match"] = _candidate_view(
                    entry["match"],
                    queued=bool(self.jobs.queued_batches_for(
                        entry["match"]["dz"], entry["match"]["artist"],
                        entry["match"]["title"],
                        entry["match"]["duration"])))
            elif entry["status"] == "doubtful":
                view["candidates"] = [
                    _candidate_view(candidate, queued=bool(
                        self.jobs.queued_batches_for(
                            candidate["dz"], candidate["artist"],
                            candidate["title"], candidate["duration"])))
                    for candidate in entry["candidates"]]
            entries.append(view)
        return {
            "previewId": record["id"],
            "name": record["name"],
            "truncated": record["truncated"],
            "maxEntries": self.max_entries,
            "entries": entries,
            "counts": counts,
            "total": len(entries),
        }

    # -- confirm ---------------------------------------------------------
    def confirm(self, body):
        if not isinstance(body, dict):
            raise ImportError_("Nothing to import.")
        preview_id = body.get("previewId")
        with self._lock:
            self._prune()
            record = self._previews.get(preview_id) \
                if isinstance(preview_id, str) else None
        if record is None:
            raise ImportError_(
                "That preview has expired. Paste the link again.", 410)
        selections = self._validate_selections(body, record)
        if not selections:
            raise ImportError_("Tick at least one song to import.")
        if len(selections) > PLAYLIST_MAX_ENTRIES:
            raise ImportError_("Too many songs for one playlist.")
        name = record["name"]
        if body.get("name") is not None:
            try:
                name = validate_name(body.get("name"))
            except PlaylistError as exc:
                raise ImportError_(exc.message, exc.status)
        # Re-validate against the library as it is now, and re-fetch
        # every picked song from Deezer before creating anything, so
        # a failed lookup leaves no half-made playlist behind.
        songs = self.jobs.library_songs()
        song_keys = {song["key"] for song in songs}
        playlist_entries = []
        rows_by_dz = {}
        counts = {"selected": len(selections), "alreadyHave": 0,
                  "alreadyQueued": 0, "downloading": 0}
        for index, dz_id in selections:
            entry = record["entries"][index]
            if entry["status"] == "owned":
                # Still there? Link it. Gone meanwhile? Keep its
                # place as unavailable rather than dropping it.
                playlist_entries.append(validate_entry({
                    "key": entry["key"],
                    "title": entry["ownedTitle"] or entry["title"],
                    "artist": entry["ownedArtist"] or entry["artist"],
                }))
                if entry["key"] in song_keys:
                    counts["alreadyHave"] += 1
                continue
            if dz_id not in rows_by_dz:
                try:
                    row, _meta = self.jobs.fetch_song_row(dz_id)
                except JobError as exc:
                    raise ImportError_(exc.message, exc.status)
                rows_by_dz[dz_id] = row
            row = rows_by_dz[dz_id]
            owned = songkeys.find_owned(
                songs, dz=row["dz"], artist=row["artist"],
                title=row["title"], duration=row["dur"])
            if owned is not None:
                playlist_entries.append(validate_entry({
                    "key": owned["key"],
                    "title": owned.get("title") or row["title"],
                    "artist": owned.get("artist") or row["artist"],
                }))
                counts["alreadyHave"] += 1
                continue
            # Missing (or already queued): predicted dz key keeps the
            # place; duplicates share the one download row.
            playlist_entries.append(validate_entry({
                "key": "dz:%d" % row["dz"],
                "title": row["title"],
                "artist": row["artist"],
            }))
        # Which unique songs still need downloading?
        download_rows = []
        for dz_id, row in rows_by_dz.items():
            if songkeys.find_owned(
                    songs, dz=row["dz"], artist=row["artist"],
                    title=row["title"], duration=row["dur"]) is not None:
                continue
            if self.jobs.queued_batches_for(
                    row["dz"], row["artist"], row["title"], row["dur"]):
                counts["alreadyQueued"] += 1
                continue
            download_rows.append(row)
        counts["downloading"] = len(download_rows)
        # Playlist first (original order, unfinished songs keep their
        # place), then one grouped download job for the missing songs.
        try:
            created = self.playlists.create_with_entries(
                name, playlist_entries)
        except PlaylistError as exc:
            raise ImportError_(exc.message, exc.status)
        job = None
        if download_rows:
            job = self.jobs.create_import_job(
                download_rows, created["playlist"]["name"])
            if job is None:
                # Everything turned out queued/owned under the lock.
                counts["downloading"] = 0
        with self._lock:
            self._previews.pop(record["id"], None)
        return {
            "playlist": created["playlist"],
            "job": job,
            "counts": counts,
        }

    def _validate_selections(self, body, record):
        raw = body.get("selections")
        if not isinstance(raw, list) or len(raw) > self.max_entries:
            raise ImportError_("Choose which songs to import.")
        selections = []
        seen = set()
        for item in raw:
            if not isinstance(item, dict):
                raise ImportError_("Choose which songs to import.")
            index = item.get("index")
            if isinstance(index, bool) or not isinstance(index, int) \
                    or not 0 <= index < len(record["entries"]) \
                    or index in seen:
                raise ImportError_("That selection is not valid.")
            seen.add(index)
            entry = record["entries"][index]
            dz_id = item.get("dzId")
            if entry["status"] == "owned":
                selections.append((index, None))
            elif entry["status"] == "matched":
                if dz_id is not None and dz_id != entry["match"]["dz"]:
                    raise ImportError_("That selection is not valid.")
                selections.append((index, entry["match"]["dz"]))
            elif entry["status"] == "doubtful":
                allowed = {c["dz"] for c in entry["candidates"]}
                if dz_id not in allowed:
                    raise ImportError_(
                        "Pick which version to download for each "
                        "doubtful song you ticked.")
                selections.append((index, dz_id))
            else:
                raise ImportError_(
                    "Songs that were not found cannot be imported.")
        selections.sort(key=lambda pair: pair[0])
        return selections

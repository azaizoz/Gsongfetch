"""All songs of an artist (PLAN-V2 Phase 5).

Flow: search Deezer artists -> pick the right one -> preview the whole
discography (albums ticked by default, EPs ticked too; singles,
compilations and live releases not) -> confirm queues only the missing
songs as one grouped artist job, chunked into small batches through
the same queue, pacing, sound check and Review as albums (see
JobManager.create_artist_job / pause / resume / cancel in
server/jobs.py). The job can be paused or cancelled between batches
and survives a restart (state in data/web/jobs.json).

Duplicates across editions are removed with the Phase 1 song identity
(main artist + title core + version tokens, duration within +/-2s, or
the same Deezer ID): the first selected edition wins. A song already
in the library is linked, never downloaded again; a song already in
an earlier batch is never queued again. Live / remix / remaster
versions stay different songs, exactly as Phase 1 decided.

Size is estimated at ~16 KiB per second of duration. The preview
shows the total for the ticked releases next to the free disk space,
and confirm refuses when the estimate is bigger than the free space.

Deezer is read server-side through the same bounded client as the
single-song search (fixed host, short timeout, capped body). The
client only ever sends a Deezer artist ID and release IDs; names,
titles and covers are re-fetched and treated as untrusted text.
Preview writes nothing.
"""
import os
import re
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

from . import songkeys
from .jobs import (JobError, _clean_input_field, _deezer_cover_url,
                   _deezer_int, _deezer_text, _load_jsonl,
                   validate_song_id_input)

MAX_RELEASES = 300           # discography cap; longer ones are cut here
MAX_TRACKS_PER_RELEASE = 500
MAX_TOTAL_SONGS = 3000       # one artist request cap
SEARCH_SHOW = 8
FETCH_WORKERS = 4            # parallel Deezer reads, like wishlist
SIZE_BYTES_PER_SECOND = 16 * 1024    # ~16 KB/s estimate
_RECORD_TYPES = ("album", "ep", "single", "compilation")
# Deezer has no "live" record type: live releases arrive as albums
# whose title says so. Only clear live markers count, so an album
# merely called e.g. "Live Forever" stays a normal album.
_LIVE_RE = re.compile(
    r"(?i)(?:[\(\[]\s*live\b|\s-\s*live\b|\blive\s+(?:at|in|from|session|"
    r"album|recordings?|versions?)\b|\blive\s*$)")


def size_mb(duration_seconds):
    return round(duration_seconds * SIZE_BYTES_PER_SECOND / 1_000_000, 1)


def validate_artist_search_input(body):
    """Return {query} or raise JobError(400). Same character rules as
    the album/song forms."""
    if not isinstance(body, dict):
        raise JobError(400, "artist name is required")
    query = _clean_input_field(body, "query", 200)
    if not query:
        raise JobError(400, "artist name is required")
    return {"query": query}


def validate_artist_job_input(body):
    """Return (artist dz id, [release ids]) or raise JobError(400).

    Only IDs come from the client; everything else is re-fetched."""
    dz_id = validate_song_id_input(body)
    release_ids = body.get("releaseIds") if isinstance(body, dict) else None
    if not isinstance(release_ids, list) or not release_ids \
            or len(release_ids) > MAX_RELEASES:
        raise JobError(400, "pick at least one release")
    seen, out = set(), []
    for value in release_ids:
        if isinstance(value, bool) or not isinstance(value, int) \
                or not 1 <= value <= 999999999999:
            raise JobError(400, "a valid release id is required")
        if value not in seen:
            seen.add(value)
            out.append(value)
    return dz_id, out


def classify_release(title, record_type):
    """Release kind shown in the UI; live titles win over Deezer's
    record_type (which has no live value)."""
    if _LIVE_RE.search(title or ""):
        return "live"
    kind = str(record_type or "").strip().lower()
    return kind if kind in _RECORD_TYPES else "other"


def default_selected(kind):
    """Albums and EPs ticked by default; singles, compilations, live
    and anything else not."""
    return kind in ("album", "ep")


class ArtistManager:
    def __init__(self, jobs):
        self.jobs = jobs

    # -- Deezer reads --------------------------------------------------
    def _deezer(self, path):
        return self.jobs.deezer(path)

    def search(self, request):
        """Up to 8 artist matches to pick from. Writes nothing."""
        data = self._deezer("search/artist?limit=10&q=%s"
                            % urllib.parse.quote(request["query"]))
        rows = data.get("data") if isinstance(data, dict) else None
        if rows is None and data:
            raise JobError(502, "Deezer lookup failed, try again")
        results, seen = [], set()
        for raw in rows or []:
            if not isinstance(raw, dict):
                continue
            dz_id = _deezer_int(raw.get("id"))
            name = _deezer_text(raw.get("name"), 200)
            if not dz_id or not name or dz_id in seen:
                continue
            seen.add(dz_id)
            picture = ""
            for key in ("picture_xl", "picture_big", "picture_medium",
                        "picture"):
                picture = _deezer_cover_url(raw.get(key))
                if picture:
                    break
            results.append({
                "dzId": dz_id,
                "name": name,
                "pictureUrl": picture or None,
                "albumCount": _deezer_int(raw.get("nb_album"), cap=100000),
                "fanCount": _deezer_int(raw.get("nb_fan")),
            })
            if len(results) >= SEARCH_SHOW:
                break
        return {"results": results, "count": len(results)}

    def _fetch_artist(self, dz_id):
        raw = self._deezer("artist/%d" % dz_id)
        name = _deezer_text(raw.get("name"), 200) \
            if isinstance(raw, dict) else ""
        if not isinstance(raw, dict) \
                or _deezer_int(raw.get("id")) != dz_id or not name:
            raise JobError(422, "Artist not found on Deezer.")
        picture = ""
        for key in ("picture_xl", "picture_big", "picture_medium",
                    "picture"):
            picture = _deezer_cover_url(raw.get(key))
            if picture:
                break
        return {"dzId": dz_id, "name": name,
                "pictureUrl": picture or None,
                "albumCount": _deezer_int(raw.get("nb_album"),
                                           cap=100000)}

    def _fetch_releases(self, dz_id):
        """All releases (capped), oldest first. Returns (releases,
        truncated). Pagination is built here from offsets; Deezer's
        own next URL is never followed."""
        releases, seen, truncated = [], set(), False
        index = 0
        while len(releases) < MAX_RELEASES:
            data = self._deezer("artist/%d/albums?limit=100&index=%d"
                                % (dz_id, index))
            rows = data.get("data") if isinstance(data, dict) else None
            if rows is None:
                if data:
                    raise JobError(502, "Deezer lookup failed, try again")
                break
            if not rows:
                break
            for raw in rows:
                if not isinstance(raw, dict):
                    continue
                release_id = _deezer_int(raw.get("id"))
                title = _deezer_text(raw.get("title"))
                if not release_id or not title or release_id in seen:
                    continue
                seen.add(release_id)
                release_date = raw.get("release_date")
                if not isinstance(release_date, str) \
                        or not re.fullmatch(r"\d{4}(-\d{2}-\d{2})?",
                                            release_date.strip()):
                    release_date = ""
                cover = ""
                for key in ("cover_xl", "cover_big", "cover_medium",
                            "cover"):
                    cover = _deezer_cover_url(raw.get(key))
                    if cover:
                        break
                kind = classify_release(title, raw.get("record_type"))
                releases.append({
                    "dzId": release_id,
                    "title": title,
                    "kind": kind,
                    "defaultSelected": default_selected(kind),
                    "year": release_date[:4],
                    "releaseDate": release_date,
                    "coverUrl": cover or None,
                    "trackCount": _deezer_int(raw.get("nb_tracks"),
                                               cap=100000),
                })
                if len(releases) >= MAX_RELEASES:
                    truncated = True
                    break
            index += len(rows)
            total = _deezer_int(data.get("total"), cap=1000000)
            if total and index >= total:
                break
            if len(rows) < 100:
                break
        releases.sort(key=lambda r: (r["releaseDate"] or "9999",
                                     r["title"].casefold()))
        return releases, truncated

    def _fetch_tracks(self, release, artist_name):
        """Validated tracks of one release. Raises JobError when
        Deezer fails; the caller decides preview vs confirm handling."""
        tracks, index = [], 0
        while len(tracks) < MAX_TRACKS_PER_RELEASE:
            data = self._deezer("album/%d/tracks?limit=200&index=%d"
                                % (release["dzId"], index))
            rows = data.get("data") if isinstance(data, dict) else None
            if rows is None:
                if data:
                    raise JobError(502, "Deezer lookup failed, try again")
                break
            if not rows:
                break
            for raw in rows:
                if not isinstance(raw, dict):
                    continue
                dz_id = _deezer_int(raw.get("id"))
                title = _deezer_text(raw.get("title"))
                duration = _deezer_int(raw.get("duration"),
                                        cap=4 * 3600)
                artist = ""
                if isinstance(raw.get("artist"), dict):
                    artist = _deezer_text(raw["artist"].get("name"), 200)
                if not dz_id or not title or not duration:
                    continue
                tracks.append({
                    "dzId": dz_id,
                    "title": title,
                    "artist": artist or artist_name,
                    "duration": duration,
                    "track": _deezer_int(raw.get("track_position"),
                                          1, 999) or 1,
                    "disc": _deezer_int(raw.get("disk_number"), 1, 99)
                            or 1,
                })
                if len(tracks) >= MAX_TRACKS_PER_RELEASE:
                    break
            index += len(rows)
            total = _deezer_int(data.get("total"), cap=1000000)
            if total and index >= total:
                break
            if len(rows) < 200:
                break
        return tracks

    def _fetch_genre(self, release_id):
        """Best-effort genre for tags; '' when Deezer has none."""
        try:
            album = self._deezer("album/%d" % release_id)
        except JobError:
            return ""
        if not isinstance(album, dict) \
                or _deezer_int(album.get("id")) != release_id:
            return ""
        genres = album.get("genres")
        rows = genres.get("data") if isinstance(genres, dict) else None
        if isinstance(rows, list) and rows and isinstance(rows[0], dict):
            return _deezer_text(rows[0].get("name"), 100)
        return ""

    # -- owned / queued indexes ----------------------------------------
    def _owned_index(self):
        """({dz ids}, {identity: [(song key, duration)]}) for the
        library, mirroring songkeys.find_owned (an identity matching
        more than one existing song is ambiguous, not owned)."""
        dz_ids, by_identity = set(), {}
        for song in self.jobs.library_songs():
            if song["key"].startswith("dz:"):
                try:
                    dz_ids.add(int(song["key"][3:]))
                except ValueError:
                    pass
            for occ in song.get("_occurrences", []):
                identity = occ.get("_identity")
                if identity is None:
                    identity = songkeys.title_identity(
                        occ.get("artist"), occ.get("title"))
                by_identity.setdefault(identity, []).append(
                    (song["key"], occ.get("duration") or 0))
        return dz_ids, by_identity

    def _queued_index(self):
        """({dz ids}, {identity: [durations]}) over every batch ever
        written: those songs are never queued again."""
        dz_ids, by_identity = set(), {}
        batches_dir = self.jobs.batches_dir
        if not os.path.isdir(batches_dir):
            return dz_ids, by_identity
        for name in sorted(os.listdir(batches_dir)):
            if not re.fullmatch(r"\d+\.jsonl", name):
                continue
            for row in _load_jsonl(os.path.join(batches_dir, name)):
                row_dz = row.get("dz") or songkeys.dz_from_row_id(
                    row.get("id"))
                if row_dz:
                    dz_ids.add(row_dz)
                identity = songkeys.title_identity(row.get("artist", ""),
                                                   row.get("title", ""))
                by_identity.setdefault(identity, []).append(
                    row.get("dur") or 0)
        return dz_ids, by_identity

    @staticmethod
    def _status(track, owned, queued):
        owned_dz, owned_by_identity = owned
        queued_dz, queued_by_identity = queued
        if track["dzId"] in owned_dz:
            return "owned"
        identity = songkeys.title_identity(track["artist"],
                                           track["title"])
        track["_identity"] = identity
        hits = {key for key, duration
                in owned_by_identity.get(identity, [])
                if songkeys._durations_match(duration,
                                             track["duration"])}
        if len(hits) == 1:
            return "owned"
        if track["dzId"] in queued_dz:
            return "queued"
        if any(songkeys._durations_match(duration, track["duration"])
               for duration in queued_by_identity.get(identity, [])):
            return "queued"
        return "new"

    # -- discography -----------------------------------------------------
    def _discography(self, dz_id):
        """Artist + releases with annotated tracks. Writes nothing.

        Every track gets a status (owned / queued / new) and a dedupe
        key: tracks that are the same Phase 1 song across editions
        share a key, so the client can total any tick combination
        without double counting, and confirm keeps the first edition.
        A release whose track list cannot be read is marked
        unavailable instead of failing the whole preview."""
        artist = self._fetch_artist(dz_id)
        releases, truncated = self._fetch_releases(dz_id)

        def load(release):
            try:
                return self._fetch_tracks(release, artist["name"]), False
            except JobError:
                return [], True

        if releases:
            with ThreadPoolExecutor(FETCH_WORKERS) as pool:
                loaded = list(pool.map(load, releases))
        else:
            loaded = []
        owned = self._owned_index()
        queued = self._queued_index()
        clusters = {}       # identity -> [(anchor duration, key)]
        key_by_dz = {}
        counter = [0]

        def dedupe_key(track):
            if track["dzId"] in key_by_dz:
                return key_by_dz[track["dzId"]]
            identity = track["_identity"]
            hits = [key for anchor, key in clusters.get(identity, [])
                    if songkeys._durations_match(anchor,
                                                 track["duration"])]
            if len(hits) == 1:
                key = hits[0]
            else:
                # No cluster yet, or ambiguous between clusters:
                # its own song, exactly like Phase 1.
                counter[0] += 1
                key = "k%d" % counter[0]
                clusters.setdefault(identity, []).append(
                    (track["duration"], key))
            key_by_dz[track["dzId"]] = key
            return key

        for release, (tracks, unavailable) in zip(releases, loaded):
            release["unavailable"] = unavailable
            annotated = []
            for track in tracks:
                status = self._status(track, owned, queued)
                annotated.append({
                    "dzId": track["dzId"],
                    "title": track["title"],
                    "artist": track["artist"],
                    "duration": track["duration"],
                    "track": track["track"],
                    "disc": track["disc"],
                    "status": status,
                    "key": dedupe_key(track),
                })
            release["tracks"] = annotated
            release["trackCount"] = len(annotated)
            seen_keys, new_seconds = set(), 0
            counts = {"owned": 0, "queued": 0, "new": 0}
            for track in annotated:
                if track["key"] in seen_keys:
                    continue
                seen_keys.add(track["key"])
                counts[track["status"]] += 1
                if track["status"] == "new":
                    new_seconds += track["duration"]
            release["uniqueCount"] = len(seen_keys)
            release["alreadyHave"] = counts["owned"]
            release["alreadyQueued"] = counts["queued"]
            release["newCount"] = counts["new"]
            release["estimatedSizeMb"] = size_mb(new_seconds)
        return artist, releases, truncated

    @staticmethod
    def _selection_totals(releases, selected_ids):
        """Union totals over the ticked releases (duplicates across
        editions counted once)."""
        keys = {}
        occurrences = 0
        for release in releases:
            if release["dzId"] not in selected_ids:
                continue
            for track in release["tracks"]:
                occurrences += 1
                keys.setdefault(track["key"], track)
        new = [t for t in keys.values() if t["status"] == "new"]
        seconds = sum(t["duration"] for t in new)
        return {
            "songs": len(new),
            "alreadyHave": sum(1 for t in keys.values()
                               if t["status"] == "owned"),
            "alreadyQueued": sum(1 for t in keys.values()
                                 if t["status"] == "queued"),
            "duplicates": occurrences - len(keys),
            "estimatedBytes": seconds * SIZE_BYTES_PER_SECOND,
            "estimatedSizeMb": size_mb(seconds),
        }

    def preview(self, dz_id):
        artist, releases, truncated = self._discography(dz_id)
        free = self.jobs.free_disk_bytes()
        defaults = {r["dzId"] for r in releases if r["defaultSelected"]
                    and not r["unavailable"]}
        totals = self._selection_totals(releases, defaults)
        warnings = []
        if truncated:
            warnings.append("Only the first %d releases are shown."
                            % MAX_RELEASES)
        unavailable = [r["title"] for r in releases if r["unavailable"]]
        if unavailable:
            warnings.append("%d release(s) could not be read and cannot "
                            "be picked: %s"
                            % (len(unavailable),
                               ", ".join(unavailable[:3])))
        if not releases:
            warnings.append("No releases found for this artist.")
        return {
            "artist": artist,
            "releases": releases,
            "releaseCount": len(releases),
            "truncated": truncated,
            "freeDiskBytes": free,
            "freeDiskMb": round(free / 1_000_000, 1),
            "defaultTotals": totals,
            "fitsDisk": totals["estimatedBytes"] <= free,
            "warnings": warnings,
        }

    def confirm(self, body):
        dz_id, release_ids = validate_artist_job_input(body)
        artist, releases, _truncated = self._discography(dz_id)
        by_id = {r["dzId"]: r for r in releases}
        selected = []
        for release_id in release_ids:
            release = by_id.get(release_id)
            if release is None:
                raise JobError(422, "A picked release is no longer "
                                    "listed. Search the artist again.")
            if release["unavailable"]:
                raise JobError(502, "A picked release could not be "
                                    "read. Try again.")
            selected.append(release)
        # Keep discography order (oldest first), not click order, so
        # the first edition of a duplicated song is the one kept.
        order = {r["dzId"]: i for i, r in enumerate(releases)}
        selected.sort(key=lambda r: order[r["dzId"]])
        totals = self._selection_totals(
            releases, {r["dzId"] for r in selected})
        if totals["songs"] > MAX_TOTAL_SONGS:
            raise JobError(422, "That is %d songs, more than the %d "
                                "one request can hold. Untick some "
                                "releases." % (totals["songs"],
                                               MAX_TOTAL_SONGS))
        free = self.jobs.free_disk_bytes()
        if totals["estimatedBytes"] > free:
            raise JobError(
                409, "Not enough free disk space: about %.0f MB needed, "
                     "%.0f MB free. Untick some releases."
                % (totals["estimatedSizeMb"], free / 1_000_000))
        if not totals["songs"]:
            raise JobError(409, "Nothing new to download: every picked "
                                "song is already in your library or "
                                "already queued.")
        with ThreadPoolExecutor(FETCH_WORKERS) as pool:
            genres = list(pool.map(self._fetch_genre,
                                   [r["dzId"] for r in selected]))
        rows, seen_keys = [], set()
        for release, genre in zip(selected, genres):
            for track in release["tracks"]:
                if track["status"] != "new" \
                        or track["key"] in seen_keys:
                    continue
                seen_keys.add(track["key"])
                rows.append({
                    "id": "dz%d" % track["dzId"],
                    "dz": track["dzId"],
                    "title": track["title"],
                    "artist": track["artist"],
                    "aa": artist["name"],
                    "album": release["title"],
                    "tn": track["track"],
                    "disc": track["disc"],
                    "dur": track["duration"],
                    "genre": genre,
                    "year": release["year"],
                    "dz_album": release["dzId"],
                    "cover_url": release["coverUrl"] or "",
                })
        job = self.jobs.create_artist_job(
            rows, artist["name"], dz_id, artist["pictureUrl"],
            len(selected), totals["estimatedSizeMb"])
        return {
            "job": job,
            "counts": {
                "selectedReleases": len(selected),
                "downloading": job["totalSongs"],
                "alreadyHave": totals["alreadyHave"],
                "alreadyQueued": totals["alreadyQueued"],
                "duplicatesSkipped": totals["duplicates"],
            },
        }

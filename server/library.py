"""Library scanning for the songfetch web app.

The library is the files themselves: everything under the music folder
(``$SONGFETCH_MUSIC``, default ``data/music``) with tags read by mutagen.
No database.

IDs
---
Track ID  = ``t_`` + first 20 hex chars of sha256 over the normalized
            ``albumartist|album|disc|track|artist|title``. The disc number
            is part of the ID, so the same track number on two discs differs.
Album ID  = ``a_`` + first 20 hex chars of sha256 over the normalized
            ``albumartist|album|year``.

If two different files would get the same ID (identical tags), each colliding
ID gets a ``-xxxxxxxx`` suffix: a short hash of the file's path relative to
the music folder. IDs stay stable as long as tags (and, for exact duplicates,
relative paths) do not change, and they never collide within a scan.
"""
import hashlib
import os
import re
from datetime import datetime, timezone

from . import songkeys

AUDIO_EXTS = {".m4a", ".mp3", ".flac", ".ogg", ".opus", ".aac", ".wav"}
MIMETYPES = {
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
}


def _norm(value):
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def _hash_id(prefix, parts):
    raw = "\x1f".join(_norm(p) for p in parts)
    return prefix + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def _first(value):
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return str(value[0]) if value else ""
    return str(value)


def _pair(value):
    """(number, total) from mutagen trkn/disk or '3/9' style strings."""
    if isinstance(value, (list, tuple)) and value and isinstance(value[0], (list, tuple)):
        value = value[0]
    if isinstance(value, (list, tuple)):
        number = value[0] if value else 0
        return int(number or 0)
    match = re.match(r"\s*(\d+)", str(value or ""))
    return int(match.group(1)) if match else 0


def _year(value):
    match = re.search(r"(\d{4})", _first(value))
    return match.group(1) if match else ""


def _sniff_image(data):
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"GIF8":
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _freeform(tags, name):
    """MP4 freeform atom (----:com.apple.iTunes:<name>) as text."""
    for key in tags.keys():
        if key.lower().endswith(":" + name.lower()):
            value = tags[key]
            if isinstance(value, (list, tuple)):
                value = value[0] if value else ""
            if isinstance(value, bytes):
                return value.decode("utf-8", "replace")
            return str(value)
    return ""


def read_tags(path):
    """Return (meta dict, cover (bytes, mimetype) or None, duration seconds).

    Tolerant: unreadable or untagged files return empty meta; the caller
    falls back to folder/file names.
    """
    meta = {}
    cover = None
    duration = 0.0
    try:
        import mutagen

        audio = mutagen.File(path)
    except Exception:
        audio = None
    if audio is None:
        return meta, cover, duration
    try:
        duration = float(audio.info.length or 0.0)
    except Exception:
        duration = 0.0
    tags = getattr(audio, "tags", None)
    if not tags:
        return meta, cover, duration
    try:
        keys = list(tags.keys())
    except Exception:
        return meta, cover, duration

    def get(*names):
        for name in names:
            if name in tags:
                value = _first(tags[name])
                if value:
                    return value
        return ""

    if "\xa9nam" in keys or "\xa9alb" in keys:  # MP4 / m4a atoms
        meta = {
            "title": get("\xa9nam"),
            "artist": get("\xa9ART"),
            "albumartist": get("aART"),
            "album": get("\xa9alb"),
            "year": _year(get("\xa9day")),
            "genre": get("\xa9gen"),
            "track": _pair(tags.get("trkn")),
            "disc": _pair(tags.get("disk")),
            "isrc": get("\xa9isr") or _freeform(tags, "ISRC"),
        }
        covr = tags.get("covr")
        if covr:
            data = bytes(covr[0])
            cover = (data, _sniff_image(data) or "image/jpeg")
    elif any(k.startswith("TIT2") or k.startswith("APIC") for k in keys):  # ID3
        meta = {
            "title": get("TIT2"),
            "artist": get("TPE1"),
            "albumartist": get("TPE2"),
            "album": get("TALB"),
            "year": _year(get("TDRC", "TYER", "TDOR")),
            "genre": get("TCON"),
            "track": _pair(get("TRCK")),
            "disc": _pair(get("TPOS")),
            "isrc": get("TSRC"),
        }
        for key in keys:
            if key.startswith("APIC"):
                frame = tags[key]
                data = bytes(frame.data)
                cover = (data, _sniff_image(data) or frame.mime or "image/jpeg")
                break
    else:  # Vorbis comments: FLAC / Ogg / Opus
        lower = {k.lower(): tags[k] for k in keys}

        def vget(*names):
            for name in names:
                if name in lower:
                    value = _first(lower[name])
                    if value:
                        return value
            return ""

        meta = {
            "title": vget("title"),
            "artist": vget("artist"),
            "albumartist": vget("albumartist", "album artist", "album_artist"),
            "album": vget("album"),
            "year": _year(vget("date", "year")),
            "genre": vget("genre"),
            "track": _pair(vget("tracknumber")),
            "disc": _pair(vget("discnumber")),
            "isrc": vget("isrc"),
        }
        pictures = getattr(audio, "pictures", None)
        if pictures:
            data = bytes(pictures[0].data)
            cover = (data, _sniff_image(data) or pictures[0].mime or "image/jpeg")
    return meta, cover, duration


def _scan(music_dir, data_dir=None):
    """Scan the music folder. Returns (albums list, index dict id -> record).

    ``albums`` is JSON-ready; ``index`` maps track and album IDs to internal
    records (file paths, cover bytes) and is never sent to the client.
    """
    music_dir = os.path.abspath(music_dir)
    tracks = []
    if os.path.isdir(music_dir):
        for root, dirs, files in os.walk(music_dir):
            dirs.sort()
            for name in sorted(files):
                ext = os.path.splitext(name)[1].lower()
                if ext not in AUDIO_EXTS:
                    continue
                path = os.path.join(root, name)
                rel = os.path.relpath(path, music_dir)
                meta, cover, duration = read_tags(path)
                parts = rel.split(os.sep)
                folder_album = parts[-2] if len(parts) >= 2 else ""
                folder_artist = parts[-3] if len(parts) >= 3 else ""
                title = meta.get("title") or os.path.splitext(name)[0]
                album = meta.get("album") or folder_album or "Unknown Album"
                artist = meta.get("artist") or folder_artist or "Unknown Artist"
                albumartist = meta.get("albumartist") or artist
                try:
                    mtime = os.path.getmtime(path)
                    size = os.path.getsize(path)
                except OSError:
                    mtime = 0.0
                    size = 0
                tracks.append({
                    "path": path,
                    "rel": rel,
                    "ext": ext,
                    "title": title,
                    "artist": artist,
                    "albumartist": albumartist,
                    "album": album,
                    "year": meta.get("year") or "",
                    "genre": meta.get("genre") or "",
                    "track": int(meta.get("track") or 0),
                    "disc": int(meta.get("disc") or 1),
                    "duration": round(duration, 3),
                    "mtime": mtime,
                    "size": size,
                    "isrc": meta.get("isrc") or "",
                    "cover": cover,
                })

    # Track IDs, with deterministic disambiguation for identical tags.
    for t in tracks:
        t["id"] = _hash_id("t_", [t["albumartist"], t["album"], t["disc"],
                                  t["track"], t["artist"], t["title"]])
    by_id = {}
    for t in tracks:
        by_id.setdefault(t["id"], []).append(t)
    for base_id, group in by_id.items():
        if len(group) > 1:
            for t in group:
                suffix = hashlib.sha256(t["rel"].encode("utf-8")).hexdigest()[:8]
                t["id"] = "%s-%s" % (base_id, suffix)

    # Group into albums by (albumartist, album, year).
    groups = {}
    for t in tracks:
        key = (_norm(t["albumartist"]), _norm(t["album"]), t["year"])
        groups.setdefault(key, []).append(t)

    albums = []
    index = {}
    used_album_ids = {}
    for key, group in groups.items():
        group.sort(key=lambda t: (t["disc"], t["track"] or 9999,
                                  _norm(t["title"]), t["rel"]))
        first = group[0]
        album_id = _hash_id("a_", [first["albumartist"], first["album"], first["year"]])
        if album_id in used_album_ids and used_album_ids[album_id] is not group:
            suffix = hashlib.sha256(("\x1f".join(key)).encode("utf-8")).hexdigest()[:8]
            album_id = "%s-%s" % (album_id, suffix)
        used_album_ids[album_id] = group
        genre = next((t["genre"] for t in group if t["genre"]), "")
        added = max(t["mtime"] for t in group)
        album_cover = next((t["cover"] for t in group if t["cover"]), None)
        album = {
            "id": album_id,
            "title": first["album"],
            "artist": first["albumartist"],
            "albumArtist": first["albumartist"],
            "year": first["year"],
            "genre": genre,
            "trackCount": len(group),
            "addedAt": datetime.fromtimestamp(added, timezone.utc).isoformat(),
            "coverUrl": "/api/cover/%s" % album_id if album_cover else None,
            "tracks": [],
        }
        for t in group:
            t["albumId"] = album_id
            album["tracks"].append({
                "id": t["id"],
                "title": t["title"],
                "artist": t["artist"],
                "albumId": album_id,
                "disc": t["disc"],
                "track": t["track"],
                "duration": t["duration"],
                "streamUrl": "/api/stream/%s" % t["id"],
                "coverUrl": "/api/cover/%s" % t["id"] if t["cover"] else None,
                "_record": t,
            })
            index[t["id"]] = {"kind": "track", "path": t["path"], "ext": t["ext"],
                              "cover": t["cover"]}
        index[album_id] = {"kind": "album", "cover": album_cover}
        albums.append(album)

    albums.sort(key=lambda a: (a["addedAt"], a["id"]), reverse=True)
    featured = albums[0]["id"] if albums else None

    # PLAN-V2 Phase 1: one stable key per song across album copies.
    # Deezer ID/date come from data/added.jsonl (+ batches) when the
    # caller passes data_dir; otherwise identity falls back to ISRC /
    # normalised artist+title+duration and the file date. No file is
    # moved or deleted; the index is rewritten atomically on scan.
    added = songkeys.load_added(data_dir)
    batch_dz = songkeys.load_batch_dz(data_dir)
    occurrences = []
    for t in tracks:
        record = added.get(os.path.abspath(t["path"]), {})
        occurrences.append({
            "title": t["title"], "artist": t["artist"],
            "album": t["album"], "albumId": t.get("albumId"),
            "trackId": t["id"], "path": t["path"],
            "duration": t["duration"], "size": t["size"],
            "isrc": t["isrc"],
            "dz": songkeys.dz_from_row_id(record.get("id"), batch_dz),
            "date": record.get("when") or t["mtime"],
            "coverUrl": "/api/cover/%s" % t["id"] if t["cover"] else None,
            "_record": t,
        })
    songs = songkeys.assign_keys(occurrences)
    for occ in occurrences:
        occ["_record"]["songKey"] = occ["songKey"]
    for album in albums:
        for track in album["tracks"]:
            track["songKey"] = track.pop("_record").get("songKey")
    if data_dir:
        songkeys.write_index(data_dir, songs)
    return albums, featured, index, songs


def scan_library(music_dir, data_dir=None):
    albums, featured, index, _songs = _scan(music_dir, data_dir)
    return albums, featured, index


def scan_songs(music_dir, data_dir=None):
    """Deduped songs for /api/songs (internal occurrence detail kept for
    the download already-owned check; strip before sending)."""
    _albums, _featured, _index, songs = _scan(music_dir, data_dir)
    return songs

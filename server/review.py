"""Phase 3: review doubtful downloads.

Doubtful songs are the audio files under ``$SONGFETCH_DATA/review/<NN>/``
that ``songfetch add`` moved there. Each item is joined, when the
records exist, with:

- ``data/added.jsonl``   final path recorded by ``add`` (st=review)
- ``data/batches/NN.jsonl``  the wanted song (title, album, cover, ...)
- ``data/get_log.jsonl`` the upload that was downloaded (video, channel)
- ``data/verify.jsonl``  the sound check against the Deezer preview
- the file's own tags (mutagen, via server.library.read_tags)

Legacy files that were already in the review folder before added.jsonl
existed are still listed: they are matched to a batch row by batch
folder + tags/filename when possible, and shown with what is known.

Decisions (keep/delete) are recorded atomically in
``data/web/review.json``; decided items never list again. Keep moves
the file into the music folder with the same naming ``get.py add``
uses and appends the final path to added.jsonl. Delete unlinks only
the resolved file inside the review folder. No path is ever taken
from user input: clients send only the review ID and the action.
"""
import hashlib
import json
import os
import re
import shutil
import threading
from datetime import datetime, timezone

from .library import AUDIO_EXTS, read_tags

BATCH_DIR_RE = re.compile(r"^\d{2,}$")
FILENAME_RE = re.compile(r"^(?:(\d+)-)?(\d{1,3})\s+(.+)$")


class ReviewError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _load_jsonl(path):
    rows = []
    if os.path.isfile(path):
        with open(path, encoding="utf8") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue  # half a line after a crash
                if isinstance(row, dict):
                    rows.append(row)
    return rows


def _norm(value):
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def safe(value):
    """Same folder/file naming as songfetch's get.safe()."""
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", str(value or "")).strip(" .")[:100] or "_"


def _inside(root, path):
    root = os.path.realpath(root)
    path = os.path.realpath(path)
    return path == root or path.startswith(root + os.sep)


def _summary(verify, log, legacy):
    """Honest human-readable reason this track needs a listen."""
    state = (verify or {}).get("st")
    err = (verify or {}).get("err")
    if state == "bad" and err is not None:
        text = ("The sound check strongly disagrees with the album "
                "preview (difference %.0f%%), so this may be a "
                "different recording." % (err * 100))
    elif state == "review" and err is not None:
        text = ("The sound check is unsure (difference %.0f%% from "
                "the album preview). Listen to confirm it is the "
                "right recording." % (err * 100))
    elif state in ("review", "bad"):
        text = ("No album preview was available, so the sound could "
                "not be checked automatically. Listen to confirm it "
                "is the right recording.")
    elif verify:
        text = ("This download was flagged for a closer listen. "
                "Listen to confirm it is the right recording.")
    elif legacy:
        text = ("This file was already in the review folder without "
                "a check record. Listen to confirm it is the right "
                "recording.")
    else:
        text = ("This download needs a closer listen. Listen to "
                "confirm it is the right recording.")
    off = (log or {}).get("off")
    if isinstance(off, (int, float)) and abs(off) >= 4:
        text += (" Its length differs by %d seconds from the album "
                 "version." % abs(round(off)))
    return text


class ReviewManager:
    def __init__(self, data_dir, music_dir):
        self.data_dir = os.path.abspath(data_dir)
        self.music_dir = os.path.abspath(music_dir)
        self.review_dir = os.path.join(self.data_dir, "review")
        self.batches_dir = os.path.join(self.data_dir, "batches")
        self.added_path = os.path.join(self.data_dir, "added.jsonl")
        self.log_path = os.path.join(self.data_dir, "get_log.jsonl")
        self.verify_path = os.path.join(self.data_dir, "verify.jsonl")
        self.decisions_path = os.path.join(self.data_dir, "web",
                                           "review.json")
        self._lock = threading.Lock()

    # -- decisions -----------------------------------------------------
    def _decisions(self):
        try:
            with open(self.decisions_path, encoding="utf8") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            return {}
        decisions = data.get("decisions") if isinstance(data, dict) else None
        return decisions if isinstance(decisions, dict) else {}

    def _record_decision(self, item_id, action, extra=None):
        decisions = self._decisions()
        record = {"action": action, "when": _now()}
        if extra:
            record.update(extra)
        decisions[item_id] = record
        folder = os.path.dirname(self.decisions_path)
        os.makedirs(folder, exist_ok=True)
        tmp = os.path.join(folder, ".review.json.tmp")
        with open(tmp, "w", encoding="utf8") as handle:
            json.dump({"decisions": decisions}, handle,
                      ensure_ascii=False, indent=1, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.decisions_path)

    # -- scanning ------------------------------------------------------
    def _batch_rows(self):
        """(by_id, by_batch) from every data/batches/NN.jsonl."""
        by_id, by_batch = {}, {}
        if os.path.isdir(self.batches_dir):
            for name in sorted(os.listdir(self.batches_dir)):
                if not name.endswith(".jsonl"):
                    continue
                batch = name[:-len(".jsonl")]
                rows = _load_jsonl(os.path.join(self.batches_dir, name))
                by_batch[batch] = rows
                for row in rows:
                    if row.get("id"):
                        by_id.setdefault(row["id"], (batch, row))
        return by_id, by_batch

    def _match_legacy(self, batch, filename, meta, by_batch, by_id):
        """Match a legacy review file to a batch row, or (batch, None)."""
        title = meta.get("title") or ""
        artist = meta.get("artist") or ""
        stem = os.path.splitext(filename)[0]
        name_match = FILENAME_RE.match(stem)
        file_disc = int(name_match.group(1)) if name_match and name_match.group(1) else 1
        file_track = int(name_match.group(2)) if name_match else 0
        file_title = name_match.group(3) if name_match else stem
        pools = []
        if batch and batch in by_batch:
            pools.append((batch, by_batch[batch]))
        pools.extend((name, rows) for name, rows in sorted(by_batch.items())
                     if name != batch)
        for pool_batch, rows in pools:
            for row in rows:
                if _norm(row.get("title")) not in (
                        _norm(title), _norm(file_title)):
                    continue
                if artist and _norm(row.get("artist")) != _norm(artist) \
                        and _norm(row.get("aa")) != _norm(artist):
                    continue
                return pool_batch, row
            if batch and pool_batch == batch and file_track:
                for row in rows:
                    if int(row.get("tn") or 0) == file_track \
                            and int(row.get("disc") or 1) == file_disc \
                            and _norm(row.get("title")) == _norm(file_title):
                        return pool_batch, row
        return batch, None

    def scan(self):
        """Internal records for every undecided review file."""
        decisions = self._decisions()
        by_id, by_batch = self._batch_rows()
        logs = {}
        for row in _load_jsonl(self.log_path):
            if row.get("st") == "ok" and row.get("id"):
                logs[(row.get("batch"), row["id"])] = row
                logs.setdefault((None, row["id"]), row)
        verifies = {}
        for row in _load_jsonl(self.verify_path):
            if row.get("id"):
                verifies[(row.get("batch"), row["id"])] = row
                verifies.setdefault((None, row["id"]), row)

        # Files on disk under review/, keyed by resolved path.
        on_disk = {}
        if os.path.isdir(self.review_dir):
            for root, dirs, files in os.walk(self.review_dir):
                dirs.sort()
                for name in sorted(files):
                    if os.path.splitext(name)[1].lower() not in AUDIO_EXTS:
                        continue
                    path = os.path.join(root, name)
                    if _inside(self.review_dir, path):
                        on_disk[os.path.realpath(path)] = path

        # added.jsonl claims: latest st=review row per existing path.
        claims = {}
        for row in _load_jsonl(self.added_path):
            if row.get("st") != "review" or not row.get("path"):
                continue
            resolved = os.path.realpath(row["path"])
            if resolved in on_disk:
                claims[resolved] = row

        records = []
        for resolved, path in sorted(on_disk.items()):
            rel = os.path.relpath(path, self.review_dir)
            parts = rel.split(os.sep)
            folder_batch = parts[0] if len(parts) > 1 and BATCH_DIR_RE.match(parts[0]) else None
            meta, _cover, duration = read_tags(path)
            claim = claims.get(resolved)
            legacy = claim is None
            batch = (claim or {}).get("batch") or folder_batch
            song_id = (claim or {}).get("id")
            batch_row = None
            if song_id and song_id in by_id:
                found_batch, batch_row = by_id[song_id]
                batch = batch or found_batch
            if batch_row is None:
                matched_batch, batch_row = self._match_legacy(
                    batch, os.path.basename(path), meta, by_batch, by_id)
                if batch_row is not None:
                    batch = matched_batch
                    song_id = batch_row.get("id")
            if song_id:
                item_id = "r_%s_%s" % (
                    re.sub(r"[^A-Za-z0-9_-]", "_", str(batch or "00")),
                    re.sub(r"[^A-Za-z0-9_-]", "_", str(song_id)))
            else:
                digest = hashlib.sha256(rel.encode("utf-8")).hexdigest()[:20]
                item_id = "r_" + digest
            if item_id in decisions:
                continue
            log = logs.get((batch, song_id)) or logs.get((None, song_id)) or {}
            verify = verifies.get((batch, song_id)) \
                or verifies.get((None, song_id)) or {}
            row = batch_row or {}
            stem = os.path.splitext(os.path.basename(path))[0]
            name_match = FILENAME_RE.match(stem)
            title = row.get("title") or meta.get("title") \
                or (name_match.group(3) if name_match else stem)
            artist = row.get("artist") or meta.get("artist") or "Unknown Artist"
            album_artist = row.get("aa") or meta.get("albumartist") or artist
            album = row.get("album") or meta.get("album") or "Unknown Album"
            track = int(row.get("tn") or meta.get("track")
                        or (name_match.group(2) if name_match else 0) or 0)
            disc = int(row.get("disc") or meta.get("disc")
                       or (name_match.group(1) if name_match and name_match.group(1) else 1) or 1)
            expected = row.get("dur")
            expected = float(expected) if isinstance(expected, (int, float)) else None
            off = log.get("off")
            records.append({
                "id": item_id,
                "path": path,
                "ext": os.path.splitext(path)[1].lower(),
                "batch": batch,
                "songId": song_id,
                "title": title,
                "artist": artist,
                "albumArtist": album_artist,
                "album": album,
                "year": str(row.get("year") or meta.get("year") or ""),
                "genre": row.get("genre") or meta.get("genre") or "",
                "disc": disc,
                "track": track,
                "duration": round(duration, 3) if duration else (expected or 0),
                "coverUrl": row.get("cover_url") or None,
                "reasons": {
                    "soundErr": verify.get("err"),
                    "verifyState": verify.get("st"),
                    "videoTitle": log.get("video"),
                    "channel": log.get("channel"),
                    "lengthDiffSec": off if isinstance(off, (int, float)) else None,
                    "expectedDuration": expected,
                    "summary": _summary(verify, log, legacy),
                },
            })
        seen = set()
        for record in records:
            if record["id"] in seen:
                rel = os.path.relpath(record["path"], self.review_dir)
                digest = hashlib.sha256(rel.encode("utf-8")).hexdigest()[:8]
                record["id"] = "%s-%s" % (record["id"], digest)
            seen.add(record["id"])
        records = [r for r in records if r["id"] not in decisions]
        records.sort(key=lambda r: (str(r["batch"] or ""), r["disc"],
                                    r["track"] or 9999, _norm(r["title"])))
        return records

    def list_items(self):
        items = []
        for record in self.scan():
            item = {key: record[key] for key in (
                "id", "title", "artist", "album", "year", "genre",
                "disc", "track", "duration", "coverUrl", "reasons")}
            item["albumArtist"] = record["albumArtist"]
            item["batch"] = record["batch"]
            item["streamUrl"] = "/api/review/%s/stream" % record["id"]
            item["reason"] = record["reasons"]["summary"]
            items.append(item)
        return items

    def get(self, item_id):
        for record in self.scan():
            if record["id"] == item_id:
                return record
        return None

    # -- keep / delete ---------------------------------------------------
    def decide(self, item_id, action):
        if action not in ("keep", "delete"):
            raise ReviewError(400, "action must be keep or delete")
        with self._lock:
            record = self.get(item_id)
            if record is None:
                if item_id in self._decisions():
                    raise ReviewError(409, "already decided")
                raise ReviewError(404, "not found")
            path = os.path.realpath(record["path"])
            if not _inside(self.review_dir, path) or not os.path.isfile(path):
                raise ReviewError(404, "not found")
            if action == "delete":
                os.unlink(path)
                self._record_decision(item_id, "delete",
                                      {"title": record["title"]})
                return {"ok": True, "id": item_id, "action": "delete"}
            dest_dir = os.path.join(self.music_dir,
                                    safe(record["albumArtist"]),
                                    safe(record["album"]))
            os.makedirs(dest_dir, exist_ok=True)
            if not _inside(self.music_dir, dest_dir):
                raise ReviewError(409, "music folder is not writable there")
            if record["track"]:
                base = safe("%s%02d %s" % (
                    "%d-" % record["disc"] if record["disc"] > 1 else "",
                    record["track"], record["title"]))
            else:
                base = safe(record["title"])
            name, suffix = base + record["ext"], 2
            while os.path.exists(os.path.join(dest_dir, name)):
                name = "%s (%d)%s" % (base, suffix, record["ext"])
                suffix += 1
            dest = os.path.join(dest_dir, name)
            if not _inside(self.music_dir, dest):
                raise ReviewError(409, "music folder is not writable there")
            shutil.move(path, dest)
            try:
                with open(self.added_path, "a", encoding="utf8") as handle:
                    handle.write(json.dumps({
                        "id": record["songId"] or item_id,
                        "batch": record["batch"],
                        "st": "music",
                        "path": dest,
                        "when": datetime.now().strftime("%F %T"),
                    }, ensure_ascii=False) + "\n")
                self._record_decision(item_id, "keep",
                                      {"title": record["title"],
                                       "path": dest})
            except Exception:
                # Put the file back so the item can be decided again.
                if os.path.isfile(dest) and not os.path.exists(path):
                    shutil.move(dest, path)
                raise
            return {"ok": True, "id": item_id, "action": "keep"}

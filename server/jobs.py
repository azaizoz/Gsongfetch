"""Phase 2: album preview, download job queue and progress.

One job at a time, FIFO. Jobs live in $SONGFETCH_DATA/web/jobs.json
(written atomically) and survive restarts: a job left running/busy is
requeued on startup because get.py skips songs already downloaded.
The worker runs ./run.sh NN per batch (never a shell, never user input
in a path or command). If a manual run holds data/run.lock the job
waits in state "busy". Exit code 75 (YouTube kept refusing; run.sh
already retried internally with 20-minute waits) -> "paused", retry
reruns the same batch. wishlist.py skips songs any batch already
queued, so a duplicate request is refused instead of re-batched.
"""
import fcntl
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

from . import songkeys
from .library import scan_songs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACTIVE_STATES = ("queued", "running", "busy")
BATCH_RE = re.compile(r"^\d{2,}$")


class JobError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def validate_album_input(body):
    """Return {artist, album, year, genre} or raise JobError(400)."""
    if not isinstance(body, dict):
        raise JobError(400, "artist and album are required")
    out = {}
    for field, cap in (("artist", 200), ("album", 200),
                       ("year", 4), ("genre", 100)):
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
        out[field] = value
    if not out["artist"] or not out["album"]:
        raise JobError(400, "artist and album are required")
    if out["year"] and not re.fullmatch(r"\d{4}", out["year"]):
        raise JobError(400, "year must be four digits")
    return out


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
                 poll_interval=2.0):
        self.data_dir = data_dir
        self.music_dir = music_dir
        self.batches_dir = os.path.join(data_dir, "batches")
        self.web_dir = os.path.join(data_dir, "web")
        self.jobs_path = os.path.join(self.web_dir, "jobs.json")
        self.logs_dir = os.path.join(self.web_dir, "logs")
        self._lookup_fn = lookup_fn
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
            job["finishedAt"] = None
            job["retryCount"] = job.get("retryCount", 0) + 1
            self._save()
        self._wake.set()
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
        view["note"] = self._note(job, progress["error"])
        return view

    def _note(self, job, error_count=0):
        if job["state"] == "busy":
            return ("Waiting: another download (started by hand) is "
                    "running on your home PC.")
        if job["state"] == "paused":
            return ("Paused: YouTube kept refusing requests. Songs already "
                    "downloaded are kept; press Retry to continue the "
                    "same batch.")
        if job["state"] == "done" and error_count:
            return ("%d song(s) could not be downloaded. Press Retry "
                    "to fetch only the missing songs." % error_count)
        if job["state"] == "running":
            tail = self._log_tail(job["id"], lines=5)
            if "waiting 20 minutes" in tail:
                return ("YouTube is refusing requests; waiting before "
                        "trying again (this can take a while).")
        return None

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

    def run_job(self, job):
        """Run one job to a terminal/paused state. Used by the worker
        thread; tests call it directly with a fake runner."""
        self._update(job, startedAt=job.get("startedAt") or _now())
        for batch in job["batches"]:
            if not BATCH_RE.match(batch):
                self._update(job, state="failed",
                             error="invalid batch record",
                             finishedAt=_now())
                return
            while self.lock_held():
                if job["state"] != "busy":
                    self._update(job, state="busy")
                time.sleep(self.poll_interval)
            self._update(job, state="running")
            code = self._runner(job, batch)
            if code == 75:
                self._update(job, state="paused", finishedAt=_now(),
                             error="YouTube kept refusing requests.")
                return
            if code != 0:
                tail = self._log_tail(job["id"], lines=3)
                self._update(job, state="failed", finishedAt=_now(),
                             error=tail[-300:] or
                             "download failed (exit %s)" % code)
                return
        self._update(job, state="done", finishedAt=_now(), error=None)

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

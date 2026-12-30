"""PLAN-V2 Phase 5 tests: all songs of an artist.

Deezer is faked (DEEZER_FN); the run.sh runner is faked; music,
batches and jobs live in temp dirs. No network, no real music.
Run from the repo root:  venv/bin/python -m unittest discover -s server/tests -v
"""
import json
import os
import sys
import tempfile
import unittest
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))

from mutagen.id3 import ID3, TALB, TIT2, TPE1, TPE2, TRCK  # noqa: E402
from werkzeug.security import generate_password_hash  # noqa: E402

from server import artist as artist_module  # noqa: E402
from server.app import create_app  # noqa: E402
from server.artist import classify_release, default_selected  # noqa: E402
from server.jobs import JobError, JobManager  # noqa: E402

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
COVER = "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000.jpg"
PICTURE = "https://e-cdns-images.dzcdn.net/images/artist/abc/1000x1000.jpg"


def make_mp3(path, title, artist="Alpha", album="First", seconds=200):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * max(1, round(seconds * 44100 / 1152)))
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=artist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text="1/9"))
    tags.save(path)
    return path


def dz_track(dz, title, dur=200, tn=1, artist="Alpha"):
    return {"id": dz, "title": title, "duration": dur,
            "track_position": tn, "disk_number": 1,
            "artist": {"name": artist}}


def release(dz, title, record_type, date, tracks):
    return {"id": dz, "title": title, "record_type": record_type,
            "release_date": date, "cover_xl": COVER,
            "nb_tracks": len(tracks), "_tracks": tracks}


class ClassifyTest(unittest.TestCase):
    def test_kinds_and_defaults(self):
        self.assertEqual(classify_release("First", "album"), "album")
        self.assertEqual(classify_release("Small", "ep"), "ep")
        self.assertEqual(classify_release("Hit", "single"), "single")
        self.assertEqual(classify_release("Hits", "compilation"),
                         "compilation")
        self.assertEqual(classify_release("Live at Home", "album"),
                         "live")
        self.assertEqual(classify_release("First (Live)", "album"),
                         "live")
        self.assertEqual(classify_release("Live Forever", "album"),
                         "album")
        self.assertEqual(classify_release("Odd", "something"), "other")
        self.assertTrue(default_selected("album"))
        self.assertTrue(default_selected("ep"))
        for kind in ("single", "compilation", "live", "other"):
            self.assertFalse(default_selected(kind), kind)


class ArtistApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "data")
        self.music = os.path.join(self.data, "music")
        os.makedirs(self.music)
        self.dist = os.path.join(self.tmp.name, "dist")
        os.makedirs(self.dist)
        with open(os.path.join(self.dist, "index.html"), "w") as handle:
            handle.write("<!doctype html><title>songfetch</title>")
        make_mp3(os.path.join(self.music, "Alpha", "First",
                              "01 Owned Song.mp3"), "Owned Song")
        # One song already in an earlier batch: never queued again.
        batches = os.path.join(self.data, "batches")
        os.makedirs(batches)
        with open(os.path.join(batches, "01.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz701", "dz": 701, "title": "Queued Song",
                 "artist": "Alpha", "aa": "Alpha", "album": "Queued",
                 "tn": 1, "disc": 1, "dur": 175, "genre": "",
                 "year": "2007", "dz_album": 48,
                 "cover_url": COVER}) + "\n")
        self.releases = [
            release(42, "First", "album", "2001-05-06", [
                dz_track(101, "Owned Song", 200, 1),
                dz_track(102, "Song Two", 180, 2),
                dz_track(103, "Song Three", 190, 3)]),
            release(43, "First (Deluxe)", "album", "2002-01-01", [
                dz_track(201, "Owned Song", 201, 1),
                dz_track(202, "Song Two", 181, 2),
                dz_track(204, "Bonus Song", 170, 3)]),
            release(44, "Small EP", "ep", "2003-01-01", [
                dz_track(301, "EP Song", 160, 1)]),
            release(45, "Hit Single", "single", "2004-01-01", [
                dz_track(401, "Song Two", 180, 1),
                dz_track(402, "Single Song", 150, 2)]),
            release(46, "Greatest Hits", "compilation", "2005-01-01", [
                dz_track(501, "Song Three", 190, 1),
                dz_track(502, "Comp Song", 140, 2)]),
            release(47, "Live at Home", "album", "2006-01-01", [
                dz_track(601, "Song Two (Live)", 210, 1)]),
            release(48, "Queued Album", "album", "2007-01-01", [
                dz_track(701, "Queued Song", 175, 1),
                dz_track(702, "Fresh Song", 165, 2)]),
            release(49, "Owned Single", "single", "2008-01-01", [
                dz_track(801, "Owned Song", 200, 1)]),
            release(50, "Broken EP", "ep", "2009-01-01", [
                dz_track(901, "Broken Song", 100, 1)]),
        ]
        self.big_tracks = [dz_track(1000 + i, "Big Song %02d" % i,
                                    180, i + 1) for i in range(60)]
        self.runner_calls = []
        self.runner_hook = None
        self.runner_code = 0
        self.free_bytes = 10 ** 12
        self.app = self.make_app()
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login", json={"password": "correct horse"},
                         base_url=self.base)
        self.csrf = self.client.get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]
        self.manager = self.app.extensions["songfetch_jobs"]

    # -- fakes ---------------------------------------------------------
    def fake_runner(self, job, batch):
        self.runner_calls.append(batch)
        if self.runner_hook:
            self.runner_hook(job, batch)
        return self.runner_code

    def fake_deezer(self, path):
        parts = urlsplit(path)
        query = parse_qs(parts.query)
        index = int(query.get("index", ["0"])[0])
        limit = int(query.get("limit", ["25"])[0])
        if parts.path == "search/artist":
            return {"data": [
                {"id": 7, "name": "Alpha", "picture_xl": PICTURE,
                 "nb_album": 9, "nb_fan": 1234},
                {"id": 8, "name": "Alpha\x01 Beta",
                 "picture_xl": "https://evil.example/x.jpg",
                 "nb_album": 2, "nb_fan": 5},
                {"id": 7, "name": "Alpha duplicate"},
                {"id": "bad", "name": "Nope"},
            ], "total": 4}
        if parts.path == "artist/7":
            return {"id": 7, "name": "Alpha", "picture_xl": PICTURE,
                    "nb_album": 9}
        if parts.path == "artist/9":
            return {"id": 9, "name": "Big Artist",
                    "picture_xl": PICTURE, "nb_album": 1}
        if parts.path == "artist/7/albums":
            rows = [{k: v for k, v in r.items() if k != "_tracks"}
                    for r in self.releases]
            return {"data": rows[index:index + limit],
                    "total": len(rows)}
        if parts.path == "artist/9/albums":
            row = release(90, "Big Album", "album", "2010-01-01",
                          self.big_tracks)
            rows = [{k: v for k, v in row.items() if k != "_tracks"}]
            return {"data": rows[index:index + limit], "total": 1}
        if parts.path.startswith("album/") \
                and parts.path.endswith("/tracks"):
            album_id = int(parts.path.split("/")[1])
            if album_id == 50:
                raise JobError(502, "Deezer lookup failed, try again")
            if album_id == 90:
                rows = self.big_tracks
            else:
                rows = next((r["_tracks"] for r in self.releases
                             if r["id"] == album_id), [])
            return {"data": rows[index:index + limit],
                    "total": len(rows)}
        if parts.path.startswith("album/"):
            album_id = int(parts.path.split("/")[1])
            return {"id": album_id, "title": "x",
                    "artist": {"name": "Alpha"},
                    "genres": {"data": [{"name": "Electronic"}]},
                    "cover_xl": COVER}
        return {}

    def make_app(self, **overrides):
        cfg = {
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "DEEZER_FN": self.fake_deezer,
            "JOB_RUNNER": self.fake_runner,
            "START_WORKER": False,
            "POLL_INTERVAL": 0.02,
            "FREE_BYTES_FN": lambda: self.free_bytes,
        }
        cfg.update(overrides)
        return create_app(cfg)

    def post(self, path, body=None, csrf=True, client=None):
        headers = {"X-CSRF-Token": self.csrf} if csrf else {}
        return (client or self.client).post(
            path, json=body or {}, base_url=self.base, headers=headers)

    def preview(self, dz_id=7):
        response = self.post("/api/artist-preview", {"dzId": dz_id})
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()

    def confirm(self, release_ids, dz_id=7):
        return self.post("/api/artist-jobs",
                         {"dzId": dz_id, "releaseIds": release_ids})

    def batch_rows(self, name):
        path = os.path.join(self.data, "batches", name + ".jsonl")
        with open(path) as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def batch_files(self):
        folder = os.path.join(self.data, "batches")
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    # -- search / preview ----------------------------------------------
    def test_search_pick_list_and_untrusted_text(self):
        response = self.post("/api/artist-search", {"query": "Alpha"})
        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertEqual([r["dzId"] for r in body["results"]], [7, 8])
        self.assertEqual(body["results"][0]["pictureUrl"], PICTURE)
        self.assertEqual(body["results"][0]["albumCount"], 9)
        # Control characters cleaned, non-Deezer picture dropped.
        self.assertNotIn("\x01", body["results"][1]["name"])
        self.assertIsNone(body["results"][1]["pictureUrl"])

    def test_preview_defaults_dedupe_owned_queued_and_writes_nothing(self):
        before = self.batch_files()
        body = self.preview()
        self.assertEqual(self.batch_files(), before)
        self.assertEqual(self.manager.list_jobs(), [])
        self.assertEqual(body["artist"]["name"], "Alpha")
        self.assertEqual(body["releaseCount"], 9)
        by_id = {r["dzId"]: r for r in body["releases"]}
        defaults = {r["dzId"] for r in body["releases"]
                    if r["defaultSelected"]}
        # Albums + EP ticked; single/compilation/live not. The broken
        # EP is ticked by kind but unavailable, so out of the totals.
        self.assertEqual(defaults, {42, 43, 44, 48, 50})
        self.assertEqual(by_id[47]["kind"], "live")
        self.assertEqual(by_id[45]["kind"], "single")
        self.assertEqual(by_id[46]["kind"], "compilation")
        self.assertTrue(by_id[50]["unavailable"])
        self.assertTrue(any("could not be read" in w
                            for w in body["warnings"]))
        self.assertEqual(by_id[42]["alreadyHave"], 1)
        self.assertEqual(by_id[42]["newCount"], 2)
        self.assertEqual(by_id[48]["alreadyQueued"], 1)
        # Same song across editions shares one dedupe key.
        two_keys = {t["key"] for r in body["releases"]
                    for t in r["tracks"] if t["title"] == "Song Two"}
        self.assertEqual(len(two_keys), 1)
        live = by_id[47]["tracks"][0]
        self.assertNotIn(live["key"], two_keys)
        totals = body["defaultTotals"]
        self.assertEqual(totals["songs"], 5)
        self.assertEqual(totals["alreadyHave"], 1)
        self.assertEqual(totals["alreadyQueued"], 1)
        self.assertEqual(totals["duplicates"], 2)
        seconds = 180 + 190 + 170 + 160 + 165
        self.assertEqual(totals["estimatedBytes"], seconds * 16 * 1024)
        self.assertAlmostEqual(totals["estimatedSizeMb"],
                               seconds * 16 * 1024 / 1_000_000, places=1)
        self.assertEqual(body["freeDiskBytes"], self.free_bytes)
        self.assertTrue(body["fitsDisk"])

    def test_preview_disk_too_small(self):
        self.free_bytes = 1000
        body = self.preview()
        self.assertFalse(body["fitsDisk"])
        self.assertEqual(body["freeDiskBytes"], 1000)

    def test_validation_auth_csrf(self):
        self.assertEqual(self.post("/api/artist-search",
                                   {"query": ""}).status_code, 400)
        self.assertEqual(self.post("/api/artist-search",
                                   {"query": "a|b"}).status_code, 400)
        self.assertEqual(self.post("/api/artist-preview",
                                   {"dzId": "7"}).status_code, 400)
        self.assertEqual(self.post("/api/artist-preview",
                                   {"dzId": 999}).status_code, 422)
        self.assertEqual(self.confirm([]).status_code, 400)
        self.assertEqual(self.confirm([42, "x"]).status_code, 400)
        self.assertEqual(self.confirm([12345]).status_code, 422)
        anon = self.app.test_client()
        self.assertEqual(self.post("/api/artist-search",
                                   {"query": "Alpha"},
                                   client=anon).status_code, 401)
        self.assertEqual(self.post("/api/artist-search",
                                   {"query": "Alpha"},
                                   csrf=False).status_code, 403)

    def test_rate_limit(self):
        app = self.make_app(ARTIST_LIMIT=2)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        csrf = client.get("/api/status",
                          base_url=self.base).get_json()["csrfToken"]
        for _ in range(2):
            response = client.post(
                "/api/artist-search", json={"query": "Alpha"},
                base_url=self.base, headers={"X-CSRF-Token": csrf})
            self.assertEqual(response.status_code, 200)
        response = client.post(
            "/api/artist-search", json={"query": "Alpha"},
            base_url=self.base, headers={"X-CSRF-Token": csrf})
        self.assertEqual(response.status_code, 429)

    # -- confirm ---------------------------------------------------------
    def test_confirm_default_selection_one_chunked_job(self):
        response = self.confirm([42, 43, 44, 48])
        self.assertEqual(response.status_code, 201, response.get_json())
        body = response.get_json()
        job = body["job"]
        self.assertEqual(job["kind"], "artist")
        self.assertEqual(job["state"], "queued")
        self.assertEqual(job["totalSongs"], 5)
        self.assertEqual(job["releaseCount"], 4)
        self.assertEqual(job["chunkSize"], 25)
        self.assertEqual(job["batchCount"], 1)
        self.assertEqual(body["counts"]["alreadyHave"], 1)
        self.assertEqual(body["counts"]["alreadyQueued"], 1)
        self.assertEqual(body["counts"]["duplicatesSkipped"], 2)
        rows = self.batch_rows(job["batches"][0])
        self.assertEqual([r["title"] for r in rows],
                         ["Song Two", "Song Three", "Bonus Song",
                          "EP Song", "Fresh Song"])
        self.assertEqual(rows[0]["aa"], "Alpha")
        self.assertEqual(rows[0]["album"], "First")
        self.assertEqual(rows[0]["year"], "2001")
        self.assertEqual(rows[0]["genre"], "Electronic")
        self.assertEqual(rows[0]["dz_album"], 42)

    def test_confirm_single_and_compilation_deduped(self):
        response = self.confirm([46, 45])   # click order ignored
        self.assertEqual(response.status_code, 201, response.get_json())
        job = response.get_json()["job"]
        rows = self.batch_rows(job["batches"][0])
        self.assertEqual([r["title"] for r in rows],
                         ["Song Two", "Single Song", "Song Three",
                          "Comp Song"])

    def test_confirm_nothing_new_and_unavailable_and_disk(self):
        self.assertEqual(self.confirm([49]).status_code, 409)
        self.assertEqual(self.confirm([50]).status_code, 502)
        self.free_bytes = 1000
        response = self.confirm([42])
        self.assertEqual(response.status_code, 409)
        self.assertIn("free disk", response.get_json()["error"])
        self.assertEqual(self.manager.list_jobs(), [])

    def test_confirm_chunks_of_25(self):
        response = self.confirm([90], dz_id=9)
        self.assertEqual(response.status_code, 201, response.get_json())
        job = response.get_json()["job"]
        self.assertEqual(job["totalSongs"], 60)
        self.assertEqual([len(self.batch_rows(b))
                          for b in job["batches"]], [25, 25, 10])

    # -- pause / resume / cancel ---------------------------------------
    def make_big_job(self):
        response = self.confirm([90], dz_id=9)
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()["job"]

    def stored_job(self, job_id):
        return next(j for j in self.manager._jobs if j["id"] == job_id)

    def test_pause_between_batches_then_resume(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        self.runner_hook = lambda j, b: self.manager.pause(job["id"])
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "held")
        self.assertEqual(stored["nextBatch"], 1)
        self.assertEqual(len(self.runner_calls), 1)
        view = self.manager.job_view(stored)
        self.assertEqual(view["completedBatches"], 1)
        self.assertIn("Paused by you", view["note"])
        # Held jobs are not active and the worker does not pick them.
        self.assertEqual(self.manager.active_count(), 0)
        self.assertIsNone(self.manager._next_queued())
        response = self.post("/api/jobs/%s/resume" % job["id"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(stored["state"], "queued")
        self.runner_hook = None
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "done")
        self.assertEqual(stored["nextBatch"], 3)
        # First batch never reran.
        self.assertEqual(self.runner_calls, job["batches"])

    def test_pause_queued_and_cancel_held(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        response = self.post("/api/jobs/%s/pause" % job["id"])
        self.assertEqual(response.get_json()["job"]["state"], "held")
        response = self.post("/api/jobs/%s/cancel" % job["id"])
        self.assertEqual(response.get_json()["job"]["state"],
                         "cancelled")
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "cancelled")
        self.assertEqual(self.runner_calls, [])
        # Cancelled is terminal: no resume, no retry.
        self.assertEqual(self.post("/api/jobs/%s/resume" % job["id"])
                         .status_code, 409)
        self.assertEqual(self.post("/api/jobs/%s/retry" % job["id"])
                         .status_code, 409)

    def test_cancel_between_batches_keeps_downloaded(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        self.runner_hook = lambda j, b: self.manager.cancel(job["id"])
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "cancelled")
        self.assertEqual(stored["nextBatch"], 1)
        self.assertEqual(len(self.runner_calls), 1)
        self.assertIn("already downloaded are kept",
                      self.manager.job_view(stored)["note"])

    def test_control_guards(self):
        self.assertEqual(self.post("/api/jobs/nope/pause").status_code,
                         404)
        job = self.make_big_job()
        self.assertEqual(self.post("/api/jobs/%s/resume" % job["id"])
                         .status_code, 409)
        stored = self.stored_job(job["id"])
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "done")
        self.assertEqual(self.post("/api/jobs/%s/pause" % job["id"])
                         .status_code, 409)
        self.assertEqual(self.post("/api/jobs/%s/cancel" % job["id"])
                         .status_code, 409)

    def test_restart_survival_held_cancelled_and_pending_pause(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        self.runner_hook = lambda j, b: self.manager.pause(job["id"])
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "held")
        # A fresh manager (restart) keeps held + position.
        fresh = JobManager(self.data, self.music,
                           runner=self.fake_runner)
        revived = next(j for j in fresh._jobs if j["id"] == job["id"])
        self.assertEqual(revived["state"], "held")
        self.assertEqual(revived["nextBatch"], 1)
        fresh.resume(job["id"])
        # Simulate a restart mid-batch with a pause already asked:
        # running requeues, then the pause lands before any batch.
        revived["state"] = "running"
        revived["pauseRequested"] = True
        fresh._save()
        fresh2 = JobManager(self.data, self.music,
                            runner=self.fake_runner)
        revived2 = next(j for j in fresh2._jobs if j["id"] == job["id"])
        self.assertEqual(revived2["state"], "queued")
        calls_before = len(self.runner_calls)
        fresh2.run_job(revived2)
        self.assertEqual(revived2["state"], "held")
        self.assertEqual(len(self.runner_calls), calls_before)
        fresh2.cancel(job["id"])
        fresh3 = JobManager(self.data, self.music,
                            runner=self.fake_runner)
        revived3 = next(j for j in fresh3._jobs if j["id"] == job["id"])
        self.assertEqual(revived3["state"], "cancelled")

    def test_exit75_paused_then_retry_same_batch(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        self.runner_code = 75
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "paused")
        self.assertEqual(stored["nextBatch"], 0)
        # Cancelling a YouTube-paused artist job also works.
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 200)
        self.runner_code = 0
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "done")
        self.assertEqual(self.runner_calls,
                         [job["batches"][0]] + job["batches"])

    def test_done_with_errors_retry_reruns_batches(self):
        job = self.make_big_job()
        stored = self.stored_job(job["id"])
        self.manager.run_job(stored)
        self.assertEqual(stored["state"], "done")
        self.assertEqual(stored["nextBatch"], 3)
        with open(os.path.join(self.data, "get_log.jsonl"), "w") as fh:
            fh.write(json.dumps({"batch": job["batches"][0],
                                 "id": "dz1000", "st": "error",
                                 "song": "Big Song 00"}) + "\n")
        view = self.manager.job_view(stored)
        self.assertEqual(view["displayState"], "done_with_errors")
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(stored["nextBatch"], 0)
        self.assertEqual(stored["state"], "queued")


class PaginationTest(unittest.TestCase):
    def test_releases_and_tracks_paginate_by_offset(self):
        calls = []

        class StubJobs:
            batches_dir = "/nonexistent"

            def deezer(self, path):
                calls.append(path)
                parts = urlsplit(path)
                query = parse_qs(parts.query)
                index = int(query.get("index", ["0"])[0])
                limit = int(query.get("limit", ["25"])[0])
                if parts.path == "artist/5/albums":
                    rows = [{"id": 100 + i, "title": "Album %d" % i,
                             "record_type": "album",
                             "release_date": "2000-01-01",
                             "nb_tracks": 1} for i in range(150)]
                    return {"data": rows[index:index + limit],
                            "total": len(rows)}
                if parts.path == "album/100/tracks":
                    rows = [dz_track(2000 + i, "Song %d" % i, 100, i + 1)
                            for i in range(250)]
                    return {"data": rows[index:index + limit],
                            "total": len(rows)}
                return {}

        manager = artist_module.ArtistManager(StubJobs())
        releases, truncated = manager._fetch_releases(5)
        self.assertEqual(len(releases), 150)
        self.assertFalse(truncated)
        tracks = manager._fetch_tracks(releases[0], "Alpha")
        self.assertEqual(len(tracks), 250)
        self.assertTrue(any("index=100" in c for c in calls))
        self.assertTrue(any("index=200" in c for c in calls))


if __name__ == "__main__":
    unittest.main()

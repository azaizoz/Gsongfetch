"""Phase 2 tests: preview, job queue, Downloads data. No network:
the Deezer lookup and the songfetch runner are both faked.
"""
import fcntl
import json
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from werkzeug.security import generate_password_hash

from server.app import create_app
from server.jobs import JobManager


def make_entry(tracks=3, dropped=None, found=True, check=False):
    rows = [{"id": "dz%d" % (100 + i), "dz": 100 + i,
             "title": "Song %d" % (i + 1), "artist": "Artist",
             "aa": "Artist", "album": "Album", "tn": i + 1, "disc": 1,
             "dur": 200, "genre": "", "year": "2001", "dz_album": 42,
             "cover_url": "https://e-cdns-images.dzcdn.net/x.jpg"}
            for i in range(tracks)]
    return {"input": {"artist": "Artist", "album": "Album",
                      "year": "", "genre": ""},
            "found": found, "check": check,
            "matched": {"artist": "Artist", "title": "Album",
                        "cover_url": "https://e-cdns-images.dzcdn.net/x.jpg",
                        "year": "2001", "dz_album": 42} if found else None,
            "tracks": rows if found else [],
            "dropped": dropped or [],
            "size_mb": tracks * 200 * 0.0162}


class JobsTest(unittest.TestCase):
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
        self.entry = make_entry()
        self.runner_calls = []
        self.runner_code = 0
        self.app = create_app({
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "LOOKUP_FN": lambda request: self.entry,
            "JOB_RUNNER": self.fake_runner,
            "START_WORKER": False,
            "POLL_INTERVAL": 0.02,
        })
        self.manager = self.app.extensions["songfetch_jobs"]
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login", json={"password": "correct horse"},
                         base_url=self.base)
        self.csrf = self.client.get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]

    def fake_runner(self, job, batch):
        self.runner_calls.append(batch)
        return self.runner_code

    def post(self, path, body=None, csrf=True):
        headers = {"X-CSRF-Token": self.csrf} if csrf else {}
        return self.client.post(path, json=body or {}, base_url=self.base,
                                headers=headers)

    def create_job(self):
        response = self.post("/api/jobs",
                             {"artist": "Artist", "album": "Album"})
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()["job"]

    # -- preview -------------------------------------------------------
    def test_preview_ok_and_writes_nothing(self):
        response = self.post("/api/preview",
                             {"artist": "Artist", "album": "Album"})
        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertTrue(body["found"])
        self.assertEqual(body["trackCount"], 3)
        self.assertEqual(body["tracks"][0]["title"], "Song 1")
        self.assertGreater(body["estimatedSizeMb"], 0)
        self.assertFalse(os.path.exists(os.path.join(self.data, "batches")))
        self.assertFalse(os.path.exists(
            os.path.join(self.data, "web", "jobs.json")))

    def test_preview_warnings(self):
        self.entry = make_entry(check=True, dropped=[
            {"id": "dz1", "title": "A", "reason": "already queued"},
            {"id": "dz2", "title": "B", "reason": "already owned"},
            {"id": "dz3", "title": "C", "reason": "live / demo / remix"},
        ])
        body = self.post("/api/preview",
                         {"artist": "Artist", "album": "Album"}).get_json()
        self.assertTrue(body["check"])
        self.assertEqual(body["alreadyQueued"], 1)
        self.assertEqual(body["alreadyOwned"], 1)
        text = " ".join(body["warnings"])
        self.assertIn("Different name found", text)
        self.assertIn("already queued", text)
        self.assertIn("already in your library", text)

    def test_preview_not_found(self):
        self.entry = make_entry(found=False)
        response = self.post("/api/preview",
                             {"artist": "X", "album": "Y"})
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.get_json()["found"])

    def test_validation_rejects_bad_input(self):
        for body in ({"artist": "A|B", "album": "Album"},
                     {"artist": "Artist", "album": "Al\nbum"},
                     {"artist": "#Artist", "album": "Album"},
                     {"artist": "Artist", "album": "Album",
                      "genre": "#Rock"},
                     {"artist": "Artist", "album": "Album", "year": "99"},
                     {"artist": "", "album": "Album"},
                     {"album": "Album"}):
            response = self.post("/api/preview", body)
            self.assertEqual(response.status_code, 400, body)
            response = self.post("/api/jobs", body)
            self.assertEqual(response.status_code, 400, body)

    def test_new_endpoints_require_auth_and_csrf(self):
        anon = self.app.test_client()
        self.assertEqual(anon.post("/api/preview", json={},
                                   base_url=self.base).status_code, 401)
        self.assertEqual(anon.get("/api/jobs",
                                  base_url=self.base).status_code, 401)
        self.assertEqual(self.post("/api/preview",
                                   {"artist": "A", "album": "B"},
                                   csrf=False).status_code, 403)
        self.assertEqual(self.post("/api/jobs", {"artist": "A",
                                                 "album": "B"},
                                   csrf=False).status_code, 403)
        self.assertEqual(self.post("/api/jobs/job_x/retry",
                                   csrf=False).status_code, 403)

    # -- job creation ----------------------------------------------------
    def test_create_job_writes_batch_and_state(self):
        job = self.create_job()
        self.assertEqual(job["state"], "queued")
        self.assertEqual(job["batches"], ["01"])
        self.assertEqual(job["progress"]["total"], 3)
        with open(os.path.join(self.data, "batches", "01.jsonl")) as handle:
            rows = [json.loads(line) for line in handle]
        self.assertEqual(len(rows), 3)
        with open(os.path.join(self.data, "web", "jobs.json")) as handle:
            saved = json.load(handle)["jobs"]
        self.assertEqual(saved[0]["id"], job["id"])
        body = self.client.get("/api/jobs", base_url=self.base).get_json()
        self.assertEqual(body["activeJobs"], 1)
        status = self.client.get("/api/status",
                                 base_url=self.base).get_json()
        self.assertTrue(status["queueBusy"])

    def test_create_job_all_queued_409(self):
        self.create_job()
        self.entry = make_entry(tracks=0, dropped=[
            {"id": "dz100", "title": "Song 1", "reason": "already queued"},
            {"id": "dz101", "title": "Song 2", "reason": "already queued"},
        ])
        response = self.post("/api/jobs",
                             {"artist": "Artist", "album": "Album"})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["batches"], ["01"])
        self.assertEqual(len(self.manager.list_jobs()), 1)

    def test_create_job_not_found_422(self):
        self.entry = make_entry(found=False)
        response = self.post("/api/jobs", {"artist": "X", "album": "Y"})
        self.assertEqual(response.status_code, 422)

    # -- worker ----------------------------------------------------------
    def test_worker_fifo_and_done(self):
        first = self.create_job()
        self.entry = make_entry()
        second = self.create_job()
        self.assertEqual(second["batches"], ["02"])
        job = self.manager._next_queued()
        self.assertEqual(job["id"], first["id"])
        self.manager.run_job(job)
        self.assertEqual(self.runner_calls, ["01"])
        view = self.manager.list_jobs()
        states = {j["id"]: j["state"] for j in view}
        self.assertEqual(states[first["id"]], "done")
        self.assertEqual(states[second["id"]], "queued")

    def test_busy_when_manual_run_holds_lock(self):
        job = self.create_job()
        lock_path = os.path.join(self.data, "run.lock")
        handle = open(lock_path, "w+")
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        record = self.manager._next_queued()
        thread = threading.Thread(target=self.manager.run_job,
                                  args=(record,))
        thread.start()
        deadline = time.time() + 5
        while record["state"] != "busy" and time.time() < deadline:
            time.sleep(0.02)
        self.assertEqual(record["state"], "busy")
        self.assertEqual(self.runner_calls, [])
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()
        thread.join(timeout=5)
        self.assertEqual(record["state"], "done")
        self.assertEqual(self.runner_calls, ["01"])
        self.assertEqual(job["batches"], ["01"])

    def test_exit75_paused_then_retry_same_batch(self):
        job = self.create_job()
        self.runner_code = 75
        self.manager.run_job(self.manager._next_queued())
        view = self.manager.list_jobs()[0]
        self.assertEqual(view["state"], "paused")
        self.assertIn("Retry", view["note"])
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 200)
        retried = response.get_json()["job"]
        self.assertEqual(retried["state"], "queued")
        self.assertEqual(retried["batches"], ["01"])
        self.assertEqual(retried["retryCount"], 1)
        self.runner_code = 0
        self.manager.run_job(self.manager._next_queued())
        self.assertEqual(self.runner_calls, ["01", "01"])
        self.assertEqual(self.manager.list_jobs()[0]["state"], "done")

    def test_failure_and_retry_guards(self):
        job = self.create_job()
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.post("/api/jobs/job_nope/retry").status_code,
                         404)
        self.runner_code = 1
        self.manager.run_job(self.manager._next_queued())
        self.assertEqual(self.manager.list_jobs()[0]["state"], "failed")

    def test_done_with_errors_view_and_retry(self):
        job = self.create_job()
        with open(os.path.join(self.data, "get_log.jsonl"), "w") as handle:
            for row in ({"id": "dz100", "batch": "01", "st": "ok",
                         "song": "Artist - Song 1"},
                        {"id": "dz101", "batch": "01", "st": "ok",
                         "song": "Artist - Song 2"},
                        {"id": "dz102", "batch": "01", "st": "error",
                         "song": "Artist - Song 3"}):
                handle.write(json.dumps(row) + "\n")
        self.manager.run_job(self.manager._next_queued())
        view = self.manager.list_jobs()[0]
        self.assertEqual(view["state"], "done")
        self.assertEqual(view["displayState"], "done_with_errors")
        self.assertTrue(view["hasErrors"])
        self.assertEqual(view["errorCount"], 1)
        self.assertEqual((view["progress"]["ok"],
                          view["progress"]["total"],
                          view["progress"]["error"]), (2, 3, 1))
        self.assertIn("Retry", view["note"])
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 200)
        retried = response.get_json()["job"]
        self.assertEqual(retried["state"], "queued")
        self.assertEqual(retried["batches"], ["01"])
        # The rerun fetches the missing song; its ok row supersedes
        # the earlier error, so the job becomes a clean Done.
        with open(os.path.join(self.data, "get_log.jsonl"), "a") as handle:
            handle.write(json.dumps(
                {"id": "dz102", "batch": "01", "st": "ok",
                 "song": "Artist - Song 3"}) + "\n")
        self.manager.run_job(self.manager._next_queued())
        self.assertEqual(self.runner_calls, ["01", "01"])
        view = self.manager.list_jobs()[0]
        self.assertEqual(view["displayState"], "done")
        self.assertFalse(view["hasErrors"])
        self.assertEqual(view["errorCount"], 0)
        self.assertEqual(view["progress"]["ok"], 3)
        # A clean done job still cannot be retried.
        response = self.post("/api/jobs/%s/retry" % job["id"])
        self.assertEqual(response.status_code, 409)

    def test_restart_recovery_requeues(self):
        job = self.create_job()
        path = os.path.join(self.data, "web", "jobs.json")
        with open(path) as handle:
            saved = json.load(handle)
        saved["jobs"][0]["state"] = "running"
        with open(path, "w") as handle:
            json.dump(saved, handle)
        manager = JobManager(self.data, self.music,
                             lookup_fn=lambda r: self.entry,
                             runner=self.fake_runner)
        self.assertEqual(manager.list_jobs()[0]["state"], "queued")
        self.assertEqual(manager.list_jobs()[0]["id"], job["id"])

    # -- progress --------------------------------------------------------
    def test_progress_from_logs(self):
        self.create_job()
        with open(os.path.join(self.data, "get_log.jsonl"), "w") as handle:
            for row in ({"id": "dz100", "batch": "01", "st": "ok",
                         "song": "Artist - Song 1"},
                        {"id": "dz101", "batch": "01", "st": "nomatch",
                         "song": "Artist - Song 2"},
                        {"id": "dz102", "batch": "01", "st": "error",
                         "song": "Artist - Song 3"}):
                handle.write(json.dumps(row) + "\n")
        with open(os.path.join(self.data, "verify.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz100", "batch": "01", "st": "ok"}) + "\n")
        job = self.manager.list_jobs()[0]
        progress = job["progress"]
        self.assertEqual(progress["total"], 3)
        self.assertEqual((progress["ok"], progress["nomatch"],
                          progress["error"], progress["todo"]),
                         (1, 1, 1, 0))
        self.assertEqual(progress["verifiedOk"], 1)
        self.assertEqual(progress["percent"], 67)
        statuses = [t["status"] for t in progress["tracks"]]
        self.assertEqual(statuses, ["done", "nomatch", "error"])
        self.assertEqual(progress["currentSong"], "Artist - Song 3")


if __name__ == "__main__":
    unittest.main()

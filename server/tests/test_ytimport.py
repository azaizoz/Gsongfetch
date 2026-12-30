"""PLAN-V2 Phase 4 tests: import a YouTube playlist.

yt-dlp and Deezer are faked (YTDLP_FN / DEEZER_FN); the run.sh runner
is faked; music, batches and playlists live in temp dirs. No network,
no real music, no account/cookies anywhere.
Run from the repo root:  venv/bin/python -m unittest discover -s server/tests -v
"""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))

from mutagen.id3 import ID3, TALB, TIT2, TPE1, TPE2, TRCK  # noqa: E402
from werkzeug.security import generate_password_hash  # noqa: E402

from server import ytimport  # noqa: E402
from server.app import create_app  # noqa: E402
from server.ytimport import ImportError_, parse_playlist_url  # noqa: E402

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
COVER = "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000.jpg"
LIST_ID = "PLtestPlaylist1234567890abcd"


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


def dz_track(dz, title, artist="Alpha", album="First", album_id=42,
             dur=200, tn=1):
    return {"id": dz, "title": title, "duration": dur,
            "track_position": tn, "disk_number": 1,
            "release_date": "2001-05-06",
            "artist": {"name": artist},
            "album": {"id": album_id, "title": album,
                      "cover_xl": COVER}}


def yt_entry(video, title, artist="Alpha - Topic", duration=201):
    return {"id": video, "title": title, "uploader": artist,
            "duration": duration}


class UrlValidationTest(unittest.TestCase):
    def ok(self, url):
        return parse_playlist_url({"url": url})

    def bad(self, url):
        with self.assertRaises(ImportError_):
            parse_playlist_url({"url": url})

    def test_accepted_hosts_and_shapes(self):
        for url in (
                "https://www.youtube.com/playlist?list=" + LIST_ID,
                "https://youtube.com/playlist?list=" + LIST_ID,
                "https://m.youtube.com/playlist?list=" + LIST_ID,
                "https://music.youtube.com/playlist?list=" + LIST_ID,
                "https://www.youtube.com/watch?v=abcDEF12345&list="
                + LIST_ID,
                "https://youtu.be/abcDEF12345?list=" + LIST_ID,
                "https://music.youtube.com/browse/VL" + LIST_ID,
                # YouTube Music curated playlists are RDCLAK5uy_...,
                # not radio mixes.
                "https://music.youtube.com/playlist"
                "?list=RDCLAK5uy_testPlaylist1234567890abcd",
        ):
            self.assertTrue(self.ok(url).endswith(
                "testPlaylist1234567890abcd"), url)

    def test_rejected(self):
        for url in (
                "",
                "not a link",
                "http://www.youtube.com/playlist?list=" + LIST_ID,
                "https://youtube.com.evil.example/playlist?list="
                + LIST_ID,
                "https://evil-youtube.com/playlist?list=" + LIST_ID,
                "https://www.youtube.com@evil.example/playlist?list="
                + LIST_ID,
                "https://www.youtube.com:8443/playlist?list=" + LIST_ID,
                "https://www.youtube.com/watch?v=abcDEF12345",
                "https://www.youtube.com/playlist?list=WL",
                "https://www.youtube.com/playlist?list=LL",
                "https://www.youtube.com/watch?v=abcDEF12345"
                "&list=RDabcDEF12345",
                "https://www.youtube.com/playlist?list=short",
                "https://www.youtube.com/playlist?list=" + LIST_ID
                + "&list=" + LIST_ID,
                "https://www.youtube.com/playlist?list=PL%2e%2e%2fetc",
                "https://www.youtube.com/feed/subscriptions?list="
                + LIST_ID,
                "javascript:alert(1)",
                "https://youtu.be/?list=" + LIST_ID,
        ):
            self.bad(url)
        self.bad(None)
        with self.assertRaises(ImportError_):
            parse_playlist_url({})
        with self.assertRaises(ImportError_):
            parse_playlist_url({"url": 42})

    def test_ytdlp_argv_is_canonical_no_shell_no_cookies(self):
        fake = mock.Mock(returncode=0, stdout=json.dumps(
            {"title": "Mix", "entries": []}).encode())
        with mock.patch.object(ytimport.subprocess, "run",
                               return_value=fake) as run:
            ytimport.run_ytdlp(LIST_ID)
        argv = run.call_args[0][0]
        self.assertEqual(argv[-1],
                         "https://www.youtube.com/playlist?list="
                         + LIST_ID)
        self.assertIn("--flat-playlist", argv)
        self.assertIn("--playlist-end", argv)
        self.assertFalse(any("cookie" in a for a in argv))
        self.assertNotIn("shell", run.call_args[1])
        self.assertEqual(run.call_args[1]["timeout"],
                         ytimport.YTDLP_TIMEOUT)

    def test_ytdlp_failure_is_friendly(self):
        fake = mock.Mock(returncode=1, stdout=b"",
                         stderr=b"ERROR: Private playlist xyz")
        with mock.patch.object(ytimport.subprocess, "run",
                               return_value=fake):
            with self.assertRaises(ImportError_) as ctx:
                ytimport.run_ytdlp(LIST_ID)
        self.assertNotIn("xyz", ctx.exception.message)
        self.assertIn("public or unlisted", ctx.exception.message)


class ImportApiTest(unittest.TestCase):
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
        # Library: Alpha - Owned Song (200s).
        make_mp3(os.path.join(self.music, "Alpha", "First",
                              "01 Owned Song.mp3"), "Owned Song")
        # Deezer catalogue, keyed by search query substring.
        self.catalogue = [
            dz_track(101, "Owned Song", dur=200),
            dz_track(102, "Matched Song", album="Second", dur=180),
            dz_track(103, "Matched Song", album="Second (Deluxe)",
                     album_id=43, dur=181),
            dz_track(104, "Doubtful Song", dur=240),
            dz_track(105, "Doubtful Song (Live)", dur=201),
            dz_track(106, "Version Song (Live)", dur=200),
        ]
        self.tracks = {row["id"]: row for row in self.catalogue}
        self.yt = {
            "title": "Road Mix",
            "entries": [
                yt_entry("vid00000001", "Owned Song", duration=201),
                yt_entry("vid00000002", "Matched Song (Official Video)",
                         duration=182),
                yt_entry("vid00000003", "Doubtful Song", duration=200),
                yt_entry("vid00000004", "Version Song", duration=200),
                yt_entry("vid00000005", "Missing Song", duration=200),
                yt_entry("vid00000006", "Matched Song", duration=180),
                {"id": None, "title": "[Deleted video]",
                 "duration": None},
            ],
        }
        self.ytdlp_calls = []
        self.app = self.make_app()
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login", json={"password": "correct horse"},
                         base_url=self.base)
        self.csrf = self.client.get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]

    def fake_ytdlp(self, playlist_id):
        self.ytdlp_calls.append(playlist_id)
        return self.yt

    def fake_deezer(self, path):
        if path.startswith("search?"):
            from urllib.parse import parse_qs, unquote
            query = unquote(path.split("q=", 1)[1]).lower()
            rows = [row for row in self.catalogue
                    if row["title"].lower().split(" (")[0] in query]
            return {"data": rows, "total": len(rows)}
        if path.startswith("track/"):
            return self.tracks.get(int(path.split("/")[1]), {})
        if path.startswith("album/"):
            album_id = int(path.split("/")[1])
            for row in self.catalogue:
                if row["album"]["id"] == album_id:
                    return {"id": album_id,
                            "title": row["album"]["title"],
                            "artist": {"name": "Alpha"},
                            "release_date": "2001-05-06",
                            "cover_xl": COVER,
                            "genres": {"data": [{"name": "Electronic"}]}}
            return {}
        return {}

    def make_app(self, **overrides):
        cfg = {
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "DEEZER_FN": self.fake_deezer,
            "YTDLP_FN": self.fake_ytdlp,
            "JOB_RUNNER": lambda job, batch: 0,
            "START_WORKER": False,
            "POLL_INTERVAL": 0.02,
        }
        cfg.update(overrides)
        return create_app(cfg)

    def post(self, path, body=None, csrf=True, client=None):
        headers = {"X-CSRF-Token": self.csrf} if csrf else {}
        return (client or self.client).post(
            path, json=body or {}, base_url=self.base, headers=headers)

    def preview(self, url=None):
        response = self.post("/api/import/preview", {
            "url": url or
            "https://music.youtube.com/playlist?list=" + LIST_ID})
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()

    def batch_files(self):
        folder = os.path.join(self.data, "batches")
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    # -- preview -------------------------------------------------------
    def test_preview_statuses_and_writes_nothing(self):
        body = self.preview()
        self.assertEqual(self.ytdlp_calls, [LIST_ID])
        self.assertEqual(body["name"], "Road Mix")
        self.assertFalse(body["truncated"])
        statuses = [e["status"] for e in body["entries"]]
        self.assertEqual(statuses, ["owned", "matched", "doubtful",
                                    "doubtful", "notfound", "matched",
                                    "notfound"])
        self.assertEqual(body["counts"], {"owned": 1, "matched": 2,
                                          "doubtful": 2, "notfound": 2})
        # Same song on two albums within 2s: one confident match.
        self.assertEqual(body["entries"][1]["match"]["dzId"], 102)
        self.assertEqual(body["entries"][1]["match"]["album"], "Second")
        # Duration off / live-only: doubtful with candidates to pick.
        doubtful = body["entries"][2]
        self.assertEqual(doubtful["reason"], "duration_off")
        self.assertTrue(doubtful["candidates"])
        self.assertEqual(body["entries"][3]["reason"],
                         "version_mismatch")
        self.assertEqual(body["entries"][6]["reason"], "unavailable")
        # Preview writes no playlist, batch or job.
        self.assertFalse(os.path.exists(
            os.path.join(self.data, "web", "playlists.json")))
        self.assertEqual(self.batch_files(), [])
        jobs = self.client.get("/api/jobs", base_url=self.base).get_json()
        self.assertEqual(jobs["jobs"], [])

    def test_preview_rejects_bad_link_and_needs_auth_csrf(self):
        bad = self.post("/api/import/preview",
                        {"url": "https://evil.example/playlist?list="
                                + LIST_ID})
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(self.ytdlp_calls, [])
        no_csrf = self.post("/api/import/preview",
                            {"url": "https://www.youtube.com/playlist"
                                    "?list=" + LIST_ID}, csrf=False)
        self.assertEqual(no_csrf.status_code, 403)
        fresh = self.app.test_client()
        self.assertEqual(
            fresh.post("/api/import/preview", json={},
                       base_url=self.base).status_code, 401)

    def test_preview_sanitizes_untrusted_text(self):
        self.yt = {"title": "  Bad\x00Name\n" + "x" * 300,
                   "entries": [yt_entry(
                       "vid00000009", "Matched\x07 Song\t" + "y" * 300,
                       artist="Alpha\x1b[31m - Topic", duration=180)]}
        body = self.preview()
        self.assertNotIn("\x00", body["name"])
        self.assertLessEqual(len(body["name"]), 80)
        self.assertNotIn("\x07", body["entries"][0]["title"])
        self.assertLessEqual(len(body["entries"][0]["title"]), 200)

    def test_preview_truncates_at_cap(self):
        self.yt = {"title": "Big", "entries": [
            yt_entry("vid%08d" % i, "Owned Song", duration=201)
            for i in range(5)]}
        app = self.make_app(YT_IMPORT_MAX=3)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        csrf = client.get("/api/status",
                          base_url=self.base).get_json()["csrfToken"]
        response = client.post(
            "/api/import/preview",
            json={"url": "https://www.youtube.com/playlist?list="
                         + LIST_ID},
            base_url=self.base, headers={"X-CSRF-Token": csrf})
        body = response.get_json()
        self.assertTrue(body["truncated"])
        self.assertEqual(body["total"], 3)
        self.assertEqual(body["maxEntries"], 3)

    def test_empty_playlist_refused(self):
        self.yt = {"title": "Empty", "entries": []}
        response = self.post("/api/import/preview", {
            "url": "https://www.youtube.com/playlist?list=" + LIST_ID})
        self.assertEqual(response.status_code, 422)

    # -- confirm ---------------------------------------------------------
    def test_confirm_creates_playlist_order_and_one_job(self):
        preview = self.preview()
        # Owned + matched + duplicate matched; doubtful left unticked.
        response = self.post("/api/import/confirm", {
            "previewId": preview["previewId"],
            "selections": [{"index": 0}, {"index": 1}, {"index": 5}],
        })
        self.assertEqual(response.status_code, 201, response.get_json())
        body = response.get_json()
        playlist = body["playlist"]
        self.assertEqual(playlist["name"], "Road Mix")
        entries = playlist["entries"]
        self.assertEqual([e["title"] for e in entries],
                         ["Owned Song", "Matched Song", "Matched Song"])
        self.assertTrue(entries[0]["available"])
        # Unfinished songs keep their place with the predicted key.
        self.assertFalse(entries[1]["available"])
        self.assertEqual(entries[1]["key"], "dz:102")
        self.assertEqual(entries[2]["key"], "dz:102")
        self.assertEqual(body["counts"]["alreadyHave"], 1)
        # Duplicate downloaded once: one batch row, one grouped job.
        self.assertEqual(body["counts"]["downloading"], 1)
        job = body["job"]
        self.assertEqual(job["kind"], "import")
        self.assertEqual(job["album"], "Road Mix")
        self.assertEqual(len(self.batch_files()), 1)
        with open(os.path.join(self.data, "batches",
                               self.batch_files()[0])) as handle:
            rows = [json.loads(line) for line in handle]
        self.assertEqual([r["dz"] for r in rows], [102])
        self.assertEqual(rows[0]["album"], "Second")
        # Preview is one-time.
        again = self.post("/api/import/confirm", {
            "previewId": preview["previewId"],
            "selections": [{"index": 0}]})
        self.assertEqual(again.status_code, 410)

    def test_confirm_doubtful_pick_and_name_suffix(self):
        self.post("/api/playlists", {"name": "Road Mix"})
        preview = self.preview()
        response = self.post("/api/import/confirm", {
            "previewId": preview["previewId"],
            "selections": [{"index": 2, "dzId": 104}],
        })
        self.assertEqual(response.status_code, 201, response.get_json())
        body = response.get_json()
        self.assertEqual(body["playlist"]["name"], "Road Mix (2)")
        self.assertEqual(body["playlist"]["entries"][0]["key"], "dz:104")
        self.assertEqual(body["counts"]["downloading"], 1)

    def test_confirm_validation(self):
        preview = self.preview()
        pid = preview["previewId"]
        for selections in (
                [],
                [{"index": 99}],
                [{"index": 1}, {"index": 1}],
                [{"index": 2}],                    # doubtful, no pick
                [{"index": 2, "dzId": 999}],       # not a candidate
                [{"index": 1, "dzId": 103}],       # not the match
                [{"index": 4}],                    # not found
                [{"index": "1"}],
        ):
            response = self.post("/api/import/confirm", {
                "previewId": pid, "selections": selections})
            self.assertEqual(response.status_code, 400, selections)
        unknown = self.post("/api/import/confirm", {
            "previewId": "imp_nope", "selections": [{"index": 0}]})
        self.assertEqual(unknown.status_code, 410)
        # Failed confirms created nothing; the preview still works.
        self.assertEqual(self.batch_files(), [])
        ok = self.post("/api/import/confirm", {
            "previewId": pid, "selections": [{"index": 0}]})
        self.assertEqual(ok.status_code, 201)
        self.assertIsNone(ok.get_json()["job"])   # owned only

    def test_confirm_already_queued_not_redownloaded(self):
        # Queue Matched Song in an earlier batch first.
        batches = os.path.join(self.data, "batches")
        os.makedirs(batches)
        with open(os.path.join(batches, "01.jsonl"), "w") as handle:
            handle.write(json.dumps({
                "id": "dz102", "dz": 102, "title": "Matched Song",
                "artist": "Alpha", "aa": "Alpha", "album": "Second",
                "tn": 1, "disc": 1, "dur": 180, "genre": "",
                "year": "2001", "dz_album": 42, "cover_url": COVER,
            }) + "\n")
        preview = self.preview()
        self.assertTrue(
            preview["entries"][1]["match"]["alreadyQueued"])
        response = self.post("/api/import/confirm", {
            "previewId": preview["previewId"],
            "selections": [{"index": 1}],
        })
        self.assertEqual(response.status_code, 201, response.get_json())
        body = response.get_json()
        self.assertIsNone(body["job"])
        self.assertEqual(body["counts"]["alreadyQueued"], 1)
        self.assertEqual(body["counts"]["downloading"], 0)
        self.assertEqual(self.batch_files(), ["01.jsonl"])
        # Entry keeps its place and appears when that batch lands.
        self.assertEqual(body["playlist"]["entries"][0]["key"], "dz:102")
        self.assertFalse(body["playlist"]["entries"][0]["available"])

    def test_confirm_renamed_playlist(self):
        preview = self.preview()
        response = self.post("/api/import/confirm", {
            "previewId": preview["previewId"], "name": "  My Mix  ",
            "selections": [{"index": 0}],
        })
        self.assertEqual(response.get_json()["playlist"]["name"],
                         "My Mix")


if __name__ == "__main__":
    unittest.main()

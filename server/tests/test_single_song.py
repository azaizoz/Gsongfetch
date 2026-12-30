"""PLAN-V2 Phase 2 tests: single-song search, preview, job.

Deezer is faked through DEEZER_FN; the run.sh runner is faked; music
and batches live in temp dirs. No network, no real music.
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

import wishlist  # noqa: E402
from server.app import create_app  # noqa: E402

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
COVER = "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000.jpg"


def make_mp3(path, title, artist="Artist", album="Album", seconds=200):
    """Synthetic tagged MP3 of roughly `seconds` (1152 samples/frame)."""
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


def dz_track(dz, title, artist="Artist", album="Real Album", album_id=42,
             dur=200, tn=3, disc=1, cover=COVER):
    return {"id": dz, "title": title, "duration": dur,
            "track_position": tn, "disk_number": disc,
            "release_date": "2001-05-06",
            "artist": {"name": artist},
            "album": {"id": album_id, "title": album,
                      "cover_xl": cover}}


ALBUM = {"id": 42, "title": "Real Album",
         "artist": {"name": "Album Artist"},
         "release_date": "2001-05-06", "cover_xl": COVER,
         "genres": {"data": [{"name": "Electronic"}]}}


class SingleSongTest(unittest.TestCase):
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
        self.search_rows = [
            dz_track(100 + i, "Song %d" % (i + 1), dur=180 + i)
            for i in range(7)]
        self.tracks = {row["id"]: row for row in self.search_rows}
        self.deezer_calls = []
        self.app = self.make_app()
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login", json={"password": "correct horse"},
                         base_url=self.base)
        self.csrf = self.client.get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]

    def fake_deezer(self, path):
        self.deezer_calls.append(path)
        if path.startswith("search?"):
            return {"data": self.search_rows, "total": len(self.search_rows)}
        if path.startswith("track/"):
            return self.tracks.get(int(path.split("/")[1]), {})
        if path.startswith("album/"):
            return ALBUM if int(path.split("/")[1]) == 42 else {}
        return {}

    def make_app(self, **overrides):
        cfg = {
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "DEEZER_FN": self.fake_deezer,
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

    def batch_rows(self, name="01"):
        with open(os.path.join(self.data, "batches", name + ".jsonl")) as h:
            return [json.loads(line) for line in h]

    # -- search ---------------------------------------------------------
    def test_search_shows_at_most_five_matches(self):
        body = self.post("/api/song-search",
                         {"artist": "Artist", "title": "Song"}).get_json()
        self.assertEqual(body["count"], 5)
        self.assertEqual(len(body["results"]), 5)
        first = body["results"][0]
        self.assertEqual(first["dzId"], 100)
        self.assertEqual(first["title"], "Song 1")
        self.assertEqual(first["artist"], "Artist")
        self.assertEqual(first["album"], "Real Album")
        self.assertEqual(first["duration"], 180)
        self.assertEqual(first["coverUrl"], COVER)
        self.assertFalse(first["alreadyOwned"])
        self.assertFalse(first["alreadyQueued"])
        # The query went to Deezer search, bounded to a small fetch.
        self.assertTrue(self.deezer_calls[0].startswith("search?limit=15&q="))
        self.assertIn("Artist%20Song", self.deezer_calls[0])

    def test_search_title_only_and_invalid_rows_skipped(self):
        self.search_rows = [
            {"id": "nope", "title": "Bad"},
            dz_track(200, "Good"),
            dz_track(200, "Good (duplicate id)"),
            dz_track(201, "No duration", dur=0),
            dz_track(202, "Evil cover", cover="https://evil.example/x.jpg"),
            dz_track(203, "Control\x01title"),
        ]
        body = self.post("/api/song-search",
                         {"title": "Good"}).get_json()
        self.assertEqual([r["dzId"] for r in body["results"]],
                         [200, 202, 203])
        self.assertIsNone(body["results"][1]["coverUrl"])
        self.assertNotIn("\x01", body["results"][2]["title"])

    def test_search_validation_and_auth_csrf(self):
        for body in ({"title": "A|B"}, {"title": "A\nB"},
                     {"title": "#Song"}, {"artist": "#A", "title": "S"},
                     {"artist": "A|B", "title": "S"}, {"title": ""},
                     {"artist": "Artist"}, {"title": "x" * 201},
                     {"title": 42}):
            self.assertEqual(self.post("/api/song-search", body).status_code,
                             400, body)
        for body in ({"dzId": "100"}, {"dzId": 0}, {"dzId": -1},
                     {"dzId": True}, {"dzId": 1.5}, {}, {"dzId": None}):
            self.assertEqual(self.post("/api/song-preview", body).status_code,
                             400, body)
            self.assertEqual(self.post("/api/song-jobs", body).status_code,
                             400, body)
        anon = self.app.test_client()
        for path in ("/api/song-search", "/api/song-preview",
                     "/api/song-jobs"):
            self.assertEqual(anon.post(path, json={}, base_url=self.base)
                             .status_code, 401, path)
            self.assertEqual(self.post(path, {"title": "S", "dzId": 100},
                                       csrf=False).status_code, 403, path)

    def test_search_rate_limited(self):
        app = self.make_app(SONG_LIMIT=2)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        csrf = client.get("/api/status", base_url=self.base) \
            .get_json()["csrfToken"]
        headers = {"X-CSRF-Token": csrf}
        for _ in range(2):
            response = client.post("/api/song-search", json={"title": "S"},
                                   base_url=self.base, headers=headers)
            self.assertEqual(response.status_code, 200)
        response = client.post("/api/song-search", json={"title": "S"},
                               base_url=self.base, headers=headers)
        self.assertEqual(response.status_code, 429)

    def test_deezer_failure_is_502_not_a_crash(self):
        def boom(path):
            from server.jobs import JobError
            raise JobError(502, "Deezer lookup failed, try again")
        app = self.make_app(DEEZER_FN=boom)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        csrf = client.get("/api/status", base_url=self.base) \
            .get_json()["csrfToken"]
        response = client.post("/api/song-search", json={"title": "S"},
                               base_url=self.base,
                               headers={"X-CSRF-Token": csrf})
        self.assertEqual(response.status_code, 502)

    # -- owned / queued flags --------------------------------------------
    def seed_owned(self, dz=100, title="Song 1", dur=180):
        path = make_mp3(os.path.join(self.music, "Artist", "Real Album",
                                     "03 Song 1.mp3"), title,
                        album="Real Album", seconds=dur)
        with open(os.path.join(self.data, "added.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz%d" % dz, "batch": "01", "st": "music",
                 "path": path, "when": "2026-01-02 03:04:05"}) + "\n")
        return path

    def test_search_flags_already_owned_by_key(self):
        self.seed_owned()
        body = self.post("/api/song-search",
                         {"title": "Song"}).get_json()
        self.assertTrue(body["results"][0]["alreadyOwned"])
        self.assertEqual(body["results"][0]["ownedAlbum"], "Real Album")
        self.assertFalse(body["results"][1]["alreadyOwned"])

    def test_search_flags_owned_by_identity_and_queued(self):
        # Owned without a known Deezer ID: same artist/title/duration.
        make_mp3(os.path.join(self.music, "Artist", "Other",
                              "01 Song 2.mp3"), "Song 2", seconds=181)
        # Queued in an earlier batch (different Deezer ID, same identity).
        batches = os.path.join(self.data, "batches")
        os.makedirs(batches)
        with open(os.path.join(batches, "01.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz999", "dz": 999, "title": "Song 3",
                 "artist": "Artist", "aa": "Artist", "album": "Real Album",
                 "tn": 3, "disc": 1, "dur": 182, "genre": "",
                 "year": "2001", "dz_album": 42, "cover_url": ""}) + "\n")
        body = self.post("/api/song-search",
                         {"title": "Song"}).get_json()
        by_id = {r["dzId"]: r for r in body["results"]}
        self.assertTrue(by_id[101]["alreadyOwned"])
        self.assertTrue(by_id[102]["alreadyQueued"])
        self.assertFalse(by_id[102]["alreadyOwned"])

    def test_live_version_is_not_owned_or_queued_by_plain(self):
        self.seed_owned()
        self.tracks[300] = dz_track(300, "Song 1 (Live)", dur=180)
        self.search_rows = [self.tracks[300]]
        body = self.post("/api/song-search",
                         {"title": "Song 1 live"}).get_json()
        self.assertFalse(body["results"][0]["alreadyOwned"])
        preview = self.post("/api/song-preview",
                            {"dzId": 300}).get_json()
        self.assertEqual(preview["trackCount"], 1)

    # -- preview + create --------------------------------------------------
    def test_preview_writes_nothing_and_matches_album_shape(self):
        body = self.post("/api/song-preview", {"dzId": 100}).get_json()
        self.assertTrue(body["found"])
        self.assertEqual(body["kind"], "song")
        self.assertEqual(body["title"], "Song 1")
        self.assertEqual(body["artist"], "Artist")
        self.assertEqual(body["albumArtist"], "Album Artist")
        self.assertEqual(body["album"], "Real Album")
        self.assertEqual(body["year"], "2001")
        self.assertEqual(body["genre"], "Electronic")
        self.assertEqual(body["coverUrl"], COVER)
        self.assertEqual(body["trackCount"], 1)
        self.assertEqual(body["tracks"][0]["track"], 3)
        self.assertEqual(body["duration"], 180)
        self.assertGreater(body["estimatedSizeMb"], 0)
        self.assertEqual(body["warnings"], [])
        self.assertFalse(os.path.exists(os.path.join(self.data, "batches")))

    def test_preview_not_found_422_and_id_mismatch(self):
        self.assertEqual(self.post("/api/song-preview",
                                   {"dzId": 424242}).status_code, 422)
        self.tracks[400] = dz_track(401, "Wrong id")
        self.assertEqual(self.post("/api/song-preview",
                                   {"dzId": 400}).status_code, 422)

    def test_create_writes_one_album_format_row_and_song_job(self):
        response = self.post("/api/song-jobs", {"dzId": 100})
        self.assertEqual(response.status_code, 201, response.get_json())
        job = response.get_json()["job"]
        self.assertEqual(job["kind"], "song")
        self.assertEqual(job["title"], "Song 1")
        self.assertEqual(job["artist"], "Artist")
        self.assertEqual(job["album"], "Real Album")
        self.assertEqual(job["matchedArtist"], "Album Artist")
        self.assertEqual(job["state"], "queued")
        self.assertEqual(job["batches"], ["01"])
        self.assertEqual(job["progress"]["total"], 1)
        rows = self.batch_rows()
        self.assertEqual(len(rows), 1)
        # Exactly the wishlist album-row fields, real album name kept.
        self.assertEqual(rows[0], {
            "id": "dz100", "dz": 100, "title": "Song 1",
            "artist": "Artist", "aa": "Album Artist",
            "album": "Real Album", "tn": 3, "disc": 1, "dur": 180,
            "genre": "Electronic", "year": "2001", "dz_album": 42,
            "cover_url": COVER})
        jobs = self.client.get("/api/jobs", base_url=self.base).get_json()
        self.assertEqual(jobs["jobs"][0]["kind"], "song")

    def test_create_owned_and_queued_refused_409(self):
        self.seed_owned()
        preview = self.post("/api/song-preview", {"dzId": 100}).get_json()
        self.assertEqual(preview["trackCount"], 0)
        self.assertEqual(preview["alreadyOwned"], 1)
        self.assertIn("Already in your library", preview["warnings"][0])
        response = self.post("/api/song-jobs", {"dzId": 100})
        self.assertEqual(response.status_code, 409)
        self.assertIn("Already in your library",
                      response.get_json()["error"])
        self.assertFalse(os.path.exists(
            os.path.join(self.data, "batches", "01.jsonl")))

        # Queue Song 2, then asking again is a queued 409 naming the batch.
        self.assertEqual(self.post("/api/song-jobs",
                                   {"dzId": 101}).status_code, 201)
        preview = self.post("/api/song-preview", {"dzId": 101}).get_json()
        self.assertEqual(preview["trackCount"], 0)
        self.assertEqual(preview["alreadyQueued"], 1)
        response = self.post("/api/song-jobs", {"dzId": 101})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.get_json()["batches"], ["01"])
        self.assertEqual(len(self.batch_rows()), 1)

    def test_client_metadata_is_never_trusted(self):
        # Extra client-sent fields are ignored; Deezer data wins.
        response = self.post("/api/song-jobs", {
            "dzId": 100, "title": "Forged", "album": "../../etc",
            "coverUrl": "https://evil.example/x.jpg"})
        self.assertEqual(response.status_code, 201)
        row = self.batch_rows()[0]
        self.assertEqual(row["title"], "Song 1")
        self.assertEqual(row["album"], "Real Album")
        self.assertEqual(row["cover_url"], COVER)

    # -- album later fetches only the missing ------------------------------
    def test_album_later_skips_single_song_already_queued(self):
        self.assertEqual(self.post("/api/song-jobs",
                                   {"dzId": 100}).status_code, 201)
        album_tracks = [
            {"id": 100, "title": "Song 1", "artist": {"name": "Artist"},
             "duration": 180, "track_position": 1, "disk_number": 1},
            {"id": 500, "title": "Other Song",
             "artist": {"name": "Artist"}, "duration": 200,
             "track_position": 2, "disk_number": 1},
            {"id": 501, "title": "Third Song",
             "artist": {"name": "Artist"}, "duration": 210,
             "track_position": 3, "disk_number": 1},
        ]
        album = {"id": 42, "title": "Real Album",
                 "artist": {"name": "Artist"},
                 "release_date": "2001-05-06", "cover_xl": COVER,
                 "nb_tracks": 10}

        def fake_deezer(path):
            if path.startswith("search/album"):
                return {"data": [album]}
            if path.endswith("/tracks?limit=200"):
                return {"data": album_tracks}
            if path.startswith("album/"):
                return album
            return {}

        batches = os.path.join(self.data, "batches")
        with mock.patch.object(wishlist, "deezer", fake_deezer):
            result = wishlist.lookup(
                [("Artist", "Real Album", "", "")], have=set(),
                batches_dir=batches)
        entry = result["albums"][0]
        self.assertEqual([t["title"] for t in entry["tracks"]],
                         ["Other Song", "Third Song"])
        reasons = {d["title"]: d["reason"] for d in entry["dropped"]}
        self.assertEqual(reasons["Song 1"], "already queued")

    def test_album_later_skips_single_song_already_owned(self):
        # Single song downloaded into the library, then the whole album
        # is previewed/queued through the album path: only missing
        # songs are queued (Phase 1 key check).
        self.seed_owned()
        rows = []
        for dz, title, dur in ((100, "Song 1", 180),
                               (500, "Other Song", 200)):
            rows.append({"id": "dz%d" % dz, "dz": dz, "title": title,
                         "artist": "Artist", "aa": "Artist",
                         "album": "Real Album", "tn": 1, "disc": 1,
                         "dur": dur, "genre": "", "year": "2001",
                         "dz_album": 42, "cover_url": COVER})
        entry = {"input": {"artist": "Artist", "album": "Real Album",
                           "year": "", "genre": ""},
                 "found": True, "check": False,
                 "matched": {"artist": "Artist", "title": "Real Album",
                             "cover_url": COVER, "year": "2001",
                             "dz_album": 42},
                 "tracks": rows, "dropped": [],
                 "size_mb": sum(r["dur"] for r in rows) * 0.0162}
        app = self.make_app(LOOKUP_FN=lambda request: entry)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        csrf = client.get("/api/status", base_url=self.base) \
            .get_json()["csrfToken"]
        headers = {"X-CSRF-Token": csrf}
        body = client.post("/api/preview",
                           json={"artist": "Artist",
                                 "album": "Real Album"},
                           base_url=self.base, headers=headers).get_json()
        self.assertEqual([t["title"] for t in body["tracks"]],
                         ["Other Song"])
        self.assertEqual(body["alreadyOwned"], 1)
        response = client.post("/api/jobs",
                               json={"artist": "Artist",
                                     "album": "Real Album"},
                               base_url=self.base, headers=headers)
        self.assertEqual(response.status_code, 201, response.get_json())
        self.assertEqual([r["dz"] for r in self.batch_rows()], [500])


if __name__ == "__main__":
    unittest.main()

"""Phase 3 tests: review listing, reasons join, stream, keep/delete.

Temp data/music copies only; no network. Files are tagged mp3s made
with mutagen, like the Phase 1 tests.
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from mutagen.id3 import ID3, TALB, TCON, TDRC, TIT2, TPE1, TPE2, TPOS, TRCK
from werkzeug.security import generate_password_hash

from server.app import create_app

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
COVER = "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg"


def make_mp3(path, title, artist="Artist", albumartist="Artist",
             album="Album", track="2/9", disc="1/1", year="2001",
             genre="Rock"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * 60)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=albumartist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text=track))
    tags.add(TPOS(encoding=3, text=disc))
    tags.add(TDRC(encoding=3, text=year))
    tags.add(TCON(encoding=3, text=genre))
    tags.save(path)
    return path


def write_jsonl(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row) + "\n")


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def batch_row(song_id="dz2", title="Doubtful Song", track=2, disc=1):
    return {"id": song_id, "dz": 2, "title": title, "artist": "Artist",
            "aa": "Artist", "album": "Album", "tn": track, "disc": disc,
            "dur": 200, "genre": "Rock", "year": "2001", "dz_album": 42,
            "cover_url": COVER}


class ReviewTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "data")
        self.music = os.path.join(self.data, "music")
        self.review_dir = os.path.join(self.data, "review")
        os.makedirs(self.music)
        os.makedirs(self.review_dir)
        self.dist = os.path.join(self.tmp.name, "dist")
        os.makedirs(self.dist)
        with open(os.path.join(self.dist, "index.html"), "w") as handle:
            handle.write("<!doctype html><title>songfetch</title>")
        self.app = create_app({
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "START_WORKER": False,
        })
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login", json={"password": "correct horse"},
                         base_url=self.base)
        self.csrf = self.client.get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]

    # -- seeding -------------------------------------------------------
    def seed_recorded(self, title="Doubtful Song", song_id="dz2",
                      track=2, verify_state="review", err=0.29, off=5):
        """A review file with batch/log/verify/added records, like add."""
        path = make_mp3(os.path.join(self.review_dir, "01",
                                     "%02d %s.mp3" % (track, title)),
                        title, track="%d/9" % track)
        write_jsonl(os.path.join(self.data, "batches", "01.jsonl"),
                    [batch_row(song_id, title, track)])
        write_jsonl(os.path.join(self.data, "get_log.jsonl"), [
            {"id": song_id, "batch": "01", "song": "Artist - " + title,
             "st": "ok", "yt": "vid1", "video": title + " (Official Video)",
             "channel": "Some Channel", "off": off,
             "file": "/gone/incoming.mp3", "when": "2026-12-28 00:00:00"}])
        write_jsonl(os.path.join(self.data, "verify.jsonl"), [
            {"id": song_id, "batch": "01", "song": "Artist - " + title,
             "yt": "vid1", "err": err, "st": verify_state}])
        write_jsonl(os.path.join(self.data, "added.jsonl"), [
            {"id": song_id, "batch": "01", "st": "review", "path": path,
             "when": "2026-12-28 00:01:00"}])
        return path

    def items(self):
        response = self.client.get("/api/review", base_url=self.base)
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()["items"]

    def post(self, item_id, action, csrf=True):
        headers = {"X-CSRF-Token": self.csrf} if csrf else {}
        return self.client.post("/api/review/" + item_id,
                                json={"action": action},
                                base_url=self.base, headers=headers)

    # -- listing ---------------------------------------------------------
    def test_empty_review(self):
        body = self.client.get("/api/review", base_url=self.base).get_json()
        self.assertEqual(body, {"items": [], "count": 0})

    def test_listing_joins_records_and_reasons(self):
        self.seed_recorded()
        items = self.items()
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["id"], "r_01_dz2")
        self.assertEqual(item["title"], "Doubtful Song")
        self.assertEqual(item["artist"], "Artist")
        self.assertEqual(item["album"], "Album")
        self.assertEqual(item["albumArtist"], "Artist")
        self.assertEqual(item["year"], "2001")
        self.assertEqual(item["genre"], "Rock")
        self.assertEqual(item["disc"], 1)
        self.assertEqual(item["track"], 2)
        self.assertGreater(item["duration"], 0)
        self.assertEqual(item["coverUrl"], COVER)
        self.assertEqual(item["streamUrl"], "/api/review/r_01_dz2/stream")
        reasons = item["reasons"]
        self.assertEqual(reasons["soundErr"], 0.29)
        self.assertEqual(reasons["verifyState"], "review")
        self.assertEqual(reasons["videoTitle"],
                         "Doubtful Song (Official Video)")
        self.assertEqual(reasons["channel"], "Some Channel")
        self.assertEqual(reasons["lengthDiffSec"], 5)
        self.assertEqual(reasons["expectedDuration"], 200.0)
        self.assertIn("unsure", reasons["summary"])
        self.assertIn("29%", reasons["summary"])
        self.assertEqual(item["reason"], reasons["summary"])

    def test_listing_bad_and_no_preview_reasons(self):
        self.seed_recorded("Bad Song", "dz3", 3, verify_state="bad",
                           err=0.41, off=0)
        self.seed_recorded("Unchecked Song", "dz4", 4,
                           verify_state="review", err=None, off=0)
        by_title = {item["title"]: item for item in self.items()}
        self.assertIn("strongly disagrees",
                      by_title["Bad Song"]["reasons"]["summary"])
        self.assertIn("No album preview",
                      by_title["Unchecked Song"]["reasons"]["summary"])
        self.assertIsNone(
            by_title["Unchecked Song"]["reasons"]["soundErr"])

    def test_legacy_file_without_added_record_still_listed(self):
        # Batch row exists (match by batch folder + tags), no added/log.
        write_jsonl(os.path.join(self.data, "batches", "01.jsonl"),
                    [batch_row()])
        make_mp3(os.path.join(self.review_dir, "01", "02 Doubtful Song.mp3"),
                 "Doubtful Song")
        items = self.items()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["id"], "r_01_dz2")
        self.assertEqual(items[0]["coverUrl"], COVER)
        self.assertIn("without a check record", items[0]["reason"])

    def test_legacy_unknown_file_listed_by_tags_with_hash_id(self):
        make_mp3(os.path.join(self.review_dir, "07", "01 Mystery.mp3"),
                 "Mystery", artist="Someone", albumartist="Someone",
                 album="Odd Album", track="1/5")
        items = self.items()
        self.assertEqual(len(items), 1)
        self.assertTrue(items[0]["id"].startswith("r_"))
        self.assertEqual(items[0]["title"], "Mystery")
        self.assertEqual(items[0]["artist"], "Someone")
        self.assertIsNone(items[0]["coverUrl"])
        # Stable across scans.
        self.assertEqual(self.items()[0]["id"], items[0]["id"])

    def test_added_record_for_missing_file_not_listed(self):
        write_jsonl(os.path.join(self.data, "added.jsonl"), [
            {"id": "dz9", "batch": "01", "st": "review",
             "path": os.path.join(self.review_dir, "01", "gone.mp3"),
             "when": "2026-12-28 00:01:00"}])
        self.assertEqual(self.items(), [])

    # -- stream ----------------------------------------------------------
    def test_stream_range_and_full(self):
        path = self.seed_recorded()
        size = os.path.getsize(path)
        full = self.client.get("/api/review/r_01_dz2/stream",
                               base_url=self.base)
        self.assertEqual(full.status_code, 200)
        self.assertEqual(len(full.data), size)
        ranged = self.client.get("/api/review/r_01_dz2/stream",
                                 base_url=self.base,
                                 headers={"Range": "bytes=0-99"})
        self.assertEqual(ranged.status_code, 206)
        self.assertEqual(len(ranged.data), 100)
        self.assertIn("bytes 0-99/%d" % size,
                      ranged.headers["Content-Range"])

    def test_stream_unknown_traversal_and_decided_404(self):
        self.seed_recorded()
        for item_id in ("r_nope", "..%2F..%2Fetc%2Fpasswd", "%2e%2e"):
            response = self.client.get(
                "/api/review/%s/stream" % item_id, base_url=self.base)
            self.assertEqual(response.status_code, 404, item_id)
        self.assertEqual(self.post("r_01_dz2", "delete").status_code, 200)
        gone = self.client.get("/api/review/r_01_dz2/stream",
                               base_url=self.base)
        self.assertEqual(gone.status_code, 404)

    # -- keep / delete -----------------------------------------------------
    def test_keep_moves_records_decision_and_added(self):
        path = self.seed_recorded()
        response = self.post("r_01_dz2", "keep")
        self.assertEqual(response.status_code, 200, response.get_json())
        dest = os.path.join(self.music, "Artist", "Album",
                            "02 Doubtful Song.mp3")
        self.assertTrue(os.path.isfile(dest))
        self.assertFalse(os.path.exists(path))
        self.assertEqual(self.items(), [])
        with open(os.path.join(self.data, "web", "review.json")) as handle:
            decisions = json.load(handle)["decisions"]
        self.assertEqual(decisions["r_01_dz2"]["action"], "keep")
        added = read_jsonl(os.path.join(self.data, "added.jsonl"))
        self.assertEqual(added[-1]["st"], "music")
        self.assertEqual(added[-1]["path"], dest)
        self.assertEqual(added[-1]["id"], "dz2")
        self.assertEqual(added[-1]["batch"], "01")
        # It now shows in the library.
        library = self.client.get("/api/library",
                                  base_url=self.base).get_json()
        self.assertEqual(library["albums"][0]["tracks"][0]["title"],
                         "Doubtful Song")

    def test_keep_collision_gets_suffix(self):
        self.seed_recorded()
        existing = make_mp3(os.path.join(
            self.music, "Artist", "Album", "02 Doubtful Song.mp3"),
            "Doubtful Song")
        self.assertEqual(self.post("r_01_dz2", "keep").status_code, 200)
        self.assertTrue(os.path.isfile(existing))
        self.assertTrue(os.path.isfile(os.path.join(
            self.music, "Artist", "Album", "02 Doubtful Song (2).mp3")))

    def test_delete_unlinks_and_records_decision(self):
        path = self.seed_recorded()
        response = self.post("r_01_dz2", "delete")
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertFalse(os.path.exists(path))
        self.assertEqual(self.items(), [])
        with open(os.path.join(self.data, "web", "review.json")) as handle:
            decisions = json.load(handle)["decisions"]
        self.assertEqual(decisions["r_01_dz2"]["action"], "delete")
        # No music added row for a delete.
        added = read_jsonl(os.path.join(self.data, "added.jsonl"))
        self.assertEqual([row["st"] for row in added], ["review"])

    def test_decided_item_excluded_even_if_file_remains(self):
        path = self.seed_recorded()
        self.assertEqual(self.post("r_01_dz2", "keep").status_code, 200)
        # Simulate a copy reappearing at the same review path.
        make_mp3(path, "Doubtful Song")
        self.assertEqual(self.items(), [])
        self.assertEqual(self.post("r_01_dz2", "keep").status_code, 409)
        self.assertEqual(self.post("r_01_dz2", "delete").status_code, 409)
        self.assertTrue(os.path.isfile(path))  # untouched by the 409s

    def test_unknown_and_bad_action(self):
        self.seed_recorded()
        self.assertEqual(self.post("r_nope", "keep").status_code, 404)
        self.assertEqual(self.post("..%2Fsecret", "delete").status_code, 404)
        self.assertEqual(self.post("r_01_dz2", "maybe").status_code, 400)
        self.assertEqual(self.post("r_01_dz2", None).status_code, 400)
        self.assertEqual(len(self.items()), 1)  # nothing decided

    def test_keep_legacy_unknown_uses_tags(self):
        make_mp3(os.path.join(self.review_dir, "07", "01 Mystery.mp3"),
                 "Mystery", artist="Someone", albumartist="Someone",
                 album="Odd Album", track="1/5")
        item_id = self.items()[0]["id"]
        self.assertEqual(self.post(item_id, "keep").status_code, 200)
        self.assertTrue(os.path.isfile(os.path.join(
            self.music, "Someone", "Odd Album", "01 Mystery.mp3")))

    # -- auth / csrf -------------------------------------------------------
    def test_review_requires_auth_and_csrf(self):
        self.seed_recorded()
        anon = self.app.test_client()
        self.assertEqual(anon.get("/api/review",
                                  base_url=self.base).status_code, 401)
        self.assertEqual(anon.get("/api/review/r_01_dz2/stream",
                                  base_url=self.base).status_code, 401)
        self.assertEqual(
            anon.post("/api/review/r_01_dz2", json={"action": "keep"},
                      base_url=self.base).status_code, 401)
        self.assertEqual(self.post("r_01_dz2", "keep",
                                   csrf=False).status_code, 403)
        self.assertEqual(len(self.items()), 1)


if __name__ == "__main__":
    unittest.main()

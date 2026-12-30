"""PLAN-V2 Phase 1 tests: song keys, index, /api/songs, download check.

Temp dirs and synthetic tagged files only; no network, no real music.
Run from the repo root:  venv/bin/python -m unittest discover -s server/tests -v
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from mutagen.id3 import ID3, TALB, TIT2, TPE1, TPE2, TRCK, TSRC
from werkzeug.security import generate_password_hash

from server import songkeys
from server.app import create_app
from server.library import scan_library, scan_songs

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)


def occ(title, artist="Artist", album="Album", duration=200.0, date=1000.0,
        dz=None, isrc=None, path=None, track_id=None):
    return {
        "title": title, "artist": artist, "album": album,
        "albumId": "a_" + album, "trackId": track_id or ("t_" + title),
        "path": path or ("/music/%s/%s.mp3" % (album, title)),
        "duration": duration, "size": 1234, "date": date,
        "dz": dz, "isrc": isrc, "coverUrl": None,
    }


def keys_of(occurrences):
    songs = songkeys.assign_keys(occurrences)
    return songs, [o["songKey"] for o in occurrences]


class IdentityTest(unittest.TestCase):
    def test_feat_formatting_in_title_never_splits(self):
        variants = [
            occ("Song (feat. Guest)", date=1),
            occ("Song feat. Other", album="B", date=2),
            occ("Song [ft. Someone Else]", album="C", date=3),
            occ("Song (Featuring Guest)", album="D", date=4),
            occ("Song", album="E", date=5),
        ]
        songs, keys = keys_of(variants)
        self.assertEqual(len(songs), 1)
        self.assertEqual(len(set(keys)), 1)
        self.assertEqual(songs[0]["occurrences"], 5)

    def test_different_main_artist_never_merges(self):
        songs, keys = keys_of([
            occ("Song", artist="Artist", date=1),
            occ("Song", artist="Other Artist", album="B", date=2),
            occ("Song (feat. Artist)", artist="Other Artist",
                album="C", date=3),
        ])
        self.assertEqual(len(songs), 2)
        self.assertNotEqual(keys[0], keys[1])
        self.assertEqual(keys[1], keys[2])

    def test_versions_stay_different(self):
        songs, keys = keys_of([
            occ("Song", date=1),
            occ("Song (Live)", album="B", date=2),
            occ("Song - Remix", album="C", date=3),
            occ("Song (Remastered 2011)", album="D", date=4),
            occ("Song (Acoustic)", album="E", date=5),
            occ("Song (Instrumental)", album="F", date=6),
        ])
        self.assertEqual(len(songs), 6)
        self.assertEqual(len(set(keys)), 6)
        self.assertIn("live", keys[1])
        self.assertIn("remaster", keys[3])

    def test_same_version_merges_and_case_punct_ignored(self):
        songs, keys = keys_of([
            occ("Song (Live)", date=1),
            occ("SONG - live!", album="B", date=2, duration=201.0),
        ])
        self.assertEqual(len(songs), 1)
        self.assertEqual(keys[0], keys[1])

    def test_duration_tolerance_boundary(self):
        # Exactly +/-2s merges; beyond does not. No bucket boundary:
        # 201.9 vs 202.1 (different rounded buckets) still merges.
        songs, _ = keys_of([occ("Song", duration=200.0, date=1),
                            occ("Song", album="B", duration=202.0, date=2)])
        self.assertEqual(len(songs), 1)
        songs, _ = keys_of([occ("Song", duration=201.9, date=1),
                            occ("Song", album="B", duration=202.1, date=2)])
        self.assertEqual(len(songs), 1)
        songs, keys = keys_of([occ("Song", duration=200.0, date=1),
                               occ("Song", album="B", duration=202.1,
                                   date=2)])
        self.assertEqual(len(songs), 2)
        self.assertNotEqual(keys[0], keys[1])

    def test_ambiguous_match_gets_own_key(self):
        # Two existing clusters at 200s and 204s; a 202s copy is within
        # +/-2s of both, so it must not join either.
        songs, keys = keys_of([
            occ("Song", duration=200.0, date=1),
            occ("Song", album="B", duration=204.0, date=2),
            occ("Song", album="C", duration=202.0, date=3),
        ])
        self.assertEqual(len(songs), 3)
        self.assertEqual(len(set(keys)), 3)

    def test_deezer_id_wins_over_title_variants(self):
        songs, keys = keys_of([
            occ("Song", dz=42, date=1),
            occ("Song (feat. Guest)", album="B", dz=42, date=2,
                duration=210.0),
            occ("Song", album="C", dz=43, date=3),
        ])
        self.assertEqual(keys[0], "dz:42")
        self.assertEqual(keys[1], "dz:42")
        self.assertEqual(keys[2], "dz:43")
        self.assertEqual(len(songs), 2)

    def test_isrc_key_and_merge_into_dz(self):
        songs, keys = keys_of([
            occ("Song", isrc="us-rc1-23-00001", date=1),
            occ("Song", album="B", isrc="USRC12300001", date=2),
        ])
        self.assertEqual(keys, ["isrc:USRC12300001"] * 2)
        self.assertEqual(len(songs), 1)
        # ISRC-only copy joins the Deezer-known copy of the same song.
        songs, keys = keys_of([
            occ("Song", dz=7, date=1),
            occ("Song (feat. Guest)", album="B", isrc="USRC12300001",
                date=2, duration=201.0),
        ])
        self.assertEqual(keys, ["dz:7", "dz:7"])
        self.assertEqual(len(songs), 1)

    def test_norm_copy_joins_dz_song(self):
        songs, keys = keys_of([
            occ("Song", dz=9, date=1),
            occ("Song feat. Guest", album="B", date=2, duration=198.5),
            occ("Song (Live)", album="C", date=3),
        ])
        self.assertEqual(keys[0], keys[1])
        self.assertNotEqual(keys[0], keys[2])
        self.assertEqual(len(songs), 2)

    def test_first_album_and_date_are_earliest(self):
        songs, _ = keys_of([
            occ("Song", album="Later", date=2000.0),
            occ("Song", album="First", date=1000.0),
        ])
        self.assertEqual(len(songs), 1)
        self.assertEqual(songs[0]["album"], "First")
        self.assertTrue(songs[0]["dateAdded"].startswith("1970-01-01T00:16:40"))
        self.assertEqual([a["title"] for a in songs[0]["albums"]],
                         ["First", "Later"])


def make_mp3(path, title, artist="Artist", album="Album", track="1/9",
             isrc=None, frames=40):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * frames)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=artist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text=track))
    if isrc:
        tags.add(TSRC(encoding=3, text=isrc))
    tags.save(path)
    return path


class IndexAndApiTest(unittest.TestCase):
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

    def seed_duplicates(self):
        first = make_mp3(os.path.join(self.music, "Artist", "First",
                                      "01 Song.mp3"), "Song", album="First")
        second = make_mp3(os.path.join(self.music, "Artist", "Second",
                                       "01 Song feat. Guest.mp3"),
                          "Song (feat. Guest)", album="Second")
        live = make_mp3(os.path.join(self.music, "Artist", "Second",
                                     "02 Song (Live).mp3"),
                        "Song (Live)", album="Second", track="2/9")
        # added.jsonl: first copy known by Deezer ID, added earlier.
        with open(os.path.join(self.data, "added.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz555", "batch": "01", "st": "music",
                 "path": first, "when": "2026-01-02 03:04:05"}) + "\n")
            handle.write(json.dumps(
                {"id": "dz556", "batch": "01", "st": "music",
                 "path": second, "when": "2026-02-02 03:04:05"}) + "\n")
        os.makedirs(os.path.join(self.data, "batches"), exist_ok=True)
        with open(os.path.join(self.data, "batches", "01.jsonl"),
                  "w") as handle:
            handle.write(json.dumps({"id": "dz555", "dz": 555,
                                     "title": "Song", "artist": "Artist",
                                     "dur": 1}) + "\n")
        return first, second, live

    def test_scan_dedupes_and_writes_index_without_moving(self):
        first, second, live = self.seed_duplicates()
        # dz555 and dz556 are different Deezer IDs: separate songs even
        # though the titles differ only by the feat clause. The live
        # copy (no ID) stays separate from both.
        songs = scan_songs(self.music, self.data)
        self.assertEqual(len(songs), 3)
        self.assertEqual({s["key"] for s in songs if s["key"].startswith("dz:")},
                         {"dz:555", "dz:556"})
        for path in (first, second, live):
            self.assertTrue(os.path.isfile(path))
        index_path = os.path.join(self.data, "web", "songkeys.json")
        with open(index_path) as handle:
            index = json.load(handle)
        self.assertEqual(set(index["songs"]), {s["key"] for s in songs})
        entry = index["songs"]["dz:555"]
        self.assertEqual(entry["album"], "First")
        self.assertEqual(entry["occurrences"][0]["path"], first)
        # Date added comes from added.jsonl, not the file date.
        song = next(s for s in songs if s["key"] == "dz:555")
        self.assertIn("2026-01-02", song["dateAdded"])
        self.assertGreater(song["size"], 0)

    def test_scan_merges_duplicate_across_albums(self):
        first = make_mp3(os.path.join(self.music, "Artist", "First",
                                      "01 Song.mp3"), "Song", album="First")
        make_mp3(os.path.join(self.music, "Artist", "Second",
                              "01 Song.mp3"), "Song feat. Guest",
                 album="Second")
        make_mp3(os.path.join(self.music, "Artist", "Second",
                              "02 Song (Live).mp3"), "Song (Live)",
                 album="Second", track="2/9")
        with open(os.path.join(self.data, "added.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz555", "batch": "01", "st": "music",
                 "path": first, "when": "2026-01-02 03:04:05"}) + "\n")
        albums, _featured, _index = scan_library(self.music, self.data)
        # Album track lists still show every copy.
        self.assertEqual(sum(len(a["tracks"]) for a in albums), 3)
        songs = scan_songs(self.music, self.data)
        self.assertEqual(len(songs), 2)
        merged = next(s for s in songs if s["key"] == "dz:555")
        self.assertEqual(merged["occurrences"], 2)
        self.assertEqual(merged["album"], "First")
        self.assertEqual([a["title"] for a in merged["albums"]],
                         ["First", "Second"])
        self.assertEqual(len(merged["occurrenceTrackIds"]), 2)
        # songKey is additive in the library track payloads.
        keys = [t["songKey"] for a in albums for t in a["tracks"]]
        self.assertEqual(keys.count("dz:555"), 2)

    def make_app(self, entry):
        app = create_app({
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "LOOKUP_FN": lambda request: entry,
            "JOB_RUNNER": lambda job, batch: 0,
            "START_WORKER": False,
        })
        client = app.test_client()
        base = "https://localhost"
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=base)
        csrf = client.get("/api/status", base_url=base).get_json()["csrfToken"]
        return app, client, base, csrf

    def entry(self, rows):
        return {"input": {"artist": "Artist", "album": "New", "year": "",
                          "genre": ""},
                "found": True, "check": False,
                "matched": {"artist": "Artist", "title": "New",
                            "cover_url": None, "year": "2001",
                            "dz_album": 42},
                "tracks": rows, "dropped": [],
                "size_mb": sum(r["dur"] for r in rows) * 0.0162}

    def row(self, dz, title, dur=1, artist="Artist"):
        # dur=1 matches the synthetic MP3s' real duration (~1.04s).
        return {"id": "dz%d" % dz, "dz": dz, "title": title,
                "artist": artist, "aa": artist, "album": "New", "tn": 1,
                "disc": 1, "dur": dur, "genre": "", "year": "2001",
                "dz_album": 42, "cover_url": ""}

    def test_songs_endpoint_auth_and_dedupe(self):
        self.seed_duplicates()
        _app, client, base, _csrf = self.make_app(self.entry([]))
        anon = _app.test_client()
        self.assertEqual(anon.get("/api/songs", base_url=base).status_code,
                         401)
        body = client.get("/api/songs", base_url=base).get_json()
        self.assertEqual(body["count"], 3)
        song = next(s for s in body["songs"] if s["key"] == "dz:555")
        for field in ("key", "title", "artist", "album", "albumId",
                      "trackId", "duration", "dateAdded", "occurrences",
                      "albums", "size", "streamUrl", "coverUrl",
                      "occurrenceTrackIds"):
            self.assertIn(field, song)
        self.assertNotIn("_occurrences", song)

    def test_preview_and_job_skip_already_owned(self):
        first = make_mp3(os.path.join(self.music, "Artist", "First",
                                      "01 Song.mp3"), "Song", album="First")
        with open(os.path.join(self.data, "added.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz555", "batch": "01", "st": "music",
                 "path": first, "when": "2026-01-02 03:04:05"}) + "\n")
        rows = [
            self.row(555, "Song"),                    # same Deezer ID
            self.row(999, "Song feat. Guest"),        # same song, new ID
            self.row(1000, "Song (Live)"),            # version: keep
            self.row(1001, "Brand New"),              # new: keep
            self.row(1002, "Brand New"),              # intra-request dup
            self.row(1003, "Song", artist="Someone Else"),  # main artist
        ]
        _app, client, base, csrf = self.make_app(self.entry(rows))
        headers = {"X-CSRF-Token": csrf}
        body = client.post("/api/preview",
                           json={"artist": "Artist", "album": "New"},
                           base_url=base, headers=headers).get_json()
        self.assertEqual([t["title"] for t in body["tracks"]],
                         ["Song (Live)", "Brand New", "Song"])
        self.assertEqual(body["alreadyOwned"], 2)
        self.assertEqual(body["alreadyQueued"], 1)
        self.assertIn("already in your library", " ".join(body["warnings"]))

        response = client.post("/api/jobs",
                               json={"artist": "Artist", "album": "New"},
                               base_url=base, headers=headers)
        self.assertEqual(response.status_code, 201, response.get_json())
        with open(os.path.join(self.data, "batches", "01.jsonl")) as handle:
            batch = [json.loads(line) for line in handle]
        self.assertEqual([r["dz"] for r in batch], [1000, 1001, 1003])

    def test_job_all_already_have_refused(self):
        first = make_mp3(os.path.join(self.music, "Artist", "First",
                                      "01 Song.mp3"), "Song", album="First")
        with open(os.path.join(self.data, "added.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz555", "batch": "01", "st": "music",
                 "path": first, "when": "2026-01-02 03:04:05"}) + "\n")
        _app, client, base, csrf = self.make_app(
            self.entry([self.row(555, "Song")]))
        headers = {"X-CSRF-Token": csrf}
        body = client.post("/api/preview",
                           json={"artist": "Artist", "album": "New"},
                           base_url=base, headers=headers).get_json()
        self.assertEqual(body["trackCount"], 0)
        self.assertEqual(body["alreadyOwned"], 1)
        self.assertIn("Every track is already in your library",
                      " ".join(body["warnings"]))
        response = client.post("/api/jobs",
                               json={"artist": "Artist", "album": "New"},
                               base_url=base, headers=headers)
        self.assertEqual(response.status_code, 409)
        self.assertIn("already in your library",
                      response.get_json()["error"])
        self.assertFalse(os.path.exists(
            os.path.join(self.data, "batches", "01.jsonl")))


if __name__ == "__main__":
    unittest.main()

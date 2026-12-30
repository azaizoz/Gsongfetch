"""PLAN-V2 Phase 6 tests: Discover suggestions from YouTube.

yt-dlp search is faked (DISCOVER_SEARCH_FN / injected search_fn);
the one argv test mocks subprocess.run. Music and cache live in
temp dirs. No network, no real music, no account/cookies anywhere.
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

from server import discover  # noqa: E402
from server.app import create_app  # noqa: E402
from server.discover import DiscoverManager  # noqa: E402

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
PL_ID = "PLtestPlaylist1234567890abcd"
OLAK_ID = "OLAK5uy_testAlbum1234567890abcd"
RDCLAK_ID = "RDCLAK5uy_testCurated1234567890ab"


def make_mp3(path, title, artist="Alpha", album="First"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * 10)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=artist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text="1/9"))
    tags.save(path)
    return path


def entry(playlist_id, title="A Playlist", **extra):
    row = {"id": playlist_id, "title": title,
           "url": "https://www.youtube.com/playlist?list="
                  + playlist_id,
           "uploader": "Some Channel", "playlist_count": 12}
    row.update(extra)
    return row


class ValidationTest(unittest.TestCase):
    def test_accepted_id_shapes(self):
        for playlist_id in (PL_ID, OLAK_ID, RDCLAK_ID,
                            "PLD1U-KIEofXw_test1234567890"):
            self.assertTrue(discover.valid_playlist_id(playlist_id),
                            playlist_id)

    def test_rejected_ids(self):
        for playlist_id in (
                "RDtestRadio1234567890abcd",     # radio/mix
                "WL", "LL",                       # account lists
                "abcDEF12345",                    # a video id
                "PLshort",                        # too short
                "PLtest/playlist1234567890",      # path trick
                "PLtest playlist1234567890",      # space
                "PLtest%2e%2e1234567890abcd",
                "", None, 42, ["PLtestPlaylist1234567890abcd"]):
            self.assertFalse(discover.valid_playlist_id(playlist_id),
                             repr(playlist_id))

    def test_top_artists_order_cap_and_skips(self):
        songs = ([{"artist": "Beta"}] * 2
                 + [{"artist": "alpha"}] * 3
                 + [{"artist": "Alpha"}]
                 + [{"artist": "Unknown Artist"}] * 9
                 + [{"artist": "Various Artists"}] * 9
                 + [{"artist": "  "}, {"artist": None}, "junk", {}]
                 + [{"artist": "Artist %d" % i} for i in range(10)])
        artists = discover.top_artists(songs)
        self.assertEqual(artists[:2], ["alpha", "Beta"])
        self.assertEqual(len(artists), discover.MAX_ARTISTS)
        self.assertNotIn("Unknown Artist", artists)

    def test_artist_sanitised_and_bounded(self):
        self.assertEqual(discover.sanitize_artist("  A\x01rtist\n"),
                         "A rtist")
        self.assertLessEqual(
            len(discover.sanitize_artist("x" * 500)),
            discover.MAX_ARTIST)
        self.assertEqual(discover.sanitize_artist("Various"), "")

    def test_search_url_encodes_artist(self):
        url = discover.search_url("A & B ?list=WL")
        self.assertTrue(url.startswith(
            "https://www.youtube.com/results?search_query="))
        self.assertIn("sp=EgIQAw%3D%3D", url)
        self.assertNotIn("&list=WL", url.split("&sp=")[0])

    def test_parse_entries_filters_and_dedupes(self):
        seen = set()
        raw = [
            entry(PL_ID, "Good One"),
            entry(PL_ID, "Duplicate"),
            entry("RDtestRadio1234567890abcd", "Radio mix"),
            entry("abcDEF12345", "A video, not a playlist"),
            entry(OLAK_ID, "Bad\x07title"),
            entry(RDCLAK_ID, "x" * 201),
            {"id": None, "title": "No id"},
            "junk",
            {"title": "From URL only",
             "url": "https://music.youtube.com/playlist?list="
                    + OLAK_ID},
            {"title": "Evil URL",
             "url": "https://youtube.com.evil.example/playlist?list="
                    + RDCLAK_ID},
        ]
        got = discover.parse_entries("Alpha", raw, seen)
        self.assertEqual([g["playlistId"] for g in got],
                         [PL_ID, OLAK_ID])
        self.assertEqual(got[0]["url"],
                         "https://www.youtube.com/playlist?list="
                         + PL_ID)
        self.assertEqual(got[0]["count"], 12)
        self.assertEqual(got[0]["artist"], "Alpha")
        # A second artist cannot re-suggest the same playlist.
        again = discover.parse_entries(
            "Beta", [entry(PL_ID, "Good One")], seen)
        self.assertEqual(again, [])

    def test_parse_entries_caps_per_artist(self):
        raw = [entry("PLtestPlaylist%012d" % i, "Mix %d" % i)
               for i in range(20)]
        got = discover.parse_entries("Alpha", raw)
        self.assertEqual(len(got), discover.PER_ARTIST)

    def test_ytdlp_argv_no_shell_no_cookies_bounded(self):
        fake = mock.Mock(
            returncode=0,
            stdout=json.dumps({"entries": [entry(PL_ID)]}).encode())
        with mock.patch.object(discover.subprocess, "run",
                               return_value=fake) as run:
            entries = discover.run_search("Alpha & Beta")
        argv = run.call_args[0][0]
        self.assertIsInstance(argv, list)
        self.assertNotIn("shell", run.call_args[1])
        self.assertIn("--flat-playlist", argv)
        self.assertIn("--playlist-end", argv)
        self.assertFalse(any("cookie" in a for a in argv))
        self.assertTrue(argv[-1].startswith(
            "https://www.youtube.com/results?search_query="))
        self.assertIn("Alpha+%26+Beta", argv[-1])
        self.assertEqual(run.call_args[1]["timeout"],
                         discover.YTDLP_TIMEOUT)
        self.assertEqual(len(entries), 1)

    def test_run_search_failures_raise(self):
        for fake in (mock.Mock(returncode=1, stdout=b""),
                     mock.Mock(returncode=0, stdout=b"not json"),
                     mock.Mock(returncode=0,
                               stdout=b'{"entries": {}}')):
            with mock.patch.object(discover.subprocess, "run",
                                   return_value=fake):
                with self.assertRaises(discover.DiscoverError):
                    discover.run_search("Alpha")
        import subprocess as sp
        with mock.patch.object(
                discover.subprocess, "run",
                side_effect=sp.TimeoutExpired("yt-dlp", 30)):
            with self.assertRaises(discover.DiscoverError):
                discover.run_search("Alpha")


class ManagerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "data")
        self.music = os.path.join(self.data, "music")
        os.makedirs(self.music)
        self.now = [1_700_000_000.0]
        self.calls = []
        self.fail = False
        self.songs = [{"artist": "Alpha"}, {"artist": "Alpha"},
                      {"artist": "Beta"}]

    def search(self, artist):
        self.calls.append(artist)
        if self.fail:
            raise discover.DiscoverError("down")
        return [entry(PL_ID if artist == "Alpha" else OLAK_ID,
                      artist + " Mix")]

    def manager(self, **kw):
        return DiscoverManager(
            self.data, self.music, search_fn=self.search,
            songs_fn=lambda: self.songs,
            now_fn=lambda: self.now[0], **kw)

    def cache_path(self):
        return os.path.join(self.data, "web", "discover.json")

    def test_fetch_groups_cache_and_ttl(self):
        mgr = self.manager()
        view = mgr.discover()
        self.assertTrue(view["available"])
        self.assertFalse(view["stale"])
        self.assertEqual(view["artists"], ["Alpha", "Beta"])
        self.assertEqual(view["total"], 2)
        self.assertEqual(sorted(self.calls), ["Alpha", "Beta"])
        # Cache written atomically: valid JSON, no tmp left behind.
        with open(self.cache_path(), encoding="utf8") as handle:
            cached = json.load(handle)
        self.assertEqual(cached["fetchedAt"], self.now[0])
        self.assertFalse(os.path.exists(self.cache_path() + ".tmp"))
        # Fresh cache: no new search.
        self.calls.clear()
        view = mgr.discover()
        self.assertEqual(self.calls, [])
        self.assertEqual(view["total"], 2)
        # Past the TTL it refetches.
        self.now[0] += discover.CACHE_TTL + 1
        mgr.discover()
        self.assertEqual(sorted(self.calls), ["Alpha", "Beta"])

    def test_refresh_forces_refetch(self):
        mgr = self.manager()
        mgr.discover()
        self.calls.clear()
        mgr.discover(refresh=True)
        self.assertEqual(sorted(self.calls), ["Alpha", "Beta"])

    def test_stale_cache_served_labelled_on_failure(self):
        mgr = self.manager()
        mgr.discover()
        self.fail = True
        view = mgr.discover(refresh=True)
        self.assertTrue(view["available"])
        self.assertTrue(view["stale"])
        self.assertEqual(view["total"], 2)

    def test_unavailable_without_cache_never_raises(self):
        self.fail = True
        view = self.manager().discover()
        self.assertFalse(view["available"])
        self.assertEqual(view["reason"], "unavailable")
        self.assertEqual(view["groups"], [])
        self.assertEqual(view["total"], 0)

    def test_partial_failure_still_serves_and_caches(self):
        def flaky(artist):
            if artist == "Beta":
                raise discover.DiscoverError("down")
            return [entry(PL_ID, "Alpha Mix")]
        mgr = DiscoverManager(
            self.data, self.music, search_fn=flaky,
            songs_fn=lambda: self.songs, now_fn=lambda: self.now[0])
        view = mgr.discover()
        self.assertTrue(view["available"])
        self.assertEqual(view["artists"], ["Alpha"])
        self.assertTrue(os.path.exists(self.cache_path()))

    def test_empty_library_is_honest_empty(self):
        self.songs = []
        view = self.manager().discover()
        self.assertFalse(view["available"])
        self.assertEqual(view["reason"], "no_artists")
        self.assertEqual(self.calls, [])

    def test_corrupt_cache_ignored_and_revalidated(self):
        os.makedirs(os.path.dirname(self.cache_path()))
        with open(self.cache_path(), "w") as handle:
            handle.write("{not json")
        view = self.manager().discover()
        self.assertEqual(view["total"], 2)
        # A tampered cache: bad IDs dropped, URLs rebuilt, titles
        # with control characters dropped.
        payload = {"version": 1, "fetchedAt": self.now[0],
                   "groups": [{"artist": "Alpha", "suggestions": [
                       {"playlistId": "RDtestRadio1234567890abcd",
                        "title": "Radio", "url": "https://evil/"},
                       {"playlistId": PL_ID, "title": "Good",
                        "url": "https://evil.example/x"},
                       {"playlistId": OLAK_ID, "title": "Bad\x07"},
                   ]}]}
        with open(self.cache_path(), "w") as handle:
            json.dump(payload, handle)
        self.calls.clear()
        view = self.manager().discover()
        self.assertEqual(self.calls, [])      # fresh cache served
        self.assertEqual(view["total"], 1)
        only = view["groups"][0]["suggestions"][0]
        self.assertEqual(only["url"],
                         "https://www.youtube.com/playlist?list="
                         + PL_ID)

    def test_total_cap_across_artists(self):
        self.songs = [{"artist": "Artist %d" % i} for i in range(6)]

        def many(artist):
            base = artist.replace(" ", "")
            return [entry("PL%sPlaylist%08d" % (base, i),
                          "%s Mix %d" % (artist, i))
                    for i in range(6)]
        mgr = DiscoverManager(
            self.data, self.music, search_fn=many,
            songs_fn=lambda: self.songs, now_fn=lambda: self.now[0])
        view = mgr.discover()
        self.assertEqual(view["total"], discover.MAX_TOTAL)
        # Fair share: every artist appears, none starves the rest.
        self.assertEqual(len(view["groups"]), 6)
        self.assertTrue(all(
            len(g["suggestions"]) == 4 for g in view["groups"]))


class DiscoverApiTest(unittest.TestCase):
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
                              "01 One.mp3"), "One")
        make_mp3(os.path.join(self.music, "Alpha", "First",
                              "02 Two.mp3"), "Two")
        make_mp3(os.path.join(self.music, "Beta", "Second",
                              "01 Three.mp3"), "Three", artist="Beta",
                 album="Second")
        self.calls = []
        self.fail = False
        self.app = self.make_app()
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.client.post("/api/login",
                         json={"password": "correct horse"},
                         base_url=self.base)

    def fake_search(self, artist):
        self.calls.append(artist)
        if self.fail:
            raise discover.DiscoverError("down")
        return [entry(PL_ID if artist == "Alpha" else OLAK_ID,
                      artist + " Mix")]

    def make_app(self, **overrides):
        cfg = {
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "DISCOVER_SEARCH_FN": self.fake_search,
            "JOB_RUNNER": lambda job, batch: 0,
            "START_WORKER": False,
            "POLL_INTERVAL": 0.02,
        }
        cfg.update(overrides)
        return create_app(cfg)

    def get(self, path, client=None):
        return (client or self.client).get(path, base_url=self.base)

    def test_discover_needs_auth_and_serves_groups(self):
        anon = self.app.test_client()
        self.assertEqual(self.get("/api/discover", anon).status_code,
                         401)
        response = self.get("/api/discover")
        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertTrue(body["available"])
        self.assertEqual(body["artists"], ["Alpha", "Beta"])
        self.assertEqual(body["total"], 2)
        suggestion = body["groups"][0]["suggestions"][0]
        self.assertEqual(suggestion["playlistId"], PL_ID)
        # Cache landed in the temp data dir, not the real one.
        self.assertTrue(os.path.exists(
            os.path.join(self.data, "web", "discover.json")))
        # Second load is cached: no new searches.
        self.calls.clear()
        self.get("/api/discover")
        self.assertEqual(self.calls, [])
        # Refresh forces a refetch.
        self.get("/api/discover?refresh=1")
        self.assertEqual(sorted(self.calls), ["Alpha", "Beta"])

    def test_discover_failure_is_empty_not_broken(self):
        self.fail = True
        response = self.get("/api/discover")
        self.assertEqual(response.status_code, 200)
        body = response.get_json()
        self.assertFalse(body["available"])
        self.assertEqual(body["groups"], [])
        # The rest of the app keeps working.
        self.assertEqual(self.get("/api/library").status_code, 200)

    def test_discover_rate_limited(self):
        app = self.make_app(DISCOVER_LIMIT=2,
                            DISCOVER_REFRESH_LIMIT=1)
        client = app.test_client()
        client.post("/api/login", json={"password": "correct horse"},
                    base_url=self.base)
        self.assertEqual(self.get("/api/discover?refresh=1",
                                  client).status_code, 200)
        self.assertEqual(self.get("/api/discover?refresh=1",
                                  client).status_code, 429)
        # Plain cached loads have their own, larger bucket.
        self.assertEqual(self.get("/api/discover",
                                  client).status_code, 200)
        self.assertEqual(self.get("/api/discover",
                                  client).status_code, 200)
        self.assertEqual(self.get("/api/discover",
                                  client).status_code, 429)


if __name__ == "__main__":
    unittest.main()

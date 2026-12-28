"""wishlist.lookup() refactor tests: CLI equivalence, no network.

deezer() is mocked; batches go to a temp dir.
Run from the repo root:  venv/bin/python -m unittest discover -s server/tests -v
"""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tools"))

import wishlist  # noqa: E402


def track(tid, title, artist="Portishead", dur=300, tn=1, disc=1):
    return {"id": tid, "title": title, "artist": {"name": artist},
            "duration": dur, "track_position": tn, "disk_number": disc}


def fake_deezer(albums):
    """albums: {(artist, album): (album_dict, [tracks])} keyed by search."""
    def deezer(path):
        if path.startswith("search/album"):
            return {"data": [dict(al, nb_tracks=len(tr))
                             for al, tr in albums.values()]}
        if path.startswith("album/") and path.endswith("/tracks?limit=200"):
            album_id = int(path.split("/")[1])
            for al, tr in albums.values():
                if al["id"] == album_id:
                    return {"data": tr}
            return {"data": []}
        if path.startswith("album/"):
            album_id = int(path.split("/")[1])
            for al, _tr in albums.values():
                if al["id"] == album_id:
                    return al
            return {}
        return {}
    return deezer


DUMMY = ({"id": 10, "title": "Dummy",
          "artist": {"name": "Portishead"},
          "release_date": "1994-08-22", "cover_xl": "https://x/cover.jpg"},
         [track(1, "Mysterons", tn=1), track(2, "Sour Times", tn=2),
          track(3, "Glory Box (Live)", tn=3),
          track(4, "Short", dur=10, tn=4)])


class WishlistTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.batches = os.path.join(self.tmp.name, "batches")
        os.makedirs(self.batches)

    def lookup(self, lines, albums=None, **kw):
        albums = albums if albums is not None else {("p", "d"): DUMMY}
        with mock.patch.object(wishlist, "deezer", fake_deezer(albums)):
            return wishlist.lookup(lines, batches_dir=self.batches, **kw)

    def run_cli(self, argv, albums=None):
        albums = albums if albums is not None else {("p", "d"): DUMMY}
        out = io.StringIO()
        with mock.patch.object(wishlist, "deezer", fake_deezer(albums)), \
                mock.patch.object(wishlist, "BATCHES", self.batches), \
                mock.patch.object(sys, "argv", argv), \
                redirect_stdout(out):
            wishlist.main()
        return out.getvalue()

    def write_list(self, text):
        path = os.path.join(self.tmp.name, "albums.txt")
        with open(path, "w", encoding="utf8") as handle:
            handle.write(text)
        return path

    def test_lookup_structured(self):
        result = self.lookup([("Portishead", "Dummy", "", "Trip Hop")])
        entry = result["albums"][0]
        self.assertTrue(entry["found"])
        self.assertFalse(entry["check"])
        self.assertEqual(entry["matched"]["title"], "Dummy")
        self.assertEqual(entry["matched"]["year"], "1994")
        self.assertEqual([t["title"] for t in entry["tracks"]],
                         ["Mysterons", "Sour Times"])
        row = entry["tracks"][0]
        self.assertEqual(row["id"], "dz1")
        self.assertEqual(row["aa"], "Portishead")
        self.assertEqual(row["year"], "1994")
        self.assertEqual(row["genre"], "Trip Hop")
        self.assertEqual(row["cover_url"], "https://x/cover.jpg")
        reasons = {d["title"]: d["reason"] for d in entry["dropped"]}
        self.assertEqual(reasons["Glory Box (Live)"], "live / demo / remix")
        self.assertEqual(reasons["Short"], "odd length")
        self.assertAlmostEqual(entry["size_mb"], 600 * 0.0162)

    def test_lookup_check_and_not_found(self):
        renamed = (dict(DUMMY[0], title="Dummy (Remastered)"), DUMMY[1])
        result = self.lookup([("Portishead", "Dummy", "", "")],
                             albums={("p", "d"): renamed})
        self.assertTrue(result["albums"][0]["check"])
        result = self.lookup([("Nobody", "Nothing", "", "")], albums={})
        entry = result["albums"][0]
        self.assertFalse(entry["found"])
        self.assertEqual(entry["tracks"], [])

    def test_lookup_already_queued_and_owned(self):
        with open(os.path.join(self.batches, "01.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz1", "title": "Mysterons",
                 "artist": "Portishead"}) + "\n")
        have = {(wishlist.ak("Portishead"), wishlist.bare("Sour Times"))}
        result = self.lookup([("Portishead", "Dummy", "", "")], have=have)
        entry = result["albums"][0]
        self.assertEqual(entry["tracks"], [])
        reasons = {d["title"]: d["reason"] for d in entry["dropped"]}
        self.assertEqual(reasons["Mysterons"], "already queued")
        self.assertEqual(reasons["Sour Times"], "already owned")

    def test_cli_dry_run_output(self):
        path = self.write_list("# comment\nPortishead|Dummy|1994|Trip Hop\n"
                               "Nobody|Nothing\n")
        output = self.run_cli(["wishlist.py", path])
        self.assertIn("NOT FOUND  Nobody - Nothing", output)
        self.assertIn("2 songs from 1 albums, about 10 MB | left out: "
                      "{'live / demo / remix': 1, 'odd length': 1}", output)
        self.assertIn("batch 01 (dry run, add --go)", output)
        self.assertEqual(os.listdir(self.batches), [])

    def test_cli_check_line(self):
        renamed = (dict(DUMMY[0], title="Dummy (Remastered)"), DUMMY[1])
        path = self.write_list("Portishead|Dummy\n")
        output = self.run_cli(["wishlist.py", path],
                              albums={("p", "d"): renamed})
        self.assertIn("CHECK      Portishead - Dummy <- Portishead - "
                      "Dummy (Remastered)", output)

    def test_cli_go_writes_next_batch(self):
        with open(os.path.join(self.batches, "01.jsonl"), "w") as handle:
            handle.write(json.dumps(
                {"id": "dz99", "title": "Other", "artist": "X"}) + "\n")
        path = self.write_list("Portishead|Dummy\n")
        output = self.run_cli(["wishlist.py", path, "--go"])
        self.assertIn("batch 02 written", output)
        with open(os.path.join(self.batches, "02.jsonl")) as handle:
            rows = [json.loads(line) for line in handle]
        self.assertEqual([r["title"] for r in rows],
                         ["Mysterons", "Sour Times"])
        self.assertEqual(rows[0]["dz_album"], 10)

    def test_write_batches_splits(self):
        rows = [{"id": "dz%d" % i, "title": "T%d" % i, "artist": "A"}
                for i in range(5)]
        names = wishlist.write_batches(rows, size=2,
                                       batches_dir=self.batches)
        self.assertEqual(names, ["01", "02", "03"])
        with open(os.path.join(self.batches, "03.jsonl")) as handle:
            self.assertEqual(len(handle.readlines()), 1)


if __name__ == "__main__":
    unittest.main()

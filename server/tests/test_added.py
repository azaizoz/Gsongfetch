"""tools/get.py `add` records final paths in data/added.jsonl.

Synthetic batch/log/verify/incoming in a temp data folder, run as a
subprocess exactly like the CLI. No network, nothing downloaded.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))


def write_jsonl(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row) + "\n")


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


class AddedRecordingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "data")
        self.music = os.path.join(self.data, "music")
        self.incoming = os.path.join(self.data, "incoming", "01")
        os.makedirs(self.incoming)
        rows = []
        logs = []
        verify = []
        for index, (song_id, title, state) in enumerate([
                ("dz1", "Good Song", "ok"),
                ("dz2", "Doubtful Song", "review"),
                ("dz3", "Bad Song", "bad")], start=1):
            rows.append({"id": song_id, "dz": index, "title": title,
                         "artist": "Artist", "aa": "Artist",
                         "album": "Album", "tn": index, "disc": 1,
                         "dur": 200, "genre": "", "year": "2001",
                         "dz_album": 42, "cover_url": ""})
            source = os.path.join(self.incoming, "video%d.m4a" % index)
            with open(source, "wb") as handle:
                handle.write(b"fake-audio-%d" % index)
            logs.append({"id": song_id, "batch": "01",
                         "song": "Artist - " + title, "st": "ok",
                         "yt": "video%d" % index, "video": title,
                         "channel": "Artist", "off": 1, "file": source,
                         "when": "2026-12-28 00:00:00"})
            verify.append({"id": song_id, "batch": "01",
                           "song": "Artist - " + title,
                           "yt": "video%d" % index, "err": 0.3,
                           "st": state})
        write_jsonl(os.path.join(self.data, "batches", "01.jsonl"), rows)
        write_jsonl(os.path.join(self.data, "get_log.jsonl"), logs)
        write_jsonl(os.path.join(self.data, "verify.jsonl"), verify)

    def run_add(self):
        env = dict(os.environ, SONGFETCH_DATA=self.data,
                   SONGFETCH_MUSIC=self.music)
        return subprocess.run(
            [sys.executable, os.path.join(ROOT, "tools", "get.py"),
             "add", "01"],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)

    def test_add_moves_and_records_final_paths(self):
        result = self.run_add()
        self.assertEqual(result.returncode, 0, result.stderr)
        # stdout is unchanged from before added.jsonl existed.
        self.assertEqual(
            result.stdout,
            "batch 01: 1 songs to %s, 2 to %s\n"
            % (self.music, os.path.join(self.data, "review")))
        good = os.path.join(self.music, "Artist", "Album",
                            "01 Good Song.m4a")
        doubtful = os.path.join(self.data, "review", "01",
                                "02 Doubtful Song.m4a")
        bad = os.path.join(self.data, "review", "01", "03 Bad Song.m4a")
        for path in (good, doubtful, bad):
            self.assertTrue(os.path.isfile(path), path)
        added = read_jsonl(os.path.join(self.data, "added.jsonl"))
        self.assertEqual(
            [(row["id"], row["batch"], row["st"], row["path"])
             for row in added],
            [("dz1", "01", "music", good),
             ("dz2", "01", "review", doubtful),
             ("dz3", "01", "review", bad)])
        for row in added:
            self.assertTrue(row["when"])

    def test_add_rerun_moves_nothing_and_records_no_duplicates(self):
        first = self.run_add()
        self.assertEqual(first.returncode, 0, first.stderr)
        added_path = os.path.join(self.data, "added.jsonl")
        before = read_jsonl(added_path)
        second = self.run_add()
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(
            second.stdout,
            "batch 01: 0 songs to %s, 0 to %s\n"
            % (self.music, os.path.join(self.data, "review")))
        self.assertEqual(read_jsonl(added_path), before)
        # No collision-suffixed copies appeared either.
        album_dir = os.path.join(self.music, "Artist", "Album")
        self.assertEqual(os.listdir(album_dir), ["01 Good Song.m4a"])


if __name__ == "__main__":
    unittest.main()

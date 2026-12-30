"""PLAN-V2 Phase 3 playlist + player-settings tests.

Temp dirs and tagged files only; no network, no real music. Playlists
store song keys, never file copies; unresolved entries keep their
place (Phase 4 unfinished songs); deleting a playlist deletes no
music; settings persist server-side in data/web/playlists.json.
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from mutagen.id3 import ID3, TALB, TIT2, TPE1, TPE2, TRCK
from werkzeug.security import generate_password_hash

from server.app import create_app

FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)


def make_mp3(path, title, artist="Portishead", album="Dummy", track="1/11"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * 40)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=artist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text=track))
    tags.save(path)
    return path


class PlaylistTest(unittest.TestCase):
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
        self.app = self.make_app()
        self.client = self.app.test_client()
        self.base = "https://localhost"
        self.login()

    def make_app(self):
        return create_app({
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
            "START_WORKER": False,
        })

    def login(self, client=None):
        (client or self.client).post(
            "/api/login", json={"password": "correct horse"},
            base_url=self.base)

    def csrf(self, client=None):
        return (client or self.client).get(
            "/api/status", base_url=self.base).get_json()["csrfToken"]

    def call(self, method, path, body=None, client=None, csrf=True):
        headers = {"X-CSRF-Token": self.csrf(client)} if csrf else {}
        return getattr(client or self.client, method)(
            path, json=body, base_url=self.base, headers=headers)

    def add_songs(self):
        make_mp3(os.path.join(self.music, "Portishead", "Dummy",
                              "01 Mysterons.mp3"), "Mysterons", track="1/11")
        make_mp3(os.path.join(self.music, "Portishead", "Dummy",
                              "02 Sour Times.mp3"), "Sour Times", track="2/11")
        body = self.client.get("/api/songs", base_url=self.base).get_json()
        return {s["title"]: s for s in body["songs"]}

    def create(self, name="Road trip"):
        response = self.call("post", "/api/playlists", {"name": name})
        self.assertEqual(response.status_code, 201, response.get_json())
        return response.get_json()["playlist"]

    # -- basics ---------------------------------------------------------
    def test_empty_list_and_default_settings(self):
        body = self.client.get("/api/playlists", base_url=self.base).get_json()
        self.assertEqual(body["playlists"], [])
        self.assertEqual(body["settings"], {
            "autoContinue": True, "shuffle": False, "repeat": "off"})

    def test_create_rename_delete(self):
        playlist = self.create("  Road trip  ")
        self.assertEqual(playlist["name"], "Road trip")
        self.assertEqual(playlist["entries"], [])
        self.assertTrue(playlist["id"].startswith("pl_"))
        renamed = self.call("patch", "/api/playlists/" + playlist["id"],
                            {"name": "Night drive"})
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.get_json()["playlist"]["name"],
                         "Night drive")
        deleted = self.call("delete", "/api/playlists/" + playlist["id"])
        self.assertEqual(deleted.status_code, 200)
        body = self.client.get("/api/playlists", base_url=self.base).get_json()
        self.assertEqual(body["playlists"], [])
        gone = self.call("delete", "/api/playlists/" + playlist["id"])
        self.assertEqual(gone.status_code, 404)

    def test_name_validation(self):
        for bad in ("", "   ", "x" * 81, "two\nlines", "tab\there", 42, None):
            response = self.call("post", "/api/playlists", {"name": bad})
            self.assertEqual(response.status_code, 400, bad)
        self.assertEqual(self.create("x" * 80)["name"], "x" * 80)

    def test_auth_and_csrf_required(self):
        fresh = self.app.test_client()
        self.assertEqual(fresh.get("/api/playlists",
                                   base_url=self.base).status_code, 401)
        self.assertEqual(fresh.get("/api/player-settings",
                                   base_url=self.base).status_code, 401)
        no_csrf = self.call("post", "/api/playlists", {"name": "X"},
                            csrf=False)
        self.assertEqual(no_csrf.status_code, 403)
        no_csrf = self.call("patch", "/api/player-settings",
                            {"shuffle": True}, csrf=False)
        self.assertEqual(no_csrf.status_code, 403)

    # -- entries ---------------------------------------------------------
    def test_add_resolved_and_unresolved_entries(self):
        songs = self.add_songs()
        playlist = self.create()
        response = self.call(
            "post", "/api/playlists/%s/entries" % playlist["id"],
            {"entries": [
                {"key": songs["Mysterons"]["key"],
                 "title": "Mysterons", "artist": "Portishead"},
                # Not downloaded yet (Phase 4 keeps its place).
                {"key": "dz:999999", "title": "Future Song",
                 "artist": "Someone"},
                {"key": songs["Sour Times"]["key"]},
            ]})
        self.assertEqual(response.status_code, 201, response.get_json())
        body = response.get_json()
        self.assertEqual(body["added"], 3)
        entries = body["playlist"]["entries"]
        self.assertEqual([e["available"] for e in entries],
                         [True, False, True])
        self.assertEqual(entries[0]["song"]["title"], "Mysterons")
        self.assertEqual(entries[1]["title"], "Future Song")
        self.assertEqual(entries[1]["artist"], "Someone")
        self.assertIsNone(entries[1]["song"])
        self.assertEqual(body["playlist"]["songCount"], 3)
        self.assertEqual(body["playlist"]["availableCount"], 2)
        self.assertGreater(body["playlist"]["size"], 0)

    def test_entry_validation(self):
        playlist = self.create()
        path = "/api/playlists/%s/entries" % playlist["id"]
        for bad in ({"entries": []}, {"entries": "nope"}, {},
                    {"entries": [{"title": "no key"}]},
                    {"entries": [{"key": ""}]},
                    {"entries": [{"key": "x" * 301}]},
                    {"entries": [{"key": "dz:1", "title": "a\nb"}]},
                    {"entries": [{"key": "dz:1", "artist": "x" * 201}]},
                    {"entries": ["dz:1"]}):
            response = self.call("post", path, bad)
            self.assertEqual(response.status_code, 400, bad)
        missing = self.call("post", "/api/playlists/pl_nope/entries",
                            {"entries": [{"key": "dz:1"}]})
        self.assertEqual(missing.status_code, 404)

    def test_remove_and_reorder_entries(self):
        playlist = self.create()
        self.call("post", "/api/playlists/%s/entries" % playlist["id"],
                  {"entries": [{"key": "dz:%d" % n, "title": "S%d" % n}
                               for n in (1, 2, 3)]})
        moved = self.call("post", "/api/playlists/%s/move" % playlist["id"],
                          {"from": 2, "to": 0})
        self.assertEqual(
            [e["key"] for e in moved.get_json()["playlist"]["entries"]],
            ["dz:3", "dz:1", "dz:2"])
        for bad in ({"from": 0, "to": 3}, {"from": -1, "to": 0},
                    {"from": "0", "to": 1}, {"from": True, "to": 1}, {}):
            response = self.call(
                "post", "/api/playlists/%s/move" % playlist["id"], bad)
            self.assertEqual(response.status_code, 400, bad)
        removed = self.call(
            "delete", "/api/playlists/%s/entries/1" % playlist["id"])
        self.assertEqual(
            [e["key"] for e in removed.get_json()["playlist"]["entries"]],
            ["dz:3", "dz:2"])
        out = self.call("delete",
                        "/api/playlists/%s/entries/9" % playlist["id"])
        self.assertEqual(out.status_code, 404)

    def test_duplicate_songs_allowed(self):
        playlist = self.create()
        entry = {"key": "dz:7", "title": "Again", "artist": "A"}
        self.call("post", "/api/playlists/%s/entries" % playlist["id"],
                  {"entries": [entry, entry]})
        body = self.client.get("/api/playlists", base_url=self.base).get_json()
        self.assertEqual(body["playlists"][0]["songCount"], 2)

    def test_delete_playlist_keeps_music(self):
        songs = self.add_songs()
        playlist = self.create()
        self.call("post", "/api/playlists/%s/entries" % playlist["id"],
                  {"entries": [{"key": songs["Mysterons"]["key"]}]})
        self.call("delete", "/api/playlists/" + playlist["id"])
        files = []
        for root, _dirs, names in os.walk(self.music):
            files.extend(names)
        self.assertEqual(sorted(files),
                         ["01 Mysterons.mp3", "02 Sour Times.mp3"])
        body = self.client.get("/api/songs", base_url=self.base).get_json()
        self.assertEqual(body["count"], 2)

    def test_list_order_is_creation_order(self):
        first = self.create("First")
        second = self.create("Second")
        body = self.client.get("/api/playlists", base_url=self.base).get_json()
        self.assertEqual([p["id"] for p in body["playlists"]],
                         [first["id"], second["id"]])

    # -- settings ---------------------------------------------------------
    def test_settings_update_and_validation(self):
        response = self.call("patch", "/api/player-settings",
                             {"autoContinue": False, "repeat": "one"})
        self.assertEqual(response.get_json()["settings"], {
            "autoContinue": False, "shuffle": False, "repeat": "one"})
        response = self.call("patch", "/api/player-settings",
                             {"shuffle": True})
        self.assertEqual(response.get_json()["settings"], {
            "autoContinue": False, "shuffle": True, "repeat": "one"})
        for bad in ({"repeat": "sometimes"}, {"shuffle": "yes"},
                    {"autoContinue": 1}, {"unknown": True}, {}):
            response = self.call("patch", "/api/player-settings", bad)
            self.assertEqual(response.status_code, 400, bad)
        body = self.client.get("/api/player-settings",
                               base_url=self.base).get_json()
        self.assertEqual(body["settings"]["repeat"], "one")

    def test_persistence_across_app_instances(self):
        playlist = self.create("Kept")
        self.call("post", "/api/playlists/%s/entries" % playlist["id"],
                  {"entries": [{"key": "dz:5", "title": "Five"}]})
        self.call("patch", "/api/player-settings", {"repeat": "playlist"})
        path = os.path.join(self.data, "web", "playlists.json")
        with open(path, encoding="utf8") as handle:
            stored = json.load(handle)
        self.assertEqual(stored["playlists"][0]["entries"][0]["key"], "dz:5")
        self.assertFalse(os.path.exists(path + ".tmp"))
        other = self.make_app().test_client()
        self.login(other)
        body = other.get("/api/playlists", base_url=self.base).get_json()
        self.assertEqual(body["playlists"][0]["name"], "Kept")
        self.assertEqual(body["settings"]["repeat"], "playlist")

    def test_corrupt_file_is_never_overwritten(self):
        path = os.path.join(self.data, "web", "playlists.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf8") as handle:
            handle.write("{not json")
        response = self.client.get("/api/playlists", base_url=self.base)
        self.assertEqual(response.status_code, 500)
        response = self.call("post", "/api/playlists", {"name": "New"})
        self.assertEqual(response.status_code, 500)
        with open(path, encoding="utf8") as handle:
            self.assertEqual(handle.read(), "{not json")


if __name__ == "__main__":
    unittest.main()

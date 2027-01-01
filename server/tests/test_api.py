"""Phase 1 API tests. No network: temp dirs, tagged files made with mutagen.

Run from the repo root:  venv/bin/python -m unittest discover -s server/tests -v
"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from mutagen.id3 import (APIC, ID3, TALB, TCON, TDRC, TIT2, TPE1, TPE2, TPOS,
                         TRCK)
from werkzeug.security import generate_password_hash

from server.app import create_app

JPEG = b"\xff\xd8\xff\xe0" + b"fake-jpeg-cover-bytes" * 8
FRAME = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)  # one MPEG1 L3 frame


def make_mp3(path, title, artist="Portishead", albumartist="Portishead",
             album="Dummy", track="1/11", disc="1/1", year="1994",
             genre="Trip Hop", cover=True):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(FRAME * 40)
    tags = ID3()
    tags.add(TIT2(encoding=3, text=title))
    tags.add(TPE1(encoding=3, text=artist))
    tags.add(TPE2(encoding=3, text=albumartist))
    tags.add(TALB(encoding=3, text=album))
    tags.add(TRCK(encoding=3, text=track))
    tags.add(TPOS(encoding=3, text=disc))
    tags.add(TDRC(encoding=3, text=year))
    tags.add(TCON(encoding=3, text=genre))
    if cover:
        tags.add(APIC(encoding=3, mime="image/jpeg", type=3, desc="Cover",
                      data=JPEG))
    tags.save(path)
    return path


class ApiTest(unittest.TestCase):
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
        self.app = create_app({
            "PASSWORD_HASH": generate_password_hash("correct horse"),
            "SESSION_SECRET": "test-secret",
            "DATA_DIR": self.data,
            "MUSIC_DIR": self.music,
            "WEB_DIST": self.dist,
        })
        self.client = self.app.test_client()
        self.base = "https://localhost"  # Secure cookies need https

    def login(self, password="correct horse"):
        return self.client.post("/api/login", json={"password": password},
                                base_url=self.base)

    def csrf(self):
        return self.client.get("/api/status", base_url=self.base).get_json()["csrfToken"]

    def add_dummy(self):
        make_mp3(os.path.join(self.music, "Portishead", "Dummy", "01 Mysterons.mp3"),
                 "Mysterons", track="1/11")
        make_mp3(os.path.join(self.music, "Portishead", "Dummy", "02 Sour Times.mp3"),
                 "Sour Times", track="2/11")

    # -- genre -----------------------------------------------------------
    def test_genre_from_tag_else_deezer_once(self):
        calls = []

        def deezer(path):
            calls.append(path)
            if path.startswith("search/album"):
                return {"data": [{"id": 7, "title": "Untagged",
                                  "artist": {"name": "Portishead"}}]}
            return {"genres": {"data": [{"name": "Electro"}]}}

        self.app.extensions["songfetch_jobs"]._deezer_fn = deezer
        self.add_dummy()
        make_mp3(os.path.join(self.music, "Portishead", "Untagged", "01 A.mp3"),
                 "A", album="Untagged", genre="")
        self.login()
        albums = self.client.get("/api/library", base_url=self.base).get_json()["albums"]
        ids = {a["title"]: a["tracks"][0]["id"] for a in albums}

        def genre(track_id):
            return self.client.get("/api/genre/" + track_id, base_url=self.base)

        self.assertEqual(genre(ids["Dummy"]).get_json()["genre"], "Trip Hop")
        self.assertEqual(calls, [])
        for _ in range(2):
            self.assertEqual(genre(ids["Untagged"]).get_json()["genre"], "Electro")
        self.assertEqual(len(calls), 2)
        self.assertEqual(genre("t_nothing").status_code, 404)

    # -- status / auth ---------------------------------------------------
    def test_status_no_auth(self):
        body = self.client.get("/api/status", base_url=self.base).get_json()
        self.assertTrue(body["ok"])
        self.assertFalse(body["authenticated"])
        self.assertFalse(body["queueBusy"])
        self.assertTrue(body["csrfToken"])

    def test_library_requires_auth(self):
        self.assertEqual(self.client.get("/api/library", base_url=self.base).status_code, 401)

    def test_login_wrong_then_right(self):
        self.assertEqual(self.login("nope").status_code, 401)
        response = self.login()
        self.assertEqual(response.status_code, 200)
        cookie = " ".join(response.headers.getlist("Set-Cookie"))
        self.assertIn("HttpOnly", cookie)
        self.assertIn("Secure", cookie)
        self.assertIn("SameSite=Lax", cookie)
        body = self.client.get("/api/status", base_url=self.base).get_json()
        self.assertTrue(body["authenticated"])

    def test_cookies_secure_except_plain_http_loopback(self):
        def cookies(base):
            client = self.app.test_client()
            response = client.post("/api/login", base_url=base,
                                   json={"password": "correct horse"})
            return response.headers.getlist("Set-Cookie")

        for cookie in cookies("http://127.0.0.1:8770"):
            self.assertNotIn("Secure", cookie)
        # Tailscale Serve reaches the server over plain HTTP.
        for cookie in cookies("http://pc.example.ts.net"):
            self.assertIn("Secure", cookie)

    def test_login_rate_limit(self):
        for _ in range(5):
            self.assertEqual(self.login("nope").status_code, 401)
        self.assertEqual(self.login("nope").status_code, 429)
        self.assertEqual(self.login().status_code, 429)

    def test_login_success_clears_rate_limit(self):
        for _ in range(4):
            self.assertEqual(self.login("nope").status_code, 401)
        self.assertEqual(self.login().status_code, 200)
        for _ in range(5):  # successes do not accumulate towards the limit
            self.assertEqual(self.login().status_code, 200)

    def test_login_password_not_set(self):
        app = create_app({"PASSWORD_HASH": None, "SESSION_SECRET": "x",
                          "DATA_DIR": self.data, "MUSIC_DIR": self.music,
                          "WEB_DIST": self.dist})
        client = app.test_client()
        self.assertEqual(client.get("/api/status", base_url=self.base).status_code, 200)
        response = client.post("/api/login", json={"password": "x"},
                               base_url=self.base)
        self.assertEqual(response.status_code, 503)

    def test_logout_requires_csrf(self):
        self.login()
        self.assertEqual(self.client.post("/api/logout", base_url=self.base).status_code, 403)
        token = self.csrf()
        response = self.client.post("/api/logout", base_url=self.base,
                                    headers={"X-CSRF-Token": token})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/library", base_url=self.base).status_code, 401)

    # -- library ---------------------------------------------------------
    def test_empty_library(self):
        self.login()
        body = self.client.get("/api/library", base_url=self.base).get_json()
        self.assertEqual(body["albums"], [])
        self.assertIsNone(body["featuredAlbumId"])

    def test_library_grouping_and_fields(self):
        self.add_dummy()
        self.login()
        body = self.client.get("/api/library", base_url=self.base).get_json()
        self.assertEqual(len(body["albums"]), 1)
        album = body["albums"][0]
        self.assertEqual(album["title"], "Dummy")
        self.assertEqual(album["artist"], "Portishead")
        self.assertEqual(album["year"], "1994")
        self.assertEqual(album["genre"], "Trip Hop")
        self.assertEqual(album["trackCount"], 2)
        self.assertEqual(body["featuredAlbumId"], album["id"])
        self.assertEqual([t["title"] for t in album["tracks"]],
                         ["Mysterons", "Sour Times"])
        track = album["tracks"][0]
        self.assertEqual((track["disc"], track["track"]), (1, 1))
        self.assertGreater(track["duration"], 0)
        self.assertTrue(track["streamUrl"].startswith("/api/stream/t_"))
        self.assertTrue(album["coverUrl"].startswith("/api/cover/a_"))

    def test_disc_number_in_track_id(self):
        make_mp3(os.path.join(self.music, "A", "Alb", "d1.mp3"), "Same",
                 artist="A", albumartist="A", album="Alb", track="1/2", disc="1/2")
        make_mp3(os.path.join(self.music, "A", "Alb", "d2.mp3"), "Same",
                 artist="A", albumartist="A", album="Alb", track="1/2", disc="2/2")
        self.login()
        album = self.client.get("/api/library", base_url=self.base).get_json()["albums"][0]
        ids = [t["id"] for t in album["tracks"]]
        self.assertEqual(len(set(ids)), 2)
        self.assertEqual([t["disc"] for t in album["tracks"]], [1, 2])

    def test_identical_tags_do_not_collide(self):
        make_mp3(os.path.join(self.music, "A", "Alb", "one.mp3"), "Same",
                 artist="A", albumartist="A", album="Alb", track="1/2", disc="1/1")
        make_mp3(os.path.join(self.music, "A", "Alb", "two.mp3"), "Same",
                 artist="A", albumartist="A", album="Alb", track="1/2", disc="1/1")
        self.login()
        album = self.client.get("/api/library", base_url=self.base).get_json()["albums"][0]
        ids = [t["id"] for t in album["tracks"]]
        self.assertEqual(len(set(ids)), 2)
        for track_id in ids:  # both streamable, neither shadows the other
            response = self.client.get("/api/stream/" + track_id, base_url=self.base)
            self.assertEqual(response.status_code, 200)

    # -- stream / cover --------------------------------------------------
    def test_stream_range_and_full(self):
        self.add_dummy()
        self.login()
        album = self.client.get("/api/library", base_url=self.base).get_json()["albums"][0]
        url = album["tracks"][0]["streamUrl"]
        full = self.client.get(url, base_url=self.base)
        self.assertEqual(full.status_code, 200)
        self.assertEqual(full.mimetype, "audio/mpeg")
        ranged = self.client.get(url, base_url=self.base,
                                 headers={"Range": "bytes=0-99"})
        self.assertEqual(ranged.status_code, 206)
        self.assertTrue(ranged.headers["Content-Range"].startswith("bytes 0-99/"))
        self.assertEqual(len(ranged.data), 100)

    def test_cover_extraction(self):
        self.add_dummy()
        self.login()
        album = self.client.get("/api/library", base_url=self.base).get_json()["albums"][0]
        for url in (album["coverUrl"], album["tracks"][0]["coverUrl"]):
            response = self.client.get(url, base_url=self.base)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.mimetype, "image/jpeg")
            self.assertEqual(response.data, JPEG)
            self.assertIn("ETag", response.headers)

    def test_unknown_and_traversal_ids_404(self):
        self.add_dummy()
        self.login()
        for path in ("/api/stream/t_nope", "/api/cover/a_nope",
                     "/api/stream/..%2F..%2Fetc%2Fpasswd",
                     "/api/unknown-thing"):
            response = self.client.get(path, base_url=self.base)
            self.assertEqual(response.status_code, 404, path)
            self.assertIn("error", response.get_json())

    def test_stream_requires_auth(self):
        self.add_dummy()
        self.assertEqual(
            self.client.get("/api/stream/t_whatever", base_url=self.base).status_code, 401)

    def test_spa_fallback_and_headers(self):
        response = self.client.get("/some/route", base_url=self.base)
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"songfetch", response.data)
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertIn("default-src 'self'",
                      response.headers["Content-Security-Policy"])
        # Deezer cover_url host (Downloads + Add preview) must be allowed
        self.assertIn("img-src 'self' data: blob: "
                      "https://cdn-images.dzcdn.net "
                      "https://e-cdns-images.dzcdn.net",
                      response.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main()

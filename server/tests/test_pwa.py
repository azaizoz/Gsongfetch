"""Phase 4 PWA tests: manifest, service worker, fonts, CSP.

The dist folder is a temp copy with the real public assets' names (small
stand-in bytes), so serving, MIME types and cache headers are exercised
without needing a frontend build. No network.
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))))

from werkzeug.security import generate_password_hash

from server.app import CSP, create_app

MANIFEST = {
    "name": "songfetch",
    "short_name": "songfetch",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "theme_color": "#101110",
    "background_color": "#101110",
    "icons": [
        {"src": "/icons/icon-192.png", "sizes": "192x192",
         "type": "image/png", "purpose": "any"},
        {"src": "/icons/icon-512.png", "sizes": "512x512",
         "type": "image/png", "purpose": "any"},
        {"src": "/icons/icon-maskable-512.png", "sizes": "512x512",
         "type": "image/png", "purpose": "maskable"},
    ],
}


class PwaTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "data")
        self.music = os.path.join(self.data, "music")
        os.makedirs(self.music)
        self.dist = os.path.join(self.tmp.name, "dist")
        files = {
            "index.html": b"<!doctype html><title>songfetch</title>",
            "sw.js": b"// service worker",
            "manifest.webmanifest": json.dumps(MANIFEST).encode(),
            "favicon.png": b"\x89PNG",
            "icons/icon-192.png": b"\x89PNG",
            "icons/icon-512.png": b"\x89PNG",
            "icons/icon-maskable-512.png": b"\x89PNG",
            "icons/apple-touch-icon.png": b"\x89PNG",
            "fonts/dm-sans-latin.woff2": b"wOF2",
            "fonts/manrope-latin.woff2": b"wOF2",
            "assets/index-abc123.js": b"console.log(1)",
        }
        for name, content in files.items():
            path = os.path.join(self.dist, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as handle:
                handle.write(content)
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

    def get(self, path):
        return self.client.get(path, base_url=self.base)

    def test_manifest_served_with_manifest_mime_and_fields(self):
        response = self.get("/manifest.webmanifest")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            response.mimetype.startswith("application/manifest+json"),
            response.mimetype)
        self.assertEqual(response.headers.get("Cache-Control"), "no-cache")
        body = json.loads(response.data)
        self.assertEqual(body["name"], "songfetch")
        self.assertEqual(body["short_name"], "songfetch")
        self.assertEqual(body["display"], "standalone")
        self.assertEqual(body["start_url"], "/")
        self.assertEqual(body["scope"], "/")
        self.assertEqual(body["theme_color"], "#101110")
        self.assertEqual(body["background_color"], "#101110")
        purposes = {(icon["sizes"], icon["purpose"]) for icon in body["icons"]}
        self.assertIn(("192x192", "any"), purposes)
        self.assertIn(("512x512", "any"), purposes)
        self.assertIn(("512x512", "maskable"), purposes)

    def test_service_worker_no_cache_and_scope(self):
        response = self.get("/sw.js")
        self.assertEqual(response.status_code, 200)
        self.assertIn("javascript", response.mimetype)
        self.assertEqual(response.headers.get("Cache-Control"), "no-cache")
        self.assertEqual(response.headers.get("Service-Worker-Allowed"), "/")

    def test_index_no_cache(self):
        response = self.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get("Cache-Control"), "no-cache")

    def test_fonts_and_icons_long_cache(self):
        font = self.get("/fonts/dm-sans-latin.woff2")
        self.assertEqual(font.status_code, 200)
        self.assertEqual(font.mimetype, "font/woff2")
        self.assertIn("max-age=2592000", font.headers.get("Cache-Control", ""))
        icon = self.get("/icons/icon-512.png")
        self.assertEqual(icon.status_code, 200)
        self.assertEqual(icon.mimetype, "image/png")
        self.assertIn("max-age=2592000", icon.headers.get("Cache-Control", ""))

    def test_hashed_assets_immutable(self):
        response = self.get("/assets/index-abc123.js")
        self.assertEqual(response.status_code, 200)
        self.assertIn("immutable", response.headers.get("Cache-Control", ""))

    def test_csp_self_hosted_fonts_and_worker(self):
        self.assertNotIn("googleapis", CSP)
        self.assertNotIn("gstatic", CSP)
        self.assertIn("font-src 'self'", CSP)
        self.assertIn("style-src 'self' 'unsafe-inline'", CSP)
        self.assertIn("worker-src 'self'", CSP)
        self.assertIn("manifest-src 'self'", CSP)
        self.assertIn("media-src 'self' blob:", CSP)
        self.assertIn("https://cdn-images.dzcdn.net", CSP)
        self.assertIn("https://e-cdns-images.dzcdn.net", CSP)
        response = self.get("/")
        self.assertEqual(
            response.headers.get("Content-Security-Policy"), CSP)

    def test_pwa_assets_do_not_need_auth_but_api_still_does(self):
        for path in ("/", "/sw.js", "/manifest.webmanifest",
                     "/fonts/manrope-latin.woff2", "/icons/icon-192.png"):
            self.assertEqual(self.get(path).status_code, 200, path)
        self.assertEqual(self.get("/api/library").status_code, 401)
        self.assertEqual(self.get("/api/jobs").status_code, 401)
        self.assertEqual(self.get("/api/review").status_code, 401)


if __name__ == "__main__":
    unittest.main()

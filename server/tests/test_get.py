"""tools/get.py: which yt-dlp failures mean the upload is gone and which are only temporary."""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "tools"))
import get  # noqa: E402

SONG = {"id": "dz1"}
HIT = (20, "video1", "Song", "Artist", 200)


class TemporaryErrorTest(unittest.TestCase):
    def setUp(self):
        get.GONE.clear()
        self.addCleanup(get.GONE.clear)

    def run_one(self, message):
        find = mock.Mock(side_effect=[HIT, None])
        with mock.patch.object(get, "find", find), \
                mock.patch.object(get, "fetch", side_effect=RuntimeError(message)):
            return get.one(SONG, "/tmp")

    def test_temporary_errors_are_raised_for_a_retry(self):
        for message in (
                "[download] Got error: HTTP Error 503: Service Unavailable. Giving up after 10 retries",
                "ERROR: unable to download video data: HTTP Error 429: Too Many Requests",
                "Video unavailable. This content isn't available, try again later.",
                "The current session has been rate-limited by YouTube for up to an hour."):
            with self.subTest(message), self.assertRaises(RuntimeError):
                self.run_one(message)
            self.assertEqual(get.GONE, set())

    def test_gone_uploads_are_skipped(self):
        for message in ("Video unavailable. This video is not available", "Private video. Sign in"):
            get.GONE.clear()
            with self.subTest(message):
                self.assertEqual(self.run_one(message), (None, None))
                self.assertEqual(get.GONE, {"video1"})


if __name__ == "__main__":
    unittest.main()

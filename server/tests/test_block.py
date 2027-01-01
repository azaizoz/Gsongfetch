"""YouTube refusals: get.py names them, the job keeps them for the app."""
import json
import os
import sys
import unittest

from server.tests import test_jobs

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "tools"))
import get  # noqa: E402


class KindTest(unittest.TestCase):
    def test_kinds_are_read_from_the_whole_message(self):
        bot = ("ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot. "
               + "Use --cookies. " * 30)
        self.assertEqual(get.YtError(bot).kind, "bot")
        self.assertEqual(get.YtError("HTTP Error 429: Too Many").kind, "rate")
        self.assertEqual(get.YtError("has been rate-limited by YouTube").kind,
                         "rate")
        self.assertEqual(get.YtError("HTTP Error 403: Forbidden").kind,
                         "forbidden")
        self.assertEqual(get.YtError("timed out").kind, "unknown")


class BlockedJobTest(test_jobs.JobsTest):
    def refuse(self, kind, code):
        with open(os.path.join(self.data, "block.json"), "w") as handle:
            json.dump({"kind": kind, "when": "2027-01-01T10:00:00Z"}, handle)
        self.runner_code = code

    def blocked(self, kind, code):
        job = self.create_job()
        self.refuse(kind, code)
        self.manager.run_job(self.manager._next_queued())
        return self.manager.job_view(self.manager._find_job(job["id"]))

    def test_rate_limit_says_when_to_resume_and_retry_clears_it(self):
        view = self.blocked("rate", 75)
        self.assertEqual(view["state"], "paused")
        self.assertEqual(view["block"]["retryAt"], "2027-01-01T11:00:00Z")
        self.assertFalse(view["block"]["hasCookies"])
        self.assertIn("hourly limit", view["note"])
        retried = self.post("/api/jobs/%s/retry" % view["id"]).get_json()
        self.assertIsNone(retried["job"]["block"])

    def test_bot_check_pauses_and_sees_cookies(self):
        open(os.path.join(self.data, "cookies.txt"), "w").close()
        view = self.blocked("bot", 76)
        self.assertEqual(view["state"], "paused")
        self.assertEqual(view["block"]["kind"], "bot")
        self.assertIsNone(view["block"]["retryAt"])
        self.assertTrue(view["block"]["hasCookies"])


def load_tests(loader, _tests, _pattern):
    """Only the block tests: JobsTest is inherited for its setup."""
    suite = unittest.TestSuite()
    suite.addTests(loader.loadTestsFromTestCase(KindTest))
    suite.addTests(BlockedJobTest(name) for name in vars(BlockedJobTest)
                   if name.startswith("test_"))
    return suite

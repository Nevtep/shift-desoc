"""The cron wrapper (SHI-373): a tick with nothing to do is silent; any real failure is printed and keeps its exit code."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BASH = shutil.which("bash")
TICK = Path(__file__).resolve().parents[1] / "scripts" / "shift-reel-publisher-tick.sh"
FAKE = "import os,sys\nsys.stderr.write(os.environ.get('FAKE_ERR',''))\nsys.stdout.write(os.environ.get('FAKE_OUT',''))\nsys.exit(int(os.environ.get('FAKE_RC','0')))\n"
NOTICE = "META_PUBLISH_ENABLED is not true: no new reel is sent; reels already published are still read back\n"
WAIT = '{"key": "reel:a", "state": "wait", "detail": "slot not reached"}\n'
REFUSED = '{"key": "reel:a", "state": "refused", "detail": "META_PUBLISH_ENABLED is not true; nothing was sent"}\n'


class Tick(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.fake = Path(self.tmp.name) / "fake.py"
        self.fake.write_text(FAKE)

    def run_tick(self, out="", err="", rc=0, script=None, path=None):
        env = {"PATH": path or os.environ["PATH"], "HOME": self.tmp.name, "FAKE_OUT": out, "FAKE_ERR": err, "FAKE_RC": str(rc),
               "SHIFT_REEL_PUBLISH_SCRIPT": script or str(self.fake)}
        p = subprocess.run([BASH, str(TICK)], env=env, capture_output=True, text=True)
        return p.returncode, p.stdout

    def test_nothing_to_do_is_silent_and_exit_zero(self):
        for out, err in (("", ""), (WAIT, ""), ("", NOTICE), (WAIT, NOTICE)):
            self.assertEqual(self.run_tick(out, err), (0, ""), (out, err))

    def test_published_and_needs_human_are_printed(self):
        rc, out = self.run_tick('{"key": "a", "state": "published", "media_id": "1"}\n')
        self.assertEqual(rc, 0)
        self.assertIn("published", out)
        rc, out = self.run_tick('{"key": "a", "state": "needs_human", "detail": "x"}\n', rc=1)
        self.assertEqual(rc, 1)
        self.assertIn("needs_human", out)

    def test_a_due_reel_refused_because_the_flag_is_off_is_reported_and_keeps_its_code(self):
        rc, out = self.run_tick(REFUSED, NOTICE, rc=1)
        self.assertEqual(rc, 1)
        self.assertIn("refused", out)

    def test_a_silent_failure_is_reported_with_its_code(self):
        for code in (1, 2, 137):
            rc, out = self.run_tick("", "", rc=code)
            self.assertEqual(rc, code)
            self.assertIn(f"exit {code}", out)

    def test_a_crash_traceback_is_printed(self):
        rc, out = self.run_tick("", "Traceback (most recent call last):\nValueError: x\n", rc=1)
        self.assertEqual(rc, 1)
        self.assertIn("ValueError", out)

    def test_a_missing_publisher_script_is_reported(self):
        rc, out = self.run_tick(script="/no/such/publisher.py")
        self.assertNotEqual(rc, 0)
        self.assertTrue(out.strip())

    def test_does_not_depend_on_grep(self):
        bindir = Path(self.tmp.name) / "bin"
        bindir.mkdir()
        (bindir / "python3").symlink_to(sys.executable)
        self.assertEqual(self.run_tick(WAIT, NOTICE, path=f"{bindir}:/nonexistent"), (0, ""))
        rc, out = self.run_tick('{"state": "failed"}\n', rc=1, path=f"{bindir}:/nonexistent")
        self.assertEqual(rc, 1)
        self.assertIn("failed", out)


if __name__ == "__main__":
    unittest.main()

"""CLI of the approval store: the agent asks for an approval and asks again after expiry (SHI-373).

    python3 -m unittest hermes-bootstrap/tests/reel_approval_cli_test.py
"""
import contextlib
import importlib.util
import io
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("ra_cli", ROOT / "scripts" / "shift-reel-approval.py")
ra = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ra)

T0 = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc).timestamp()
SLOT_ISO = "2026-12-28T16:00:00-03:00"


def run(argv, env, now=T0):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rc = ra.main(argv, environ=env, clock=lambda: now)
    return rc, out.getvalue(), err.getvalue()


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = Path(self.tmp.name)
        self.video = d / "r.mp4"
        self.video.write_bytes(b"video-bytes")
        self.caption = d / "c.txt"
        self.caption.write_text("Caption completo #Shift", encoding="utf-8")
        self.env = {"SHIFT_DATA_DIR": str(d / "data"), "SHIFT_REEL_APPROVER_ID": "8333518753",
                    "SHIFT_REEL_ALLOWED_DIRS": str(d)}
        self.base = ["request", "--key", "reel:2026-12-28", "--video", str(self.video), "--caption-file", str(self.caption),
                     "--title", "Vecinos", "--series", "Experimentos colectivos", "--duration", "41.2", "--slot", SLOT_ISO]

    def tearDown(self):
        self.tmp.cleanup()

    def test_request_needs_the_quality_control_flag(self):
        rc, _, err = run(self.base, self.env)
        self.assertNotEqual(rc, 0)
        self.assertIn("quality", err)

    def test_request_creates_a_pending_version(self):
        rc, out, _ = run(self.base + ["--qc-ok"], self.env)
        self.assertEqual(rc, 0)
        info = json.loads(out)
        self.assertEqual((info["key"], info["version"], info["status"]), ("reel:2026-12-28", 1, "pending"))
        rc, out, _ = run(["list"], {**self.env, "SHIFT_REEL_APPROVAL_DB": str(Path(self.env["SHIFT_DATA_DIR"]) / "approvals.db")})
        self.assertIn("reel:2026-12-28", out)

    def test_a_second_request_replaces_the_first(self):
        run(self.base + ["--qc-ok"], self.env)
        self.caption.write_text("Otro caption", encoding="utf-8")
        rc, out, _ = run(self.base + ["--qc-ok"], self.env)
        self.assertEqual(json.loads(out)["version"], 2)

    def test_a_missing_video_is_refused(self):
        self.video.unlink()
        rc, _, err = run(self.base + ["--qc-ok"], self.env)
        self.assertNotEqual(rc, 0)
        self.assertIn("does not exist", err)

    def test_request_needs_the_approver(self):
        env = {k: v for k, v in self.env.items() if k != "SHIFT_REEL_APPROVER_ID"}
        rc, _, err = run(self.base + ["--qc-ok"], env)
        self.assertNotEqual(rc, 0)
        self.assertIn("SHIFT_REEL_APPROVER_ID", err)

    def test_a_slot_without_a_zone_is_refused(self):
        argv = [("2026-12-28T16:00:00" if a == SLOT_ISO else a) for a in self.base]
        rc, _, err = run(argv + ["--qc-ok"], self.env)
        self.assertNotEqual(rc, 0)
        self.assertIn("time zone", err)

    def test_changes_prints_the_owner_text_for_the_agent_and_request_clears_it(self):
        run(self.base + ["--qc-ok"], self.env)
        rc, out, _ = run(["changes"], self.env)
        self.assertEqual((rc, json.loads(out)), (0, []))
        store = ra._store_from(self.env, lambda: T0)
        req = store.latest("reel:2026-12-28")
        store.handle_callback(f"rv:c:{req['id']}:{req['nonce']}", user_id=8333518753, chat_id=8333518753, update_id=1)
        store.handle_text(8333518753, 8333518753, "Hacelo más corto")
        rc, out, _ = run(["changes"], self.env)
        got = json.loads(out)
        self.assertEqual((got[0]["key"], got[0]["version"], got[0]["text"]), ("reel:2026-12-28", 1, "Hacelo más corto"))
        run(self.base + ["--qc-ok"], self.env)
        self.assertEqual(json.loads(run(["changes"], self.env)[1]), [])

    def test_the_cli_refuses_a_video_outside_the_allowed_directories(self):
        env = {k: v for k, v in self.env.items() if k != "SHIFT_REEL_ALLOWED_DIRS"}
        rc, _, err = run(self.base + ["--qc-ok"], env)
        self.assertNotEqual(rc, 0)
        self.assertIn("allowed", err)

    def test_renew_only_after_expiry(self):
        run(self.base + ["--qc-ok"], self.env)
        rc, _, err = run(["renew", "--key", "reel:2026-12-28", "--slot", SLOT_ISO], self.env)
        self.assertNotEqual(rc, 0)
        self.assertIn("expired", err)
        later = T0 + 8 * 86400
        run(["tick"], self.env, now=later)
        rc, out, _ = run(["renew", "--key", "reel:2026-12-28", "--slot", "2027-01-07T16:00:00-03:00"], self.env, now=later)
        self.assertEqual(rc, 0, out)
        self.assertEqual(json.loads(out)["version"], 2)


if __name__ == "__main__":
    unittest.main()

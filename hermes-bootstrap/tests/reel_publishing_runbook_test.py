"""The SHI-373 runbook (docs/instagram-reels-publishing.md) must carry the six numbered operating sections and the exact
strings an operator copies, and its cron definition and tick wrapper must be versioned."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs" / "instagram-reels-publishing.md"
CRON = ROOT / "hermes-bootstrap" / "cron" / "shift-reel-publisher.cron.md"
TICK = ROOT / "hermes-bootstrap" / "scripts" / "shift-reel-publisher-tick.sh"
SECTIONS = ("Enable", "Install the publisher cron", "Verify", "First controlled publication", "Activate automatic publishing",
            "Rollback")
STRINGS = ("SHIFT_REEL_APPROVER_ID", "META_PUBLISH_ENABLED", "instagram_content_publish", "instagram_business_content_publish",
           "shift-instagram-publish.py advance", "reel-approval", "Rechazar", "shift-reel-approval.py request",
           "shift-instagram-meta.py check", "shift-instagram-publish.py status", "needs_human", "--paused")


class Runbook(unittest.TestCase):
    def setUp(self):
        self.text = DOC.read_text()

    def test_six_numbered_sections_in_order(self):
        found = re.findall(r"^## Runbook (\d)\. (.+)$", self.text, re.M)
        self.assertEqual([n for n, _ in found], ["1", "2", "3", "4", "5", "6"])
        for (_, title), want in zip(found, SECTIONS):
            self.assertIn(want.lower(), title.lower())

    def test_exact_strings(self):
        for s in STRINGS:
            self.assertIn(s, self.text, s)
        self.assertIn("rollback", self.text.lower())

    def test_cron_definition_is_versioned_and_matches_the_doc(self):
        self.assertTrue(CRON.is_file())
        cron = CRON.read_text()
        for s in ("*/5 * * * *", "--no-agent", "--paused", "shift-reel-publisher-tick.sh"):
            self.assertIn(s, cron, s)
            self.assertIn(s, self.text, s)
        self.assertIn("shift-instagram-publish.py advance", cron)

    def test_tick_wrapper_runs_advance_only(self):
        body = TICK.read_text()
        self.assertIn("shift-instagram-publish.py", body)
        self.assertIn("advance", body)
        for bad in ("META_PUBLISH_ENABLED=", "curl "):
            self.assertNotIn(bad, body)

    def test_permission_name_matches_the_token_type_and_is_not_left_to_confirm(self):
        t = self.text
        self.assertIn("Unified Login", t)
        self.assertNotIn("which of the two names the installed token reports is to confirm", t)
        self.assertNotIn("the exact state word is to confirm", t)

    def test_first_publication_requires_every_test_request_closed(self):
        sec = self.text.split("## Runbook 4.")[1].split("## Runbook 5.")[0]
        self.assertLess(sec.index("Gate: no test request may be live"), sec.index("META_PUBLISH_ENABLED=true"))
        for st in ("rejected", "superseded", "expired", "pending", "approved"):
            self.assertIn(st, sec)

    def test_cron_commands_use_flags_of_the_installed_cli(self):
        cmd = re.search(r"^hermes cron create .+$", self.text, re.M).group(0)
        for flag in re.findall(r"(--[a-z-]+)", cmd):
            self.assertIn(flag, ("--name", "--no-agent", "--script", "--deliver", "--paused", "--paused-reason"))

    def test_no_secret_shaped_values(self):
        self.assertIsNone(re.search(r"(EAA[A-Za-z0-9]{20,}|IG[A-Za-z0-9]{30,})", self.text + CRON.read_text()))


if __name__ == "__main__":
    unittest.main()

"""The three reels skills must describe the real reel flow (SHI-373): owner approval on Telegram, then shift-instagram-publish.py.
Escarlet publication, the autopublish flag and the instagram_reel channel are never an instruction for reels."""
import re
import unittest
from pathlib import Path

CONTENT = Path(__file__).resolve().parents[1] / "content-skills"
SKILLS = ("shift-reels-publishing", "shift-reels-series", "shift-social-content")
FORBIDDEN = ("publication.schedule", "publication.publish", "instagram_reel", "SHIFT_CONTENT_AUTOPUBLISH", "publication.status.get")
MARK = re.compile(r"superseded|removed|never|not |no longer|except", re.I)


def offending(text, forbidden=FORBIDDEN):
    """Lines that name a forbidden term without saying it is superseded, removed or forbidden on that same line."""
    return [(n, line.strip()[:100]) for n, line in enumerate(text.splitlines(), 1)
            if any(t in line for t in forbidden) and not MARK.search(line)]


class ReelsSkills(unittest.TestCase):
    def text(self, name):
        return (CONTENT / name / "SKILL.md").read_text()

    def test_reel_skills_do_not_instruct_escarlet_publication(self):
        for name in ("shift-reels-publishing", "shift-reels-series"):
            self.assertEqual(offending(self.text(name)), [], name)

    def test_reel_skills_name_the_real_flow(self):
        for name in ("shift-reels-publishing", "shift-reels-series"):
            t = self.text(name)
            self.assertIn("shift-reel-approval.py request", t, name)
            self.assertIn("shift-reel-approval.py changes", t, name)
            self.assertIn("shift-instagram-publish.py advance", t, name)

    def test_daily_cycle_excludes_the_reel_from_autopublish(self):
        t = self.text("shift-reels-publishing")
        self.assertRegex(t, r"except the Instagram reel, which is published only through the owner approval flow")

    def test_reels_series_states_are_the_real_ones(self):
        t = self.text("shift-reels-series")
        for state in ("requested", "approved", "published", "needs_human"):
            self.assertIn(state, t)
        self.assertNotIn("`scheduled`", t)

    def test_the_stale_blockers_are_gone(self):
        t = self.text("shift-reels-publishing") + self.text("shift-reels-series")
        self.assertNotIn("no Meta token exists", t)
        self.assertNotIn("after approval in Escarlet", t)
        self.assertNotIn("reels stay `needs_human`", t)

    def test_the_agent_never_publishes_or_marks_published_itself(self):
        t = self.text("shift-reels-publishing")
        self.assertRegex(t, r"never marks? (it|the reel) published")

    def test_negative_synthetic_text_is_caught(self):
        bad = "1. Call publication.schedule for channel instagram_reel at 19:00.\nSet SHIFT_CONTENT_AUTOPUBLISH=true to publish."
        self.assertEqual(len(offending(bad)), 2)
        ok = "Superseded: publication.schedule is not used for reels."
        self.assertEqual(offending(ok), [])


if __name__ == "__main__":
    unittest.main()

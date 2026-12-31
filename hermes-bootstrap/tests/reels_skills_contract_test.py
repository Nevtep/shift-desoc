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


DOCS = Path(__file__).resolve().parents[2] / "docs"
DIRECTION = "docs/mycelia-soul-direction.md"
OLD_PROVIDERS = ("Qwen3", "narrative-D", "ZONOS3", "Piper")
ROLLBACK = re.compile(r"rollback|historical|superseded|no longer|previous", re.I)


def old_provider_rules(text):
    """Lines that name a previous voice provider without saying it is rollback, historical or superseded."""
    return [(n, line.strip()[:110]) for n, line in enumerate(text.splitlines(), 1)
            if any(t in line for t in OLD_PROVIDERS) and not ROLLBACK.search(line)]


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

    def test_no_active_rule_requires_a_previous_voice_provider(self):
        for name in ("shift-reels-series", "shift-reels-publishing", "shift-social-content", "shift-content-series"):
            self.assertEqual(old_provider_rules(self.text(name)), [], name)

    def test_the_reels_skill_names_mycelia_soul_gemini_and_the_single_direction_document(self):
        t = self.text("shift-reels-series")
        self.assertIn("Mycelia Soul", t)
        self.assertIn("Gemini", t)
        self.assertIn(DIRECTION, t)
        self.assertIn("voice_style", t)
        self.assertRegex(t, r"(?i)ai_studio_manual")

    def test_the_skill_does_not_copy_the_direction_it_points_to(self):
        t = self.text("shift-reels-series")
        for phrase in ("<short pause>", "<breath>", "<sigh>", "<laugh>", "<gasp>"):
            self.assertNotIn(phrase, t)

    def test_a_reel_lasts_40_to_60_seconds_like_the_quality_gate(self):
        t = self.text("shift-reels-series")
        self.assertIn("40 to 60 seconds", t)
        self.assertNotIn("30 to 50", t)

    def test_the_provider_rule_names_the_selector_and_the_rollback(self):
        t = self.text("shift-reels-series")
        self.assertIn("rollback only", t)
        self.assertIn("MYCELIA_REELS_TTS_PROVIDER", t)
        self.assertRegex(t, r"(?i)rollback")

    def test_negative_synthetic_text_is_caught(self):
        bad = "1. Call publication.schedule for channel instagram_reel at 19:00.\nSet SHIFT_CONTENT_AUTOPUBLISH=true to publish."
        self.assertEqual(len(offending(bad)), 2)
        ok = "Superseded: publication.schedule is not used for reels."
        self.assertEqual(offending(ok), [])


class DirectionDocument(unittest.TestCase):
    """docs/mycelia-soul-direction.md is the single source of the artistic direction."""

    def text(self):
        return (DOCS / "mycelia-soul-direction.md").read_text()

    def test_it_defines_the_cinematic_narrative_the_owner_set(self):
        t = self.text()
        for heading in ("## Cinematic narrative", "## Performance direction", "## Expressiveness", "## Audio and image together", "## Identity by channel"):
            self.assertIn(heading, t)
        for phrase in ("concrete situation", "no minimum", "premium documentary", "tuteo", "voseo"):
            self.assertIn(phrase, t)

    def test_it_does_not_invent_limits_the_owner_did_not_set(self):
        t = self.text()
        self.assertNotIn("At most three", t)
        self.assertNotIn("Never in the opening", t)

    def test_gemini_is_active_and_the_previous_providers_are_rollback(self):
        t = self.text()
        self.assertRegex(t, r"(?i)active provider")
        self.assertRegex(t, r"(?i)rollback")

    def test_the_rollback_narrator_document_has_no_rule_that_reads_as_active(self):
        t = (DOCS / "reels-narrator.md").read_text()
        for phrase in ("approved the voice definitively", "no other voice, ever", "no other voice is ever used"):
            self.assertNotIn(phrase, t)
        self.assertIn("Historical", t)

    def test_the_older_voice_documents_point_to_it_and_say_they_are_rollback_only(self):
        for name in ("reels-narrator.md", "mycelia-voice.md"):
            head = "\n".join((DOCS / name).read_text().splitlines()[:6])
            self.assertIn("mycelia-soul-direction.md", head, name)
            self.assertRegex(head, r"(?i)rollback", name)


if __name__ == "__main__":
    unittest.main()

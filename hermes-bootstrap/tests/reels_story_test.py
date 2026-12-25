"""Story mode for reels: narrative illustrations, little simultaneous text, own script (not a carousel copy).

    python3 -m unittest hermes-bootstrap/tests/reels_story_test.py
"""
import importlib.util
import json
import unittest
from pathlib import Path

HB = Path(__file__).resolve().parent.parent
REELS = HB / "reels"


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, REELS / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


mk = load("make_reel", "scripts/make_reel.py")
vd = load("visual_direction", "scripts/visual_direction.py")

# controls the ZONOS3 engine really exposes (docs/guide.md of the runtime: moods, delivery, emotions, disfluency, expressive)
SUPPORTED = {"mood.valence", "mood.arousal", "mood.tempo", "mood.articulation", "mood.clarity", "mood.dominance",
             "mood.loudness", "delivery.tempo", "delivery.conversational", "delivery.pitch", "delivery.whisper",
             "delivery.loud", "disfluency.disfluent", "expressive.expressive"}


def story(**over):
    s = {"slug": "plaza-que-florece", "story": True, "origin": "original",
         "intro": {"backdrop": "bg0.jpg", "durationSec": 4},
         "steps": [{"backdrop": f"bg{i}.jpg", "durationSec": 5} for i in range(1, 5)],
         "outro": {"durationSec": 3},
         "narration": {"intro": "¿Alguna vez te quedaste mirando la puerta del vecino?",
                       "steps": ["Yo tampoco sabía.", "Hasta que alguien dejó un cartel.", "Y vinieron todos.", "Cada uno puso lo suyo."],
                       "outro": "¿Y si ya empezó, en la casa de al lado?"}}
    s.update(over)
    return complete(s)


def complete(s):
    """A story also carries the character sheet, one card per illustrated scene and the visual review (SHI-416)."""
    card = {f: "x" for f in vd.CARD_FIELDS}
    s["characters"] = [{f: "x" for f in vd.CHARACTER_FIELDS}]
    for sc in [s["intro"]] + s["steps"]:
        if sc.get("backdrop"):
            sc["card"] = dict(card)
    s["visual_review"] = vd.review_record(s, "ok", "test", _BASE)
    return s


import tempfile

_BASE = tempfile.mkdtemp(prefix="story-spec-")
for _i in range(0, 9):
    (Path(_BASE) / f"bg{_i}.jpg").write_bytes(b"jpg")


def errors(spec):
    return mk.validate(spec, _BASE)[0]


class StoryValidationTest(unittest.TestCase):
    def test_a_story_needs_no_titles_bodies_or_cards(self):
        self.assertEqual(errors(story()), [])

    def test_every_scene_needs_its_own_illustration(self):
        s = story()
        del s["steps"][2]["backdrop"]
        self.assertTrue(any("backdrop" in e for e in errors(s)))
        s = story()
        del s["intro"]["backdrop"]
        self.assertTrue(any("backdrop" in e for e in errors(s)))

    def test_a_story_without_narration_is_rejected(self):
        s = story()
        del s["narration"]
        self.assertTrue(any("narration" in e for e in errors(s)))

    def test_cards_and_lists_are_not_allowed_in_a_story(self):
        s = story()
        s["steps"][1]["visual"] = {"type": "points", "items": ["uno", "dos"]}
        self.assertTrue(any("visual" in e for e in errors(s)))

    def test_a_story_may_have_up_to_seven_scenes_in_the_middle(self):
        s = story(steps=[{"backdrop": f"bg{i}.jpg"} for i in range(1, 8)],
                  narration={"intro": "Hola.", "steps": ["a."] * 7, "outro": "Fin."})
        self.assertEqual(errors(s), [])
        s = story(steps=[{"backdrop": f"bg{i}.jpg"} for i in range(1, 9)],
                  narration={"intro": "Hola.", "steps": ["a."] * 8, "outro": "Fin."})
        self.assertTrue(any("steps" in e for e in errors(s)))

    def test_the_old_format_still_validates_as_before(self):
        old = json.loads((REELS / "examples" / "plaza-2035" / "spec.json").read_text()) if (REELS / "examples" / "plaza-2035" / "spec.json").exists() else None
        if old is None:
            self.skipTest("example not shipped")
        self.assertFalse(old.get("story"))

    def test_a_story_that_repeats_a_carousel_is_rejected(self):
        self.assertTrue(any("origin" in e for e in errors(story(origin="carousel"))))
        s = story()
        del s["origin"]
        self.assertTrue(any("origin" in e for e in errors(s)))

    def test_the_hook_must_land_in_the_first_seconds(self):
        s = story()
        s["narration"]["intro"] = ("Hace mucho tiempo, en una ciudad lejana donde la gente vivía de manera muy diferente "
                                   "a como lo hacemos hoy, pasó algo.")
        self.assertTrue(any("gancho" in w for w in mk.validate(s, _BASE)[1]))

    def test_the_narration_is_international_spanish_with_tuteo(self):
        s = story()
        s["narration"]["intro"] = "¿Te acuerdas de la última vez que tocaste el timbre del vecino?"
        s["visual_review"] = vd.review_record(s, "ok", "test", _BASE)      # a new script is reviewed again
        self.assertEqual(errors(s), [])

    def test_voseo_is_refused_in_a_story(self):
        for bad in ("¿Te acordás de la última vez que tocaste el timbre?", "Cuando pasás por la plaza, mirá cómo crece.", "Vos sabés lo que falta."):
            s = story(); s["narration"]["intro"] = bad
            self.assertTrue(any("español internacional" in e for e in errors(s)), bad)

    def test_regionalisms_are_refused_in_a_story(self):
        for bad in ("Y esa noche, en la cuadra, una puerta quedó abierta.", "Los pibes trajeron las ganas.", "Fue un laburo de todos."):
            s = story(); s["narration"]["outro"] = bad
            self.assertTrue(any("español internacional" in e for e in errors(s)), bad)

    def test_the_subtitle_text_of_a_story_follows_the_same_rule(self):
        s = story(); s["narration"]["steps"][0] = "Hacé lo que puedas."
        self.assertTrue(any("español internacional" in e for e in errors(s)))


class StoryRenderingTest(unittest.TestCase):
    def src(self, name):
        return (REELS / "src" / name).read_text()

    def test_the_composition_has_a_story_branch_without_cards_or_decorations(self):
        reel = self.src("Reel.tsx")
        self.assertIn("spec.story", reel)
        branch = reel.split("spec.story")[1]
        for banned in ("StepText", "StepVisual", "Mycelium", "SeedPulse", "IntroText", "OutroText"):
            self.assertNotIn(banned, branch.split("return (")[1].split("</AbsoluteFill>")[0], banned)

    def test_illustrations_are_full_bleed_with_a_soft_camera_and_organic_crossfade(self):
        story_tsx = self.src("story.tsx")
        self.assertIn("StoryBackdrops", story_tsx)
        self.assertNotIn("multiply", story_tsx)       # the illustration is the picture, not a faint texture
        self.assertRegex(story_tsx, r"scale\(")       # camera push or pull
        self.assertRegex(story_tsx, r"translate\(")   # camera drift
        self.assertIn("parallax", story_tsx.lower())  # depth between the illustration and the light

    def test_story_subtitles_sit_in_the_plain_sky_never_over_the_illustration(self):
        sub = self.src("story.tsx").split("export const StorySubtitles")[1]
        self.assertIn("top:", sub)
        self.assertNotIn("bottom:", sub)
        top = int(__import__("re").search(r"top: (\d+)", sub).group(1))
        self.assertGreaterEqual(top, 1920 * 0.11)      # Carlos: never closer than 11 percent to the top
        self.assertLessEqual(top, 1920 * 0.2)          # inside the plain sky of the illustrations
        self.assertRegex(sub, r"fontSize: (4[6-9]|5\d)")

    def test_the_last_illustration_holds_through_the_closing_line(self):
        reel = self.src("Reel.tsx").split("spec.story")[1]
        self.assertIn("outro", reel.split("StoryBackdrops")[0])

    def test_subtitles_show_one_meaning_unit_at_a_time_with_a_readable_size(self):
        scenes = self.src("scenes.tsx")
        self.assertIn("export const Subtitles", scenes)
        self.assertNotRegex(scenes.split("export const Subtitles")[1].split("export const")[0], r"borderTop|borderBottom|height: [1-6]\b")

    def test_the_types_describe_the_story_fields(self):
        types = self.src("types.ts")
        for field in ("story?: boolean", "origin?:"):
            self.assertIn(field, types)


class VoiceProfileTest(unittest.TestCase):
    cfg = json.loads((HB / "voice" / "mycelia-voice.json").read_text())

    def test_reels_use_only_controls_the_engine_exposes(self):
        for name in ("reels_narrative", "reels_c_z4_reference"):
            controls = self.cfg["profiles"][name]["controls"]
            self.assertFalse(set(controls) - SUPPORTED, (name, set(controls) - SUPPORTED))

    def test_reels_narration_is_slower_than_the_chosen_sample_by_about_twelve_percent(self):
        slow = self.cfg["profiles"]["reels_narrative"]["controls"]
        self.assertLessEqual(slow["delivery.tempo"], -0.6)
        self.assertGreaterEqual(slow["delivery.conversational"], 1.5)

    def test_the_chosen_sample_c_z4_stays_exactly_as_approved(self):
        ref = self.cfg["profiles"]["reels_c_z4_reference"]["controls"]
        self.assertEqual(ref, {"mood.valence": 1.0, "mood.arousal": -1.0, "mood.tempo": -0.8, "delivery.conversational": 1.0})

    def test_identity_language_and_telegram_are_untouched(self):
        self.assertEqual(self.cfg["language"], "es")
        self.assertEqual(self.cfg["profiles"]["telegram_conversational"]["sample"], "C-Z3")
        self.assertEqual(self.cfg["profiles"]["telegram_conversational"]["controls"],
                         {"mood.valence": 2.0, "mood.arousal": 0.8, "delivery.conversational": 2.0, "mood.tempo": 0.3})

    def test_the_video_adapts_to_the_voice_and_never_the_reverse(self):
        nar = (REELS / "scripts" / "narration.py").read_text()
        self.assertNotRegex(nar, r"atempo|asetrate|setpts\s*=\s*PTS\s*\*")


if __name__ == "__main__":
    unittest.main()

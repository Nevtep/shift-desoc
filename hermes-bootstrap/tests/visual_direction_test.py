"""SHI-416: emotional and relational direction of the images of a story reel, checked before any render.

Synthetic fixtures only: no image is generated, nothing is rendered.

    python3 -m unittest hermes-bootstrap/tests/visual_direction_test.py
"""
import copy
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HB = Path(__file__).resolve().parent.parent
REELS = HB / "reels"


def load(name, rel):
    s = importlib.util.spec_from_file_location(name, REELS / rel)
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


vd = load("visual_direction", "scripts/visual_direction.py")
mk = load("make_reel", "scripts/make_reel.py")

CARD = {"situation": "Clara hears the baker ask for help and offers", "emotion": "interested, practical",
        "face_gaze": "half smile, eyes on the phone", "posture": "leaning slightly forward, relaxed",
        "relation": "alone; the baker is only a message", "composition_light": "daylight from the window, lower 55 percent",
        "evolution": "first time she says yes because it helps her practise"}
CHARACTERS = [
    {"name": "Clara", "role": "neighbour and web design learner", "relationship": "knows Julián from the shopkeepers' group, not close",
     "trust": "cordial, no history of favours", "context": "learns web design and wants practice", "motivation": "practise a real project",
     "body_language": "professional distance, eyes on the task", "misreadings": "couple: avoid shared gaze held long, candles, round tables"},
    {"name": "Julián", "role": "neighbourhood baker", "relationship": "shopkeeper who asked the group for help",
     "trust": "cordial, grateful, assumes availability", "context": "owns the bakery and sells bread", "motivation": "sell online without paying an agency",
     "body_language": "counter between them, busy hands", "misreadings": "couple: no leaning in, no touching"},
]


BASEDIR = tempfile.mkdtemp(prefix="vd-base-")
for _i in range(0, 5):
    (Path(BASEDIR) / f"bg{_i}.jpg").write_bytes(f"jpg{_i}".encode())


def scene(**over):
    c = copy.deepcopy(CARD)
    c.update(over)
    return c


def story(**over):
    s = {"slug": "t-historia", "story": True, "origin": "original",
         "intro": {"backdrop": "bg0.jpg", "card": scene(evolution="start")},
         "steps": [{"backdrop": f"bg{i}.jpg", "card": scene()} for i in range(1, 4)],
         "outro": {"durationSec": 3},
         "characters": copy.deepcopy(CHARACTERS),
         "narration": {"intro": "Clara siempre dice que sí.", "steps": ["Una.", "Dos.", "Tres."], "outro": "¿Y tú?"}}
    s.update(over)
    s["visual_review"] = vd.review_record(s, "ok", "the owner", BASEDIR)
    return s


class Base(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="vd-"))
        self.addCleanup(__import__("shutil").rmtree, self.d, True)
        for i in range(0, 5):
            (self.d / f"bg{i}.jpg").write_bytes(f"jpg{i}".encode())

    def errors(self, s):
        return mk.validate(s, BASEDIR)[0]


class CardsTest(Base):
    def test_a_complete_story_validates(self):
        self.assertEqual(self.errors(story()), [])

    def test_every_scene_needs_the_seven_fields(self):
        for field in vd.CARD_FIELDS:
            with self.subTest(field=field):
                s = story()
                del s["steps"][1]["card"][field]
                s["visual_review"] = vd.review_record(s, "ok", "x", BASEDIR)
                self.assertTrue(any(field in e and "steps[1]" in e for e in self.errors(s)), self.errors(s))

    def test_a_scene_without_a_card_is_refused(self):
        s = story(); del s["intro"]["card"]
        self.assertTrue(any("intro.card" in e for e in self.errors(s)))

    def test_an_empty_field_is_refused(self):
        s = story(); s["steps"][0]["card"]["emotion"] = "  "
        s["visual_review"] = vd.review_record(s, "ok", "x", BASEDIR)
        self.assertTrue(any("emotion" in e for e in self.errors(s)))


class CharactersTest(Base):
    def test_the_sheet_is_required(self):
        s = story(); del s["characters"]
        self.assertTrue(any("characters" in e for e in self.errors(s)))

    def test_every_sheet_field_is_required_including_motivation_and_misreadings(self):
        for field in vd.CHARACTER_FIELDS:
            with self.subTest(field=field):
                s = story(); del s["characters"][0][field]
                s["visual_review"] = vd.review_record(s, "ok", "x", BASEDIR)
                self.assertTrue(any(field in e and "characters[0]" in e for e in self.errors(s)), self.errors(s))

    def test_a_story_with_characters_needs_at_least_one(self):
        s = story(characters=[])
        self.assertTrue(any("characters" in e for e in self.errors(s)))


class ReviewRecordTest(Base):
    def test_without_a_review_record_the_story_is_refused(self):
        s = story(); del s["visual_review"]
        self.assertTrue(any("visual_review" in e for e in self.errors(s)))

    def test_a_changed_script_invalidates_the_review(self):
        s = story(); s["narration"]["steps"][0] = "Otro texto distinto."
        errs = self.errors(s)
        self.assertTrue(any("guion" in e and "revis" in e for e in errs), errs)

    def test_a_changed_scene_card_invalidates_the_review(self):
        s = story(); s["steps"][1]["card"]["emotion"] = "furious"
        self.assertTrue(any("revis" in e for e in self.errors(s)), self.errors(s))

    def test_a_rebuilt_review_after_a_script_change_passes(self):
        s = story(); s["narration"]["steps"][0] = "Otro texto distinto."
        s["visual_review"] = vd.review_record(s, "ok", "the owner", BASEDIR)
        self.assertEqual(self.errors(s), [])

    def test_a_review_without_the_image_hashes_is_refused(self):
        s = story(); del s["visual_review"]["images"]
        self.assertTrue(any("archivos de imagen" in e for e in self.errors(s)), self.errors(s))

    def test_a_review_with_an_empty_image_record_is_refused(self):
        s = story(); s["visual_review"]["images"] = {}
        self.assertTrue(any("archivos de imagen" in e for e in self.errors(s)), self.errors(s))

    def test_an_image_replaced_under_the_same_name_invalidates_the_review(self):
        s = story()
        target = Path(BASEDIR) / "bg2.jpg"
        original = target.read_bytes()
        self.addCleanup(target.write_bytes, original)
        target.write_bytes(b"another picture")
        self.assertTrue(any("mismo nombre" in e for e in self.errors(s)), self.errors(s))

    def test_the_review_record_cannot_be_built_without_the_image_folder(self):
        with self.assertRaises(TypeError):
            vd.review_record(story(), "ok", "x")

    def test_a_review_that_did_not_pass_is_refused(self):
        s = story(); s["visual_review"] = vd.review_record(s, "changes", "the owner", BASEDIR)
        self.assertTrue(any("revis" in e for e in self.errors(s)))

    def test_the_hash_ignores_nothing_it_should_not_and_is_stable(self):
        a, b = story(), story()
        self.assertEqual(vd.script_hash(a), vd.script_hash(b))
        b["steps"][2]["backdrop"] = "bg4.jpg"
        self.assertNotEqual(vd.script_hash(a), vd.script_hash(b))


class ScopeTest(Base):
    def test_a_reel_that_is_not_a_story_needs_none_of_this(self):
        s = {"slug": "t-reel", "intro": {"headline": "Hola", "durationSec": 4.2},
             "steps": [{"title": "Uno", "body": "Cuerpo.", "durationSec": 5}], "outro": {"headline": "Fin", "durationSec": 2.8}}
        self.assertEqual(mk.validate(s, str(self.d))[0], [])


class SheetTest(Base):
    def test_the_contact_sheet_lists_each_scene_with_its_script_and_card(self):
        s = story()
        lines = vd.sheet_lines(s)
        self.assertEqual(len(lines), 9)       # header, then a scene line and a card line for each of the 4 illustrated scenes
        self.assertIn("Clara siempre dice que sí.", lines[1])
        self.assertIn("interested, practical", lines[2])

    def test_the_cli_writes_a_sheet_listing_without_rendering(self):
        p = self.d / "spec.json"; p.write_text(json.dumps(story()))
        out = subprocess.run([sys.executable, str(REELS / "scripts" / "visual_direction.py"), "sheet", str(p)],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("Escena 1", out.stdout)

    def test_the_cli_stamps_a_review_that_then_validates(self):
        s = story(); del s["visual_review"]
        p = self.d / "spec.json"; p.write_text(json.dumps(s))
        out = subprocess.run([sys.executable, str(REELS / "scripts" / "visual_direction.py"), "stamp", str(p), "--by", "the owner"],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.errors(json.loads(p.read_text())), [])


class DocsTest(unittest.TestCase):
    def test_the_criteria_live_in_one_document_and_the_skills_point_to_it(self):
        doc = (HB.parent / "docs" / "reels-visual-direction.md").read_text(encoding="utf-8")
        for needle in ("situation", "face_gaze", "relation", "motivation", "misreadings", "visual_review", "verosimilitud",
                       "script_sha256"):
            self.assertIn(needle.lower(), doc.lower())
        for skill in ("shift-reels-series", "shift-reels-publishing"):
            t = (HB / "content-skills" / skill / "SKILL.md").read_text(encoding="utf-8")
            self.assertIn("docs/reels-visual-direction.md", t, skill)
        series = (HB / "content-skills" / "shift-reels-series" / "SKILL.md").read_text(encoding="utf-8")
        self.assertNotIn("face_gaze", series)          # the fields are defined once, in the document


if __name__ == "__main__":
    unittest.main()

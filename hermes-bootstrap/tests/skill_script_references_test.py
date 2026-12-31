"""Contract test (SHI-385): every script a content skill names must exist in the versioned tree,
and no skill may point at a retired skills directory.

    python3 -m unittest hermes-bootstrap/tests/skill_script_references_test.py
"""
import re
import unittest
from pathlib import Path

BOOTSTRAP = Path(__file__).resolve().parent.parent
REPO = BOOTSTRAP.parent
SKILLS = BOOTSTRAP / "content-skills"

# Installed prefix -> versioned location.
PREFIXES = [
    ("/opt/shift-hermes/bootstrap/", BOOTSTRAP),
    ("/opt/shift-hermes/scripts/", REPO / "scripts"),
    ("/workspace/shift/", REPO),
    ("hermes-bootstrap/", BOOTSTRAP),
]
# Bare `scripts/x.py` in the reels skills runs from the reels engine checkout.
REELS_ENGINE = BOOTSTRAP / "reels"
FORBIDDEN = ("/opt/data/skills/shift-social-content", "skills-superseded")
REF = re.compile(r"(?<![\w.-])((?:[\w.-]*/)+[\w.-]+\.(?:py|sh))\b")


def skill_files():
    return sorted(SKILLS.glob("*/SKILL.md"))


def resolve(ref):
    if ref.startswith("/opt/shift-hermes/bootstrap/"):
        return BOOTSTRAP / ref[len("/opt/shift-hermes/bootstrap/"):]
    if ref.startswith("/opt/shift-hermes/scripts/"):
        return REPO / "scripts" / ref[len("/opt/shift-hermes/scripts/"):]
    if ref.startswith("/workspace/shift/"):
        return REPO / ref[len("/workspace/shift/"):]
    if ref.startswith("hermes-bootstrap/"):
        return REPO / ref
    if ref.startswith("scripts/"):
        return REELS_ENGINE / ref
    return None  # other absolute paths (state/data dirs) are not versioned


class SkillScriptReferences(unittest.TestCase):
    def test_skills_found(self):
        self.assertTrue(skill_files())

    def test_no_retired_skill_directories(self):
        for f in skill_files():
            text = f.read_text()
            for bad in FORBIDDEN:
                self.assertNotIn(bad, text, f"{f.parent.name} points at {bad}")

    def test_named_scripts_exist_in_versioned_tree(self):
        for f in skill_files():
            for ref in sorted(set(REF.findall(f.read_text()))):
                target = resolve(ref)
                if target is None:
                    continue
                self.assertTrue(target.is_file(), f"{f.parent.name}: {ref} -> {target} missing")

    def test_margin_validator_uses_installed_path(self):
        text = (SKILLS / "shift-reels-publishing" / "SKILL.md").read_text()
        self.assertIn(
            "/opt/shift-hermes/bootstrap/content-skills/shift-reels-publishing/scripts/check_margins.py", text)


if __name__ == "__main__":
    unittest.main()

"""Wording contract for shift-social-content (SHI-386): `ya está en producción` may only appear as a
prohibition, and the maturity classes and branch names must be present.

    python3 -m unittest hermes-bootstrap/tests/claim_wording_test.py
"""
import re
import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent / "content-skills" / "shift-social-content" / "SKILL.md"
PHRASE = "ya está en producción"
PROHIBITION = re.compile(r"\b(never|nunca|do not|no escribas)\b", re.I)
CLASSES = ("en desarrollo", "disponible en testnet", "desplegado en producción")
BRANCHES = ("ia/develop", "testnet", "`main`")


def problems(text):
    out = []
    lines = [l for l in text.splitlines() if PHRASE in l]
    if not lines:
        out.append("phrase not mentioned as a prohibition")
    out += [f"phrase without a prohibition word on its line: {l.strip()}" for l in lines if not PROHIBITION.search(l)]
    out += [f"missing class {c}" for c in CLASSES if c not in text]
    out += [f"missing branch {b}" for b in BRANCHES if b not in text]
    return out


class ClaimWordingTest(unittest.TestCase):
    def test_real_skill_conforms(self):
        self.assertEqual(problems(SKILL.read_text()), [])

    def test_instruction_wording_fails(self):
        text = "ia/develop testnet `main` en desarrollo disponible en testnet desplegado en producción\n" \
               "Write `ya está en producción` when it is on main.\n"
        self.assertTrue(any("without a prohibition" in p for p in problems(text)))

    def test_prohibition_on_a_different_line_fails(self):
        text = "ia/develop testnet `main` en desarrollo disponible en testnet desplegado en producción\n" \
               "never write\n`ya está en producción` or an equivalent.\n"
        self.assertTrue(problems(text))

    def test_prohibition_wording_passes(self):
        text = "ia/develop testnet `main` en desarrollo disponible en testnet desplegado en producción\n" \
               "Never write `ya está en producción`.\n"
        self.assertEqual(problems(text), [])

    def test_missing_class_or_branch_fails(self):
        self.assertTrue(problems("Never write `ya está en producción`.\n"))


if __name__ == "__main__":
    unittest.main()

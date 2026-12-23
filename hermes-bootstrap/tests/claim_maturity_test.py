"""Tests for claim_maturity.py (SHI-386). A temporary git repo with refs/remotes/origin/{ia/develop,testnet,main}
stands in for the remotes: no network.

    python3 -m unittest hermes-bootstrap/tests/claim_maturity_test.py
"""
import contextlib
import importlib.util
import io
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = (Path(__file__).resolve().parent.parent / "content-skills" / "shift-social-content" / "scripts"
          / "claim_maturity.py")


def load():
    spec = importlib.util.spec_from_file_location("claim_maturity", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def git(repo, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t",
               GIT_COMMITTER_EMAIL="t@t", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null")
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=env).stdout


def commit(repo, branch_ref, files, parent=None):
    """Commit `files` on top of `parent` (or as a root) and point refs/remotes/<branch_ref> at it."""
    for rel, text in files.items():
        p = Path(repo, rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "c")
    sha = git(repo, "rev-parse", "HEAD").strip()
    git(repo, "update-ref", f"refs/remotes/{branch_ref}", sha)
    return sha


class ClaimMaturityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cm = load()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name)
        git(self.repo, "init", "-q", "-b", "scratch")
        # main: old file only. testnet: adds Vault. ia/develop: adds Vault and Treasury.
        commit(self.repo, "origin/main", {"src/Old.sol": "contract Old {}\n"})
        commit(self.repo, "origin/testnet", {"src/Vault.sol": "// v\ncontract Vault {}\n"})
        commit(self.repo, "origin/ia/develop", {"src/Treasury.sol": "contract Treasury {}\n"})

    def tearDown(self):
        self.tmp.cleanup()

    def test_only_on_develop_is_en_desarrollo(self):
        r = self.cm.check(self.repo, "src/Treasury.sol", "contract Treasury")
        self.assertEqual(r["class"], "en desarrollo")
        self.assertEqual(r["branches"]["origin/ia/develop"], ["src/Treasury.sol:1"])
        self.assertEqual(r["branches"]["origin/testnet"], [])
        self.assertEqual(r["branches"]["origin/main"], [])

    def test_on_testnet_is_disponible_en_testnet_with_line(self):
        r = self.cm.check(self.repo, "src/Vault.sol", "contract Vault")
        self.assertEqual(r["class"], "disponible en testnet")
        self.assertEqual(r["branches"]["origin/testnet"], ["src/Vault.sol:2"])
        self.assertEqual(r["branches"]["origin/main"], [])

    def test_on_main_never_means_production(self):
        r = self.cm.check(self.repo, "src/Old.sol", "contract Old")
        self.assertNotEqual(r["class"], "desplegado en producción")
        self.assertEqual(r["branches"]["origin/main"], ["src/Old.sol:1"])

    def test_production_requires_explicit_evidence(self):
        r = self.cm.check(self.repo, "src/Old.sol", "contract Old", production_evidence="https://example.org/deploy")
        self.assertEqual(r["class"], "desplegado en producción")
        r = self.cm.check(self.repo, "src/Treasury.sol", "contract Treasury", production_evidence="x")
        self.assertEqual(r["class"], "en desarrollo")

    def test_missing_symbol_is_not_supported(self):
        r = self.cm.check(self.repo, "src/Treasury.sol", "contract Nope")
        self.assertEqual(r["class"], "sin evidencia en el código")

    def test_missing_branch_is_reported_not_crashing(self):
        git(self.repo, "update-ref", "-d", "refs/remotes/origin/testnet")
        r = self.cm.check(self.repo, "src/Vault.sol", "contract Vault")
        self.assertIsNone(r["branches"]["origin/testnet"])
        self.assertEqual(r["class"], "en desarrollo")

    def test_regex_and_multiple_lines(self):
        commit(self.repo, "origin/ia/develop", {"src/Treasury.sol": "contract Treasury {}\n// Treasury again\n"})
        r = self.cm.check(self.repo, "src/Treasury.sol", r"Treasury\b")
        self.assertEqual(r["branches"]["origin/ia/develop"], ["src/Treasury.sol:1", "src/Treasury.sol:2"])

    def test_cli_prints_class_and_file_line(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = self.cm.main([str(self.repo), "src/Vault.sol", "contract Vault"])
        self.assertEqual(code, 0)
        text = out.getvalue()
        self.assertIn("origin/testnet: src/Vault.sol:2", text)
        self.assertIn("origin/main: not found", text)
        self.assertIn("class: disponible en testnet", text)

    def test_cli_exit_1_without_evidence(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.cm.main([str(self.repo), "src/Vault.sol", "nope"]), 1)


if __name__ == "__main__":
    unittest.main()

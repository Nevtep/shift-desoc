"""Tests for the shared Community Manager identity (SHI-379): one variable, two plugins, safe failure.

    python3 -m unittest hermes-bootstrap/tests/community_manager_id_test.py
"""
import asyncio
import importlib.util
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cm = load("cm_ident", ROOT / "scripts" / "shift-community-manager.py")
ra = load("cm_ra", ROOT / "scripts" / "shift-reel-approval.py")
cd = load("cm_cd", ROOT / "scripts" / "shift-community-discovery.py")
reel_plugin = load("cm_reel_plugin", ROOT / "plugins" / "reel-approval" / "__init__.py")
cd_plugin = load("cm_cd_plugin", ROOT / "plugins" / "community-discovery" / "__init__.py")

NEW, OLD = "SHIFT_COMMUNITY_MANAGER_ID", "SHIFT_REEL_APPROVER_ID"
ME, OTHER = 8333518753, 111222333


class ResolveTest(unittest.TestCase):
    def test_new_variable_alone(self):
        r = cm.resolve({NEW: "8333518753"})
        self.assertEqual((r.id, r.problem, r.source), (ME, None, NEW))

    def test_old_variable_alone_is_a_fallback(self):
        r = cm.resolve({OLD: "8333518753"})
        self.assertEqual((r.id, r.problem, r.source), (ME, None, OLD))
        self.assertTrue(r.deprecated)

    def test_both_equal_use_the_new_one(self):
        r = cm.resolve({NEW: "8333518753", OLD: " 8333518753 "})
        self.assertEqual((r.id, r.problem, r.source), (ME, None, NEW))

    def test_both_different_is_a_conflict_and_authorises_nobody(self):
        r = cm.resolve({NEW: "8333518753", OLD: "111222333"})
        self.assertIsNone(r.id)
        self.assertIn("conflict", r.problem)
        self.assertIn(NEW, r.problem)
        self.assertIn(OLD, r.problem)
        self.assertNotIn("8333518753", r.problem)       # the message never prints the ids

    def test_invalid_new_never_falls_back_to_a_valid_old(self):
        for bad in ("abc", "-5", "0", "00", "1.5", "١٢٣", "12 34", "1e9", "+5", "9" * 25, "0x10"):
            r = cm.resolve({NEW: bad, OLD: "8333518753"})
            self.assertIsNone(r.id, bad)
            self.assertTrue(r.problem, bad)

    def test_invalid_old_alone_authorises_nobody(self):
        for bad in ("abc", "0", "-1", "١٢٣"):
            r = cm.resolve({OLD: bad})
            self.assertIsNone(r.id, bad)
            self.assertTrue(r.problem, bad)

    def test_valid_new_with_an_invalid_old_is_a_conflict(self):
        r = cm.resolve({NEW: "8333518753", OLD: "abc"})
        self.assertIsNone(r.id)
        self.assertIn("conflict", r.problem)

    def test_neither_set(self):
        for env in ({}, {NEW: "", OLD: ""}, {NEW: "  ", OLD: None}):
            r = cm.resolve(env)
            self.assertIsNone(r.id)
            self.assertIn("not set", r.problem)

    def test_an_empty_new_does_not_hide_a_valid_old(self):
        self.assertEqual(cm.resolve({NEW: "", OLD: "8333518753"}).id, ME)

    def test_a_reader_for_values_outside_the_environment(self):
        r = cm.resolve({}, reader=lambda name: {NEW: "8333518753"}.get(name))
        self.assertEqual(r.id, ME)
        r = cm.resolve({OLD: "111222333"}, reader=lambda name: {NEW: "8333518753"}.get(name))
        self.assertIsNone(r.id)                          # environment and file disagree: conflict

    def test_the_result_is_an_int_and_never_a_bool_or_string(self):
        self.assertIs(type(cm.resolve({NEW: "5"}).id), int)

    def test_no_problem_text_ever_carries_an_id(self):
        cases = [{NEW: "8333518753", OLD: "111222333"}, {NEW: "8333518753x"}, {OLD: "8333518753x"}, {NEW: "12ab", OLD: "8333518753"}, {}]
        for env in cases:
            text = cm.resolve(env).problem or ""
            for digits in ("8333518753", "111222333"):
                self.assertNotIn(digits, text, env)

    def test_the_names_are_exported(self):
        self.assertEqual((cm.NEW_NAME, cm.OLD_NAME), (NEW, OLD))


class ReelApprovalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name)
        self.video = self.data / "reel.mp4"
        self.video.write_bytes(b"x" * 2048)
        self.caption = self.data / "caption.txt"
        self.caption.write_text("Caption")

    def env(self, **kw):
        base = {"SHIFT_DATA_DIR": str(self.data), "SHIFT_REEL_ALLOWED_DIRS": str(self.data), "SHIFT_REEL_APPROVAL_DB": str(self.data / "approvals.db")}
        base.update(kw)
        return base

    def test_the_store_opens_with_the_new_variable(self):
        s = ra._store_from(self.env(**{NEW: str(ME)}), lambda: 1_798_000_000.0)
        self.assertEqual(s.approver_id, ME)

    def test_the_store_still_opens_with_the_old_variable(self):
        s = ra._store_from(self.env(**{OLD: str(ME)}), lambda: 1_798_000_000.0)
        self.assertEqual(s.approver_id, ME)

    def test_a_conflict_or_an_invalid_value_refuses_and_names_the_variables(self):
        for env in ({NEW: str(ME), OLD: str(OTHER)}, {NEW: "abc", OLD: str(ME)}, {}):
            with self.assertRaises(ra.ApprovalError) as ctx:
                ra._store_from(self.env(**env), lambda: 1_798_000_000.0)
            self.assertIn(NEW, str(ctx.exception))

    def test_the_same_sealed_database_is_read_by_both_names(self):
        clock = lambda: 1_798_000_000.0
        rc = ra.main(["request", "--key", "reel:t", "--video", str(self.video), "--caption-file", str(self.caption), "--title", "T",
                      "--series", "S", "--duration", "52", "--slot", "2026-12-28T16:00:00-03:00", "--qc-ok"],
                     environ=self.env(**{OLD: str(ME)}), clock=clock)
        self.assertEqual(rc, 0)
        out_old = self._list(self.env(**{OLD: str(ME)}), clock)
        out_new = self._list(self.env(**{NEW: str(ME)}), clock)
        self.assertEqual(out_old, out_new)
        self.assertIn("reel:t", out_new)

    def _list(self, environ, clock):
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            ra.main(["list"], environ=environ, clock=clock)
        return buf.getvalue()


class PluginsShareTheIdentityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name

    def env(self, **kw):
        return dict({"SHIFT_DATA_DIR": self.dir, "SHIFT_SOCIAL_STATE_DIR": self.dir}, **kw)

    def test_both_plugins_open_with_the_new_variable_and_agree(self):
        env = self.env(**{NEW: str(ME)})
        self.assertEqual(reel_plugin.build_store(env).approver_id, ME)
        self.assertEqual(cd_plugin.build_store(env).approver_id, ME)

    def test_both_plugins_still_open_with_the_old_variable(self):
        env = self.env(**{OLD: str(ME)})
        self.assertEqual(reel_plugin.build_store(env).approver_id, ME)
        self.assertEqual(cd_plugin.build_store(env).approver_id, ME)

    def test_a_conflict_or_invalid_value_leaves_both_plugins_inactive(self):
        for env in ({NEW: str(ME), OLD: str(OTHER)}, {NEW: "abc"}, {NEW: "abc", OLD: str(ME)}, {OLD: "abc"}, {}):
            self.assertIsNone(reel_plugin.build_store(self.env(**env)), env)
            self.assertIsNone(cd_plugin.build_store(self.env(**env)), env)

    def test_an_inactive_plugin_says_why(self):
        with self.assertLogs(level="WARNING") as logs:
            self.assertIsNone(cd_plugin.build_store(self.env(**{NEW: str(ME), OLD: str(OTHER)})))
        self.assertTrue(any("conflict" in line for line in logs.output))

    def test_a_missing_resolver_leaves_both_plugins_inactive_instead_of_raising(self):
        import shutil
        for name, mod in (("reel-approval", reel_plugin), ("community-discovery", cd_plugin)):
            with tempfile.TemporaryDirectory() as tmp:
                shutil.copytree(ROOT / "plugins" / name, Path(tmp) / "plugins" / name)
                copy = load("moved_" + name.replace("-", "_"), Path(tmp) / "plugins" / name / "__init__.py")
                os.environ["SHIFT_BOOTSTRAP_DIR"] = str(Path(tmp) / "nowhere")
                try:
                    with self.assertLogs(level="WARNING"):
                        self.assertIsNone(copy.build_store(self.env(**{NEW: str(ME)})), name)
                finally:
                    del os.environ["SHIFT_BOOTSTRAP_DIR"]

    def test_callbacks_stay_independent(self):
        self.assertEqual(reel_plugin.CALLBACK_PATTERN, r"^rv:")
        self.assertEqual(cd_plugin.CALLBACK_PATTERN, r"^cd:")

    def test_a_stranger_is_refused_by_both_even_with_the_new_variable(self):
        env = self.env(**{NEW: str(ME)})
        cd_store = cd_plugin.build_store(env)
        cd_store.propose([dict(name="A", url="https://example.org/a", description="d", why="w", collaboration="c", suggestion="s",
                               source="https://example.org/s", topic="t", kind="community", fit=0.5)])
        got = cd_store.handle_callback("cd:s:1", user_id=OTHER, chat_id=OTHER)
        self.assertIsNone(got.get("account_id"))
        self.assertIsNone(reel_plugin.build_store(env).handle_callback("rv:1:a", user_id=OTHER, chat_id=OTHER, update_id=1).get("request_id"))


class CommunityDiscoveryCliTest(unittest.TestCase):
    def test_the_cli_uses_the_shared_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            reg = cd._registry({"SHIFT_SOCIAL_STATE_DIR": tmp, NEW: str(ME)})
            self.assertEqual(reg.approver_id, ME)
            self.assertEqual(cd._registry({"SHIFT_SOCIAL_STATE_DIR": tmp, OLD: str(ME)}).approver_id, ME)
            self.assertEqual(cd._registry({"SHIFT_SOCIAL_STATE_DIR": tmp, NEW: str(ME), OLD: str(OTHER)}).approver_id, 0)


class PublisherTest(unittest.TestCase):
    def test_the_publisher_reads_the_shared_identity(self):
        text = (ROOT / "scripts" / "shift-instagram-publish.py").read_text()
        self.assertIn("shift-community-manager.py", text)
        self.assertNotIn('environ.get("SHIFT_REEL_APPROVER_ID")', text)


class CronPromptTest(unittest.TestCase):
    def test_the_versioned_prompt_matches_the_new_flow(self):
        doc = (ROOT / "cron" / "shift-community-discovery.cron.md").read_text()
        t = doc.split("```")[1]                       # the prompt block only; the text around it quotes the old one
        for needle in ("shift-community-discovery.py", "propose", "shift-social-growth",
                       "shift-community-management", "comentarios no disponibles por integración"):
            self.assertIn(needle, t)
        for forbidden in ("five relevant accounts", "two concrete collaboration proposals"):
            self.assertNotIn(forbidden, t)
        self.assertNotIn("SHIFT_REEL_APPROVER_ID", t)
        for needle in ("d287eea8df00", "0 10 * * 6", "shift-social-growth", "shift-community-management", "grounded-citations"):
            self.assertIn(needle, doc)


class DocsTest(unittest.TestCase):
    def test_no_active_file_still_names_the_old_variable_as_the_primary(self):
        allowed = {"scripts/shift-community-manager.py", "tests/community_manager_id_test.py"}
        for p in list((ROOT / "scripts").glob("*.py")) + list((ROOT / "plugins").glob("*/__init__.py")):
            rel = str(p.relative_to(ROOT))
            if rel in allowed:
                continue
            self.assertNotIn("SHIFT_REEL_APPROVER_ID", p.read_text(), rel)
        doc = (ROOT.parent / "docs" / "instagram-reels-publishing.md").read_text()
        self.assertIn(NEW, doc)
        self.assertIn(OLD, doc)          # documented once as the transition fallback


if __name__ == "__main__":
    unittest.main()

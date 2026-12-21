"""Reproducibility of the reel render (SHI-374): every external path is declared in one place, `prepare` reports what a clean
install lacks with the exact fix, and no script reads an undeclared path.

    python3 -m unittest hermes-bootstrap/tests/reels_env_test.py
"""
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REELS = Path(__file__).resolve().parent.parent / "reels"
SCRIPTS = REELS / "scripts"
# not part of the render: the Escarlet MCP client runs in the Hermes virtual environment
EXEMPT = {"escarlet_mcp_full.py"}
sys.path.insert(0, str(SCRIPTS))


def load():
    spec = importlib.util.spec_from_file_location("reels_env", SCRIPTS / "reels_env.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fake_tree(root):
    """The smallest data tree that satisfies every file check."""
    d = Path(root)
    for rel in ("cache/voice-lab/mycelia/.venv-spk/bin", "cache/voice-lab/mycelia/ecapa", "lazy-packages/faster_whisper",
                "outputs/reels", "hermes-playwright/chromium_headless_shell-1/chrome-headless-shell-linux-arm64"):
        (d / rel).mkdir(parents=True, exist_ok=True)
    (d / "cache/voice-lab/mycelia/.venv-spk/bin/python").write_text("")
    (d / "cache/voice-lab/mycelia/ecapa/embedding_model.ckpt").write_text("x")
    (d / "hermes-playwright/chromium_headless_shell-1/chrome-headless-shell-linux-arm64/chrome-headless-shell").write_text("")
    return d


class DeclaredPaths(unittest.TestCase):
    def test_no_script_reads_an_undeclared_path(self):
        """Only reels_env.py may name an absolute data path; every other script gets it from there."""
        bad = []
        for f in sorted(SCRIPTS.glob("*.py")):
            if f.name == "reels_env.py" or f.name in EXEMPT:
                continue
            for n, line in enumerate(f.read_text().splitlines(), 1):
                if re.search(r"/opt/(data|hermes|shift-hermes)|cache/scratch|/tmp/|/home/", line):
                    bad.append(f"{f.name}:{n}: {line.strip()[:90]}")
        self.assertEqual(bad, [], "undeclared paths:\n" + "\n".join(bad))

    def test_the_narrator_config_stays_inside_the_declared_data_dirs(self):
        env = load()
        cfg = json.loads((REELS.parent / "voice" / "narrator-D.json").read_text())
        paths = [v for v in json.dumps(cfg).split('"') if v.startswith("/")]
        self.assertTrue(paths)
        for p in paths:
            self.assertTrue(any(p.startswith(root) for root in env.DECLARED_DATA_ROOTS), p)

    def test_nothing_points_at_the_scratch_dir_anywhere_in_the_reel_sources(self):
        hits = [str(f.relative_to(REELS)) for f in REELS.rglob("*")
                if f.is_file() and "node_modules" not in f.parts and f.suffix in (".py", ".json", ".md", ".ts", ".tsx", ".sh")
                and "cache/scratch" in f.read_text(errors="ignore")]
        self.assertEqual(hits, [])


class Prepare(unittest.TestCase):
    def test_an_empty_install_reports_every_missing_item_with_its_fix(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            results = env.checks(env.Paths(Path(d)), which=lambda c: None, narrator_check=lambda: (False, "no reference"))
        missing = {r["name"] for r in results if not r["ok"]}
        for name in ("ffmpeg", "ffprobe", "node", "node_modules", "chromium", "music", "logo", "whisper", "ecapa", "narrator"):
            self.assertIn(name, missing)
        for r in results:
            if not r["ok"]:
                self.assertTrue(r["fix"], f"{r['name']} has no fix")

    def test_a_complete_install_passes(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            tree = fake_tree(d)
            (tree / "hermes-playwright").mkdir(exist_ok=True)
            paths = env.Paths(tree, playwright=tree / "hermes-playwright", music_dir=tree)
            for t in ("track-a.mp3", "track-b.mp3"):
                (tree / t).write_text("x")
            results = env.checks(paths, which=lambda c: f"/usr/bin/{c}", narrator_check=lambda: (True, "ok"),
                                 node_modules=tree, logo=SCRIPTS.parent / "public" / "brand" / "imagotipo-h.svg")
        self.assertEqual([r["name"] for r in results if not r["ok"]], [])

    def test_prepare_exits_non_zero_and_names_the_fix_on_an_empty_data_dir(self):
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, str(SCRIPTS / "reels_env.py"), "prepare"], capture_output=True, text=True,
                               env=dict(os.environ, SHIFT_DATA_DIR=d, PATH="/nonexistent"))
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("MISSING", r.stdout)
        self.assertIn("fix:", r.stdout)

    def test_the_browser_is_found_from_the_declared_playwright_dir_or_the_override(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            tree = fake_tree(d)
            paths = env.Paths(tree, playwright=tree / "hermes-playwright")
            self.assertTrue(env.browser(paths, environ={}).endswith("chrome-headless-shell"))
            self.assertEqual(env.browser(paths, environ={"REEL_BROWSER": "/x/chrome"}), "/x/chrome")
            with self.assertRaises(SystemExit):
                env.browser(env.Paths(Path(d) / "empty", playwright=Path(d) / "empty"), environ={})


class Runtime(unittest.TestCase):
    def test_sync_copies_code_and_keeps_data(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d) / "shift-reels"
            (runtime / "specs" / "x").mkdir(parents=True)
            (runtime / "specs" / "x" / "spec.json").write_text("{}")
            (runtime / "public" / "music").mkdir(parents=True)
            (runtime / "public" / "music" / "track-b.mp3").write_text("keep")
            (runtime / "scripts").mkdir()
            (runtime / "scripts" / "old_only.py").write_text("stale")
            env.sync_runtime(runtime)
            self.assertTrue((runtime / "scripts" / "narration.py").exists())
            self.assertTrue((runtime / "scripts" / "reels_env.py").exists())
            self.assertFalse((runtime / "scripts" / "old_only.py").exists(), "stale code is replaced")
            self.assertEqual((runtime / "specs" / "x" / "spec.json").read_text(), "{}")
            self.assertEqual((runtime / "public" / "music" / "track-b.mp3").read_text(), "keep")
            self.assertTrue((runtime / "public" / "brand" / "imagotipo-h.svg").exists())


class Skill(unittest.TestCase):
    SKILL = (REELS.parent / "content-skills" / "shift-reels-publishing" / "SKILL.md").read_text()

    def test_the_pipeline_starts_with_sync_and_prepare(self):
        pipe = self.SKILL[self.SKILL.index("## Reel pipeline"):]
        first = pipe.index("reels_env.py sync")
        self.assertLess(first, pipe.index("post_to_spec.py"), "sync must come before the first production step")
        self.assertIn("reels_env.py prepare", pipe)
        self.assertLess(pipe.index("reels_env.py prepare"), pipe.index("post_to_spec.py"))

    def test_a_failed_prepare_stops_the_reel_as_needs_human(self):
        self.assertRegex(self.SKILL, r"(?s)prepare.{0,400}needs_human")

    def test_the_skill_never_sends_the_agent_to_a_scratch_directory(self):
        self.assertNotIn("cache/scratch", self.SKILL)


class NarratorConfig(unittest.TestCase):
    def test_a_synced_runtime_finds_the_narrator_config_without_an_environment_variable(self):
        """From the runtime copy the narrator used to look in <data>/voice, which does not exist: only a hand-set
        SHIFT_NARRATOR_CONFIG made it work."""
        env = load()
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d) / "shift-reels"
            env.sync_runtime(runtime)
            self.assertTrue((runtime / "voice" / "narrator-D.json").is_file())
            r = subprocess.run([sys.executable, "-c",
                                "import importlib.util,sys;sp=importlib.util.spec_from_file_location('q',sys.argv[1]);"
                                "m=importlib.util.module_from_spec(sp);sp.loader.exec_module(m);print(m.CONFIG_PATH)",
                                str(runtime / "scripts" / "qwen_narrator.py")],
                               capture_output=True, text=True, env={k: v for k, v in os.environ.items() if k != "SHIFT_NARRATOR_CONFIG"})
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(Path(r.stdout.strip()).is_file(), r.stdout)
            self.assertEqual(Path(r.stdout.strip()).parent, runtime / "voice")

    def test_the_repo_copy_still_finds_its_own_config(self):
        r = subprocess.run([sys.executable, "-c",
                            "import importlib.util,sys;sp=importlib.util.spec_from_file_location('q',sys.argv[1]);"
                            "m=importlib.util.module_from_spec(sp);sp.loader.exec_module(m);print(m.CONFIG_PATH)",
                            str(SCRIPTS / "qwen_narrator.py")],
                           capture_output=True, text=True, env={k: v for k, v in os.environ.items() if k != "SHIFT_NARRATOR_CONFIG"})
        self.assertTrue(Path(r.stdout.strip()).is_file(), r.stdout + r.stderr)


class AuditFindings(unittest.TestCase):
    def test_sync_keeps_files_the_runtime_has_inside_examples(self):
        """The runtime holds backgrounds under examples/<slug>/ that the repo does not have."""
        env = load()
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d) / "shift-reels"
            (runtime / "examples" / "idea-a-votacion").mkdir(parents=True)
            (runtime / "examples" / "idea-a-votacion" / "bg0.jpg").write_text("keep")
            (runtime / "public" / "reels" / "x").mkdir(parents=True)
            (runtime / "public" / "reels" / "x" / "bg0.jpg").write_text("keep")
            env.sync_runtime(runtime)
            self.assertEqual((runtime / "examples" / "idea-a-votacion" / "bg0.jpg").read_text(), "keep")
            self.assertEqual((runtime / "public" / "reels" / "x" / "bg0.jpg").read_text(), "keep")
            self.assertTrue((runtime / "examples" / "idea-a-votacion" / "spec.json").exists(), "repo examples still arrive")

    def test_every_browser_layout_the_old_code_accepted_is_still_found(self):
        env = load()
        for layout in ("chrome-headless-shell-linux-arm64", "chrome-headless-shell-linux64", "chrome-headless-shell-linux-x64"):
            with tempfile.TemporaryDirectory() as d:
                shell = Path(d) / "chromium_headless_shell-9" / layout
                shell.mkdir(parents=True)
                (shell / "chrome-headless-shell").write_text("")
                p = env.Paths(d, playwright=d)
                self.assertTrue(env.browser(p, environ={}).endswith(f"{layout}/chrome-headless-shell"), layout)
                self.assertTrue([r for r in env.checks(p, which=lambda c: c, narrator_check=lambda: (True, "")) if r["name"] == "chromium"][0]["ok"], layout)

    def test_the_chromium_check_and_the_render_name_the_same_binary(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            for v in ("1", "2"):
                sh = Path(d) / f"chromium_headless_shell-{v}" / "chrome-headless-shell-linux-arm64"
                sh.mkdir(parents=True)
                (sh / "chrome-headless-shell").write_text("")
            p = env.Paths(d, playwright=d)
            detail = [r for r in env.checks(p, which=lambda c: c, narrator_check=lambda: (True, "")) if r["name"] == "chromium"][0]["detail"]
            self.assertEqual(detail, env.browser(p, environ={}))

    def test_an_override_that_does_not_exist_is_not_ready(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            p = env.Paths(d, playwright=Path(d) / "none")
            old = os.environ.get("REEL_BROWSER")
            os.environ["REEL_BROWSER"] = "/nonexistent/chrome"
            try:
                r = [r for r in env.checks(p, which=lambda c: c, narrator_check=lambda: (True, "")) if r["name"] == "chromium"][0]
            finally:
                os.environ.pop("REEL_BROWSER") if old is None else os.environ.__setitem__("REEL_BROWSER", old)
            self.assertFalse(r["ok"])

    def test_an_empty_music_file_is_not_ready(self):
        env = load()
        with tempfile.TemporaryDirectory() as d:
            for t in ("track-a.mp3", "track-b.mp3"):
                (Path(d) / t).write_text("")
            p = env.Paths(d, playwright=d, music_dir=d)
            r = [r for r in env.checks(p, which=lambda c: c, narrator_check=lambda: (True, "")) if r["name"] == "music"][0]
            self.assertFalse(r["ok"])

    def test_the_skill_writes_specs_and_backgrounds_to_specs_not_examples(self):
        skill = (REELS.parent / "content-skills" / "shift-reels-publishing" / "SKILL.md").read_text()
        pipe = skill[skill.index("## Reel pipeline"):skill.index("## Video channel limit")]
        self.assertNotIn("--out examples/", pipe)
        self.assertIn("specs/<slug>/", pipe)

    def test_the_readme_does_not_promise_more_than_shift_data_dir_does(self):
        readme = (REELS / "README.md").read_text()
        self.assertNotIn("Se cambia el directorio de datos con `SHIFT_DATA_DIR`.", readme)


if __name__ == "__main__":
    unittest.main()

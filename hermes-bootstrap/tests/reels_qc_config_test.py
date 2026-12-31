"""reel_qc.run read voice/narrator-D.json from HERE.parents[1], which is <repo>/hermes-bootstrap in a checkout but the data
root (/opt/data) in the installed runtime /opt/data/shift-reels/scripts: the QC of a real reel failed there. It must use the
resolution of qwen_narrator.load_config(), which already knows both layouts and SHIFT_NARRATOR_CONFIG."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "reels" / "scripts"
PROBE = ("import importlib.util,sys,json;sys.path.insert(0,sys.argv[1]);import reel_qc;"
         "print(json.dumps(reel_qc.narrator_config()))")


def clean_env(**extra):
    env = {k: v for k, v in os.environ.items() if k != "SHIFT_NARRATOR_CONFIG"}
    env.update(extra)
    return env


def load_reels_env():
    import importlib.util
    s = importlib.util.spec_from_file_location("reels_env", SCRIPTS / "reels_env.py")
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


class NarratorConfigInQc(unittest.TestCase):
    def probe(self, scripts, **env):
        return subprocess.run([sys.executable, "-c", PROBE, str(scripts)], capture_output=True, text=True, env=clean_env(**env))

    def test_from_the_repository(self):
        r = self.probe(SCRIPTS)
        self.assertEqual(r.returncode, 0, r.stderr)
        cfg = json.loads(r.stdout)
        self.assertEqual(Path(cfg["_path"]), SCRIPTS.parents[1] / "voice" / "narrator-D.json")
        self.assertIn("reference", cfg)

    def test_from_a_runtime_laid_out_like_the_server(self):
        """<data>/shift-reels/{scripts,voice} with NO voice directory at <data>, as on the server."""
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            runtime = data / "shift-reels"
            load_reels_env().sync_runtime(runtime)
            self.assertFalse((data / "voice").exists())
            self.assertFalse((data / "narrator-D.json").exists())
            r = self.probe(runtime / "scripts")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(Path(json.loads(r.stdout)["_path"]).resolve(), (runtime / "voice" / "narrator-D.json").resolve())

    def test_the_environment_override_still_wins(self):
        with tempfile.TemporaryDirectory() as d:
            alt = Path(d) / "alt.json"
            alt.write_text(json.dumps({"reference": {"path": "/x.wav"}}))
            r = self.probe(SCRIPTS, SHIFT_NARRATOR_CONFIG=str(alt))
            self.assertEqual(json.loads(r.stdout)["reference"]["path"], "/x.wav")

    def test_run_no_longer_builds_its_own_path(self):
        src = (SCRIPTS / "reel_qc.py").read_text()
        self.assertNotIn('HERE.parents[1] / "voice"', src)
        self.assertIn("narrator_config()", src)


if __name__ == "__main__":
    unittest.main()

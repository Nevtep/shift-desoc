#!/usr/bin/env python3
"""Where the reel render finds everything it needs outside git, in one place (SHI-374).

    reels_env.py prepare   report what a clean install lacks, each with the exact fix; exit 1 if anything is missing
    reels_env.py sync      copy the code from the repo into the runtime directory (data is never touched)

No other script names a data path: they import this module. A reel is produced by `make_reel.py <spec>` after `prepare`
is green; nothing depends on a scratch directory.
"""
import glob
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_REELS = HERE.parent                     # hermes-bootstrap/reels in a checkout, the runtime directory when installed
DATA_DIR = Path(os.environ.get("SHIFT_DATA_DIR", "/opt/data"))
GEMINI_ENV_FILE = DATA_DIR / ".env.gemini-tts"     # key, model and voice id (docs/gemini-tts-config.md)
MAIN_ENV_FILE = DATA_DIR / ".env"                 # holds the two TTS provider selectors
HERMES_PLAYWRIGHT = Path(os.environ.get("SHIFT_PLAYWRIGHT_DIR", "/opt/hermes/.playwright"))
# data roots the narrator configuration may point into (voice/narrator-D.json)
DECLARED_DATA_ROOTS = (f"{DATA_DIR}/voices", f"{DATA_DIR}/cache/voice-lab")
# what `sync` replaces (code, brand), merges (examples) and keeps (specs, music, calendar, node_modules, state)
CODE_DIRS = ("scripts", "src", "public/brand")
MERGED_DIRS = ("examples",)   # repo files are added or updated; whatever else the runtime holds there is kept
CODE_FILES = ("README.md", "package.json", "package-lock.json", "public/logo.png", "public/music/tracks.json")


class Paths:
    """Every external location, derived from one data directory; tests build it on a temporary tree."""

    def __init__(self, data, playwright=None, music_dir=None, runtime=None):
        self.data = Path(data)
        self.runtime = Path(runtime) if runtime else self.data / "shift-reels"
        self.outputs = self.data / "outputs" / "reels"
        self.playwright = Path(playwright) if playwright else self.data / "playwright"
        self.music_dir = Path(music_dir) if music_dir else self.runtime / "public" / "music"
        self.lazy_packages = self.data / "lazy-packages"
        self.spk_dir = self.data / "cache" / "voice-lab" / "mycelia"

    @classmethod
    def from_env(cls):
        return cls(DATA_DIR, playwright=HERMES_PLAYWRIGHT)


def paths():
    return Paths.from_env()


def find_browsers(p):
    """chrome-headless-shell-linux-arm64, -linux64 and -linux-x64, newest last."""
    return sorted(glob.glob(str(p.playwright / "chromium_headless_shell-*" / "chrome-headless-shell-linux*" / "chrome-headless-shell")))


def browser(p=None, environ=None):
    """The headless browser Remotion renders with; REEL_BROWSER overrides it."""
    p = p or paths()
    environ = os.environ if environ is None else environ
    if environ.get("REEL_BROWSER"):
        return environ["REEL_BROWSER"]
    found = find_browsers(p)
    if not found:
        sys.exit("ERROR: no chrome-headless-shell under " + str(p.playwright) + "; run `reels_env.py prepare`, or set REEL_BROWSER")
    return found[-1]


def use_lazy_packages(p=None):
    """Makes the locally installed faster-whisper importable."""
    p = p or paths()
    sys.path.insert(0, str(p.lazy_packages))


def _item(name, ok, detail, fix):
    return {"name": name, "ok": bool(ok), "detail": detail, "fix": "" if ok else fix}


def _narrator_check():
    r = subprocess.run([sys.executable, str(HERE / "qwen_narrator.py"), "check"], capture_output=True, text=True, timeout=120)
    return r.returncode == 0, (r.stdout + r.stderr).strip().splitlines()[-1][:160] if (r.stdout + r.stderr).strip() else ""


def checks(p, which=shutil.which, narrator_check=_narrator_check, node_modules=None, logo=None):
    out = []
    for tool in ("ffmpeg", "ffprobe", "node"):
        path = which(tool)
        out.append(_item(tool, path, path or "not on PATH", f"install {tool} (ffmpeg 7 and node 22 are what the render was approved with)"))
    nm = Path(node_modules) if node_modules else p.runtime / "node_modules"
    out.append(_item("node_modules", nm.is_dir() and any(nm.iterdir()) if nm.is_dir() else False, str(nm),
                     f"cd {p.runtime} && npm ci   (Remotion 4.0.350, from package-lock.json)"))
    override = os.environ.get("REEL_BROWSER")
    shells = find_browsers(p)
    chosen = override if override else (shells[-1] if shells else "not found")
    out.append(_item("chromium", Path(chosen).is_file() if (override or shells) else False, chosen,
                     f"install the Playwright chromium headless shell under {p.playwright}, or set REEL_BROWSER"))
    tracks = json.loads((REPO_REELS / "public" / "music" / "tracks.json").read_text())
    absent = [t["file"] for t in tracks.values()
              if not (p.music_dir / t["file"]).is_file() or (p.music_dir / t["file"]).stat().st_size == 0]
    out.append(_item("music", not absent, "all tracks present" if not absent else "missing: " + ", ".join(absent),
                     f"copy {', '.join(absent) or 'the tracks'} into {p.music_dir} (the licensed files are not in git; tracks.json lists them)"))
    logo_path = Path(logo) if logo else p.runtime / "public" / "brand" / "imagotipo-h.svg"
    out.append(_item("logo", logo_path.is_file(), str(logo_path), f"run `reels_env.py sync` (copies the official logo into {p.runtime})"))
    out.append(_item("whisper", (p.lazy_packages / "faster_whisper").is_dir(), str(p.lazy_packages / "faster_whisper"),
                     f"install faster-whisper into {p.lazy_packages} (pip install --target) and let it cache the `small` model"))
    spk_ok = (p.spk_dir / ".venv-spk" / "bin" / "python").is_file() and (p.spk_dir / "ecapa" / "embedding_model.ckpt").exists()
    out.append(_item("ecapa", spk_ok, str(p.spk_dir),
                     f"create {p.spk_dir}/.venv-spk with speechbrain and torch, and keep spk.py and the ecapa checkpoint there (docs/reels-narrator.md)"))
    ok, detail = narrator_check()
    out.append(_item("narrator", ok, detail, "see docs/reels-narrator.md, section 'What a clean install needs'"))
    return out


def sync_runtime(runtime):
    """Code from the repo into the runtime; specs, music, node_modules, calendar and state stay where they are."""
    runtime = Path(runtime)
    runtime.mkdir(parents=True, exist_ok=True)
    for d in CODE_DIRS:
        src, dst = REPO_REELS / d, runtime / d
        if dst.exists():
            shutil.rmtree(dst)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__"))
    for d in MERGED_DIRS:
        shutil.copytree(REPO_REELS / d, runtime / d, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
    voice_src = REPO_REELS.parent / "voice"
    if voice_src.is_dir():       # in a checkout the voice configuration lives next to reels/, not inside it
        shutil.copytree(voice_src, runtime / "voice", dirs_exist_ok=True)
    for f in CODE_FILES:
        dst = runtime / f
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO_REELS / f, dst)
    return runtime


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "sync":
        target = Path(argv[2]) if len(argv) > 2 else paths().runtime
        sync_runtime(target)
        print("synced", target)
        return 0
    if cmd == "prepare":
        p = paths()
        results = checks(p)
        for r in results:
            print(("ok      " if r["ok"] else "MISSING ") + f"{r['name']:<13} {r['detail']}")
            if not r["ok"]:
                print(f"         fix: {r['fix']}")
        bad = [r for r in results if not r["ok"]]
        print(f"{len(results) - len(bad)} of {len(results)} ready")
        return 1 if bad else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))

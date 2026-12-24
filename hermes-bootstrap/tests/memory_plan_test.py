"""Tests for hermes-bootstrap/scripts/shift-memory-plan.py (SHI-377).

    python3 -m unittest hermes-bootstrap/tests/memory_plan_test.py

Everything runs in temporary directories with synthetic entries and a fake
engram executable. No real memory, pending proposal or Engram store is read.
"""
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
TOOL = REPO / "hermes-bootstrap" / "scripts" / "shift-memory-plan.py"
ODD = REPO / "odd" / "tasks" / "shi-377-memory-consolidation-plan.md"
FIXTURES = REPO / "odd" / "tasks" / "shi-377-plan-files"

SEP = "\n§\n"
LIMITS = {"MEMORY.md": 400, "USER.md": 200}
PCT = {"MEMORY.md": 60, "USER.md": 80}

BASE_MEMORY = [
    "Keep fact alpha: synthetic runtime note one, " + "a" * 60,
    "Drop fact beta: synthetic dated work state, " + "b" * 60,
    "Keep fact gamma: synthetic policy note, " + "c" * 40,
    "Drop fact delta: synthetic duplicate of a skill, " + "d" * 60,
    "Drop fact epsilon: synthetic stale note, " + "e" * 50,
]
TARGET_MEMORY = [BASE_MEMORY[0], BASE_MEMORY[2]]
BASE_USER = [
    "Person one prefers short replies " + "x" * 40,
    "Person two approves on a preview " + "y" * 40,
    "Person three wants caveats first " + "z" * 40,
]
TARGET_USER = [BASE_USER[0], "Person two and three: preview approval, caveats first."]
PENDING_IDS = ["a1b2c3d4", "0f0f0f0f", "deadbeef"]


def sha(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def plan_id_for(base, target):
    return sha("\n".join(sorted(list(base.values()) + list(target.values()))))[:16]


FAKE_ENGRAM = """#!{py}
import json, os, sys
db = os.environ["FAKE_ENGRAM_DB"]
mode = os.environ.get("FAKE_ENGRAM_MODE", "ok")
with open(os.environ["FAKE_ENGRAM_LOG"], "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\\n")
recs = json.load(open(db)) if os.path.exists(db) else []
cmd = sys.argv[1]
if cmd == "save":
    if mode == "fail":
        sys.stderr.write("boom\\n"); sys.exit(1)
    a = sys.argv[2:]
    topic = a[a.index("--topic") + 1]
    recs.append({{"title": a[0], "content": a[1], "topic": topic}})
    json.dump(recs, open(db, "w")); print("Memory saved")
elif cmd == "search":
    q = sys.argv[2]
    hits = [r for r in recs if r["topic"] == q]
    if not hits:
        print('No memories found for: "%s"' % q)
    for r in hits:
        c = r["content"] + (" ALTERED" if mode == "alter" else "")
        print("[learning] %s (topic: %s)\\n%s\\n" % (r["title"], r["topic"], c))
else:
    sys.exit(2)
"""


class Env:
    def __init__(self, test):
        self.root = Path(tempfile.mkdtemp(prefix="memplan-"))
        test.addCleanup(shutil.rmtree, self.root, True)
        self.mem = self.root / "memory"
        self.pend = self.root / "pending"
        self.plan = self.root / "plan"
        self.backup = self.root / "backup" / "b1"
        self.applied = self.root / "applied.json"
        for d in (self.mem, self.pend, self.plan):
            d.mkdir()
        self.base_text = {"MEMORY.md": SEP.join(BASE_MEMORY), "USER.md": SEP.join(BASE_USER)}
        self.target_text = {"MEMORY.md": SEP.join(TARGET_MEMORY), "USER.md": SEP.join(TARGET_USER)}
        for n, t in self.base_text.items():
            (self.mem / n).write_text(t, encoding="utf-8")
            os.chmod(self.mem / n, 0o640)
        for pid in PENDING_IDS:
            (self.pend / (pid + ".json")).write_text(json.dumps({"id": pid, "op": "synthetic"}))
        self.engram = self.root / "engram"
        self.engram.write_text(FAKE_ENGRAM.format(py=sys.executable))
        os.chmod(self.engram, 0o755)
        self.db = self.root / "engram-db.json"
        self.log = self.root / "engram-log.txt"
        self.mode = "ok"
        self.write_plan()

    def write_plan(self, **over):
        base = {n: sha(t) for n, t in self.base_text.items()}
        target = {n: sha(t) for n, t in self.target_text.items()}
        plan = {
            "plan_id": plan_id_for(base, target),
            "base_sha256": base,
            "targets": {"MEMORY.md": "MEMORY.target.md", "USER.md": "USER.target.md"},
            "target_sha256": target,
            "limits": dict(LIMITS),
            "max_percent": dict(PCT),
            "supersedes_pending": list(PENDING_IDS),
            "archive_engram_files": ["MEMORY.md"],
            "engram_project": "synthetic-project",
            "date": "2026-12-24",
        }
        plan.update(over)
        (self.plan / "plan.json").write_text(json.dumps(plan, indent=2))
        for n, fn in plan["targets"].items():
            (self.plan / fn).write_text(self.target_text[n], encoding="utf-8")
        return plan

    def run(self, cmd, *extra, mode=None, expect=None):
        args = [sys.executable, str(TOOL), cmd,
                "--plan-dir", str(self.plan), "--memory-dir", str(self.mem),
                "--pending-dir", str(self.pend), "--backup-dir", str(self.backup),
                "--applied-file", str(self.applied)] + list(extra)
        env = dict(os.environ, SHIFT_ENGRAM_BIN=str(self.engram),
                   FAKE_ENGRAM_DB=str(self.db), FAKE_ENGRAM_LOG=str(self.log),
                   FAKE_ENGRAM_MODE=mode or self.mode)
        p = subprocess.run(args, capture_output=True, text=True, env=env, timeout=60)
        try:
            out = json.loads(p.stdout)
        except ValueError:
            self.fail_out = p
            out = {"_raw": p.stdout, "_err": p.stderr}
        out["_code"] = p.returncode
        return out

    def live(self, name):
        return (self.mem / name).read_bytes()

    def hashes(self):
        return {n: sha(self.live(n)) for n in self.base_text}

    def engram_calls(self):
        if not self.log.exists():
            return []
        return [json.loads(l) for l in self.log.read_text().splitlines()]

    def pending_names(self):
        return sorted(p.name for p in self.pend.iterdir())


class Base(unittest.TestCase):
    def setUp(self):
        self.e = Env(self)

    def archive_ok(self):
        r = self.e.run("archive")
        self.assertEqual(r["_code"], 0, r)
        return r


class CheckTests(Base):
    def test_ok(self):
        r = self.e.run("check")
        self.assertEqual(r["_code"], 0, r)
        self.assertTrue(r["ok"])
        self.assertTrue(r["base_matches"])
        self.assertFalse(r["already_applied"])
        self.assertEqual(r["unlisted_pending"], [])

    def test_drift(self):
        (self.e.mem / "USER.md").write_text("changed by someone else")
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertFalse(r["ok"])
        self.assertFalse(r["base_matches"])
        self.assertIn("USER.md", r["drifted"])

    def test_bad_plan_id(self):
        self.e.write_plan(plan_id="0123456789abcdef")
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertFalse(r["ok"])
        self.assertTrue(any("plan_id" in p for p in r["problems"]))

    def test_target_hash_mismatch(self):
        (self.e.plan / "USER.target.md").write_text("tampered")
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertTrue(any("target_sha256" in p for p in r["problems"]))

    def test_over_limit(self):
        self.e.target_text["MEMORY.md"] = SEP.join(TARGET_MEMORY + ["q" * 400])
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertTrue(any("limit" in p for p in r["problems"]))

    def test_over_max_percent(self):
        # 300 chars: under the 400 limit, over 60 percent (240)
        self.e.target_text["MEMORY.md"] = SEP.join(TARGET_MEMORY + ["q" * 120])
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertTrue(any("max_percent" in p for p in r["problems"]))

    def test_characters_not_bytes(self):
        # 150 multibyte chars = 300 bytes: fine by characters (limit 200 * 80% = 160)
        self.e.target_text["USER.md"] = "é" * 150
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 0, r)

    def test_empty_entry(self):
        self.e.target_text["USER.md"] = SEP.join(["one entry", "", "another"])
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertTrue(any("empty" in p for p in r["problems"]))

    def test_duplicate_entry(self):
        self.e.target_text["USER.md"] = SEP.join(["same entry", "same entry"])
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertTrue(any("duplicate" in p for p in r["problems"]))

    def test_unlisted_pending(self):
        (self.e.pend / "12345678.json").write_text("{}")
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertEqual(r["unlisted_pending"], ["12345678"])

    def test_listed_pending_missing(self):
        (self.e.pend / "deadbeef.json").unlink()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1)
        self.assertEqual(r["missing_pending"], ["deadbeef"])

    def test_usage_error(self):
        p = subprocess.run([sys.executable, str(TOOL), "check"], capture_output=True, text=True)
        self.assertEqual(p.returncode, 2)


class ArchiveTests(Base):
    def test_ok_receipt_and_backup(self):
        r = self.archive_ok()
        self.assertTrue(r["ok"])
        b = self.e.backup
        self.assertEqual(stat.S_IMODE(b.stat().st_mode), 0o700)
        for n in ("MEMORY.md", "USER.md"):
            self.assertEqual((b / n).read_bytes(), self.e.live(n))
            self.assertEqual(stat.S_IMODE((b / n).stat().st_mode), 0o600)
        for pid in PENDING_IDS:
            self.assertTrue((b / "pending" / (pid + ".json")).exists())
        sums = (b / "SHA256SUMS").read_text()
        self.assertIn(sha(self.e.live("MEMORY.md")), sums)
        rc = json.loads((b / "archive-receipt.json").read_text())
        self.assertEqual(rc["plan_id"], json.loads((self.e.plan / "plan.json").read_text())["plan_id"])
        self.assertEqual(stat.S_IMODE((b / "archive-receipt.json").stat().st_mode), 0o600)
        # three removed MEMORY entries -> three Engram entries, read back
        statuses = [x["status"] for x in rc["entries"] if x["file"] == "MEMORY.md"]
        self.assertEqual(statuses, ["saved"] * 3)
        self.assertEqual(len(json.loads(self.e.db.read_text())), 3)
        topics = sorted(x["topic"] for x in json.loads(self.e.db.read_text()))
        self.assertEqual(topics[0], "memory/archive/2026-12-24/1")

    def test_save_command_shape(self):
        self.archive_ok()
        save = [c for c in self.e.engram_calls() if c[0] == "save"][0]
        for tok in ("--type", "learning", "--project", "synthetic-project",
                    "--scope", "project", "--topic"):
            self.assertIn(tok, save)

    def test_private_only_files_never_sent(self):
        self.archive_ok()
        sent = self.e.db.read_text()
        for entry in BASE_USER:
            self.assertNotIn(entry, sent)
        for c in self.e.engram_calls():
            self.assertFalse(any("Person" in a for a in c))
        rc = json.loads((self.e.backup / "archive-receipt.json").read_text())
        priv = [x for x in rc["entries"] if x["file"] == "USER.md"]
        self.assertEqual([x["status"] for x in priv], ["private_only"] * 2)

    def test_engram_failure_no_receipt(self):
        r = self.e.run("archive", mode="fail")
        self.assertEqual(r["_code"], 1)
        self.assertFalse(r["ok"])
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())

    def test_readback_mismatch_no_receipt(self):
        r = self.e.run("archive", mode="alter")
        self.assertEqual(r["_code"], 1)
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())

    def test_idempotent(self):
        self.archive_ok()
        saves1 = len([c for c in self.e.engram_calls() if c[0] == "save"])
        r2 = self.archive_ok()
        saves2 = len([c for c in self.e.engram_calls() if c[0] == "save"])
        self.assertEqual(saves1, saves2)
        self.assertEqual(len(json.loads(self.e.db.read_text())), 3)
        self.assertIn("already_present", [x["status"] for x in r2["entries"]])

    def test_refuses_when_check_fails(self):
        (self.e.mem / "USER.md").write_text("drifted")
        r = self.e.run("archive")
        self.assertEqual(r["_code"], 1)
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())
        self.assertEqual(self.e.engram_calls(), [])


class ApplyTests(Base):
    def test_refuses_without_receipt(self):
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1)
        self.assertIn("receipt", json.dumps(r))
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})

    def test_refuses_stale_base(self):
        self.archive_ok()
        (self.e.mem / "MEMORY.md").write_text("someone wrote this later")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1)
        self.assertEqual(self.e.live("MEMORY.md"), b"someone wrote this later")

    def test_refuses_tampered_backup(self):
        self.archive_ok()
        os.chmod(self.e.backup / "USER.md", 0o600)
        (self.e.backup / "USER.md").write_text("tampered")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1)
        self.assertEqual(self.e.live("USER.md").decode(), self.e.base_text["USER.md"])

    def test_dry_run_writes_nothing(self):
        self.archive_ok()
        r = self.e.run("apply", "--supersede")
        self.assertEqual(r["_code"], 0, r)
        self.assertTrue(r["dry_run"])
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.base_text["MEMORY.md"])
        self.assertFalse(self.e.applied.exists())
        self.assertEqual(self.e.pending_names(), sorted(p + ".json" for p in PENDING_IDS))

    def test_apply_writes_both_and_is_idempotent(self):
        self.archive_ok()
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "applied")
        for n, t in self.e.target_text.items():
            self.assertEqual(self.e.live(n).decode(), t)
        rec = json.loads(self.e.applied.read_text())
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        self.assertIn(pid, json.dumps(rec))
        self.assertEqual(stat.S_IMODE(self.e.applied.stat().st_mode), 0o600)
        after = self.e.hashes()
        r2 = self.e.run("apply", "--yes")
        self.assertEqual(r2["_code"], 0)
        self.assertEqual(r2["status"], "already_applied")
        self.assertEqual(self.e.hashes(), after)
        self.assertEqual(self.e.pending_names(), sorted(p + ".json" for p in PENDING_IDS))

    def test_mode_preserved(self):
        self.archive_ok()
        self.e.run("apply", "--yes")
        self.assertEqual(stat.S_IMODE((self.e.mem / "MEMORY.md").stat().st_mode), 0o640)

    @unittest.skipIf(os.geteuid() == 0, "root ignores directory permissions")
    def test_second_write_failure_rolls_back_first(self):
        self.archive_ok()
        other = self.e.root / "other"
        other.mkdir()
        real = other / "USER.md"
        shutil.move(str(self.e.mem / "USER.md"), real)
        os.symlink(real, self.e.mem / "USER.md")
        os.chmod(other, 0o500)
        self.addCleanup(os.chmod, other, 0o700)
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.base_text["MEMORY.md"])
        self.assertEqual(self.e.live("USER.md").decode(), self.e.base_text["USER.md"])
        self.assertTrue(r.get("rolled_back"))
        self.assertFalse(self.e.applied.exists() and "plans" in self.e.applied.read_text()
                         and json.loads(self.e.applied.read_text()).get("plans"))

    def test_supersede_moves_and_records(self):
        self.archive_ok()
        r = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.pending_names(), [])
        for pid in PENDING_IDS:
            self.assertTrue((self.e.backup / "superseded" / (pid + ".json")).exists())
        rec = json.loads(self.e.applied.read_text())
        self.assertIn("a1b2c3d4", json.dumps(rec))

    def test_without_supersede_queue_untouched(self):
        self.archive_ok()
        self.e.run("apply", "--yes")
        self.assertEqual(self.e.pending_names(), sorted(p + ".json" for p in PENDING_IDS))

    def _hold_lock(self, name, seconds):
        fd = os.open(self.e.mem / (name + ".lock"), os.O_CREAT | os.O_RDWR, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)
        def release():
            time.sleep(seconds)
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
        t = threading.Thread(target=release)
        t.start()
        return t

    def test_lock_held_refuses_without_corruption(self):
        self.archive_ok()
        t = self._hold_lock("USER.md", 2.0)
        try:
            r = self.e.run("apply", "--yes", "--lock-timeout", "0.3")
        finally:
            t.join()
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.hashes(), {n: sha(x) for n, x in self.e.base_text.items()})

    def test_lock_held_briefly_apply_waits(self):
        self.archive_ok()
        t = self._hold_lock("MEMORY.md", 0.6)
        try:
            r = self.e.run("apply", "--yes", "--lock-timeout", "10")
        finally:
            t.join()
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.target_text["MEMORY.md"])


class RestoreTests(Base):
    def applied_state(self, supersede=True):
        self.archive_ok()
        args = ["--yes"] + (["--supersede"] if supersede else [])
        self.assertEqual(self.e.run("apply", *args)["_code"], 0)

    def test_restore_byte_identical(self):
        before = self.e.hashes()
        pend_before = {p.name: p.read_bytes() for p in self.e.pend.iterdir()}
        self.applied_state()
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.hashes(), before)
        self.assertEqual({p.name: p.read_bytes() for p in self.e.pend.iterdir()}, pend_before)
        self.assertEqual(json.loads(self.e.applied.read_text()).get("plans", {}), {})

    def test_restore_dry_run(self):
        self.applied_state()
        after = self.e.hashes()
        r = self.e.run("restore")
        self.assertEqual(r["_code"], 0)
        self.assertTrue(r["dry_run"])
        self.assertEqual(self.e.hashes(), after)
        self.assertEqual(self.e.pending_names(), [])

    def test_restore_refuses_corrupted_backup(self):
        self.applied_state()
        os.chmod(self.e.backup / "MEMORY.md", 0o600)
        (self.e.backup / "MEMORY.md").write_text("corrupt")
        after = self.e.hashes()
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1)
        self.assertEqual(self.e.hashes(), after)

    def test_reapply_after_restore(self):
        self.applied_state()
        self.assertEqual(self.e.run("restore", "--yes")["_code"], 0)
        r = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "applied")
        self.assertEqual(self.e.live("USER.md").decode(), self.e.target_text["USER.md"])

    def test_end_to_end_hashes(self):
        original = self.e.hashes()
        self.assertEqual(self.e.run("check")["_code"], 0)
        self.archive_ok()
        self.assertEqual(self.e.run("apply", "--yes", "--supersede")["_code"], 0)
        self.assertEqual(self.e.hashes(),
                         {n: sha(t) for n, t in self.e.target_text.items()})
        self.assertEqual(self.e.run("restore", "--yes")["_code"], 0)
        self.assertEqual(self.e.hashes(), original)


class PrivacyAndFixtureTests(unittest.TestCase):
    """ODD T5: the public plan fixtures and the ODD carry synthetic content only."""

    def public_files(self):
        files = [ODD] + sorted(p for p in FIXTURES.iterdir() if p.is_file())
        self.assertGreater(len(files), 2)
        return files

    def test_no_private_path_handle_or_hash(self):
        for f in self.public_files():
            text = f.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"/opt/data", f.name)
            self.assertNotRegex(text, r"(?<![\w.])@\w{5,}", f.name)
            self.assertNotRegex(text, r"(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])", f.name)

    def test_fixture_plan_shape_and_targets(self):
        plan = json.loads((FIXTURES / "plan.json").read_text())
        for key in ("plan_id", "base_sha256", "targets", "target_sha256", "limits",
                    "max_percent", "supersedes_pending", "archive_engram_files",
                    "engram_project", "date"):
            self.assertIn(key, plan)
        for name, fn in plan["targets"].items():
            text = (FIXTURES / fn).read_text(encoding="utf-8")
            if text.endswith("\n"):
                text = text[:-1]
            entries = text.split(SEP)
            self.assertTrue(all(e.strip() for e in entries))
            self.assertEqual(len(entries), len(set(entries)))
            self.assertLessEqual(len(text), plan["limits"][name] * plan["max_percent"][name] // 100)


if __name__ == "__main__":
    unittest.main()

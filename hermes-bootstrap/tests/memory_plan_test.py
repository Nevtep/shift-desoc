"""Tests for hermes-bootstrap/scripts/shift-memory-plan.py (SHI-377).

    python3 -m unittest hermes-bootstrap/tests/memory_plan_test.py

Everything runs in temporary directories with synthetic entries and a fake
engram executable. No real memory, pending proposal or Engram store is read.
"""
import contextlib
import fcntl
import hashlib
import importlib.util
import io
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
from unittest import mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
TOOL = Path(os.environ.get("MEMORY_PLAN_TOOL") or REPO / "hermes-bootstrap" / "scripts" / "shift-memory-plan.py")
TOOL_SRC = REPO / "hermes-bootstrap" / "scripts" / "shift-memory-plan.py"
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


PLAN_ID_KEYS = ("archive_engram_files", "base_sha256", "date", "engram_project", "limits",
                "max_percent", "supersedes_pending", "target_sha256", "targets")


def plan_id_for(plan):
    """First 16 hex of sha256 over the canonical JSON of the plan without plan_id."""
    body = {k: plan[k] for k in PLAN_ID_KEYS}
    return sha(json.dumps(body, sort_keys=True, separators=(",", ":")))[:16]


def load_mod():
    spec = importlib.util.spec_from_file_location("shift_memory_plan_under_test", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def patched(obj, name, value):
    return mock.patch.object(obj, name, value)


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
    pos, i = [], 0
    while i < len(a):
        if a[i] in ("--type", "--project", "--scope", "--topic", "--org"):
            i += 2
            continue
        if a[i].startswith("-"):
            sys.stderr.write("engram: unknown save flag: %s\\n" % a[i]); sys.exit(1)
        pos.append(a[i]); i += 1
    topic = a[a.index("--topic") + 1]
    recs.append({{"title": pos[0], "content": pos[1], "topic": topic, "project": a[a.index("--project") + 1]}})
    json.dump(recs, open(db, "w")); print("Memory saved")
elif cmd == "search":
    q = sys.argv[2]
    hits = [r for r in recs if r["topic"] == q]
    if not hits:
        print('No memories found for: "%s"' % q)
    for r in hits:
        print("[learning] %s (topic: %s)\\n%s\\n" % (r["title"], r["topic"], r["content"][:20]))
elif cmd == "export":
    if mode == "export_fail":
        sys.stderr.write("export boom\\n"); sys.exit(1)
    a = sys.argv[2:]
    path = a[0]
    proj = a[a.index("--project") + 1] if "--project" in a else "default"
    out = []
    for r in recs:
        c = r["content"] + (" ALTERED" if mode == "alter" else "")
        o = {{"topic_key": r["topic"], "content": c, "project": r.get("project", "synthetic-project"),
              "scope": "project", "type": "learning"}}
        if r.get("deleted"):
            o["deleted_at"] = "2026-12-24 00:00:00"
        out.append(o)
    if mode == "wrong_project":
        for o in out:
            o["project"] = "other-project"
    if mode == "dup_export":
        out = out + out
    json.dump({{"version": "1", "observations": out}}, open(path, "w"))
    with open(os.environ["FAKE_ENGRAM_LOG"] + ".exportpaths", "a") as f:
        f.write(path + "\\n")
    print("Exported to " + path)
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
        self.mod = load_mod()
        self.write_plan()

    def write_plan(self, **over):
        base = {n: sha(t) for n, t in self.base_text.items()}
        target = {n: sha(t) for n, t in self.target_text.items()}
        plan = {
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
        if "plan_id" not in over:
            plan["plan_id"] = plan_id_for(plan)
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

    def run_inproc(self, cmd, *extra, mode=None):
        """Same as run() but in this process, so a test can patch the tool module."""
        mod = self.mod
        argv = [cmd, "--plan-dir", str(self.plan), "--memory-dir", str(self.mem),
                "--pending-dir", str(self.pend), "--backup-dir", str(self.backup),
                "--applied-file", str(self.applied)] + list(extra)
        env = dict(SHIFT_ENGRAM_BIN=str(self.engram), FAKE_ENGRAM_DB=str(self.db),
                   FAKE_ENGRAM_LOG=str(self.log), FAKE_ENGRAM_MODE=mode or self.mode)
        buf = io.StringIO()
        with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(buf):
            code = mod.main(argv)
        out = json.loads(buf.getvalue())
        out["_code"] = code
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
        self.e.write_plan(plan_id="feedfacefeedface")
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


class ReadBackFromFullExportTests(Base):
    """Read-back uses `engram export`, which carries the full content; `engram search` is
    only an excerpt and must never decide existence or integrity."""

    def exports(self):
        f = Path(str(self.e.log) + ".exportpaths")
        return f.read_text().split() if f.exists() else []

    def test_long_entry_is_verified_exactly_not_by_excerpt(self):
        r = self.archive_ok()
        self.assertTrue(r["ok"])
        self.assertEqual([c[0] for c in self.e.engram_calls()].count("search"), 0)
        self.assertGreater(len([c for c in self.e.engram_calls() if c[0] == "export"]), 0)

    def test_altered_content_is_a_mismatch_even_when_the_prefix_matches(self):
        r = self.e.run("archive", mode="alter")
        self.assertEqual(r["_code"], 1)
        self.assertIn("read-back mismatch", r["refusal"])
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())

    def test_same_content_in_another_project_does_not_count(self):
        self.archive_ok()
        r = self.e.run("archive", mode="wrong_project")
        self.assertEqual(r["_code"], 1)
        self.assertFalse(r["ok"])

    def test_same_content_under_another_topic_does_not_count(self):
        db = self.e.db
        db.write_text(json.dumps([{"title": "t", "content": "x", "topic": "memory/archive/2026-12-24/other",
                                   "project": "synthetic-project"}]))
        r = self.archive_ok()
        self.assertEqual([x["status"] for x in r["entries"] if x["file"] == "MEMORY.md"], ["saved"] * 3)

    def test_deleted_record_does_not_count_as_present(self):
        self.archive_ok()
        recs = json.loads(self.e.db.read_text())
        for x in recs:
            x["deleted"] = True
        self.e.db.write_text(json.dumps(recs))
        saves = len([c for c in self.e.engram_calls() if c[0] == "save"])
        self.e.run("archive")
        self.assertGreater(len([c for c in self.e.engram_calls() if c[0] == "save"]), saves)

    def test_retry_after_a_partial_run_does_not_duplicate_the_first_entry(self):
        # entry 1 already archived with exact content, entries 2 and 3 not yet
        planned = self.e.mod.planned_entries(
            json.loads((self.e.plan / "plan.json").read_text()),
            {n: self.e.base_text[n] for n in self.e.base_text}, self.e.target_text)
        first = [p for p in planned if p["engram"]][0]
        self.e.db.write_text(json.dumps([{"title": "Memory archive", "content": first["text"],
                                          "topic": first["topic"], "project": "synthetic-project"}]))
        r = self.archive_ok()
        st = [x["status"] for x in r["entries"] if x["file"] == "MEMORY.md"]
        self.assertEqual(st, ["already_present", "saved", "saved"])
        self.assertEqual(len(json.loads(self.e.db.read_text())), 3)

    def test_duplicate_record_with_the_same_topic_is_refused(self):
        self.archive_ok()
        r = self.e.run("archive", mode="dup_export")
        self.assertEqual(r["_code"], 1)
        self.assertIn("more than one", r["refusal"])

    def test_export_failure_is_a_refusal_not_a_traceback(self):
        r = self.e.run("archive", mode="export_fail")
        self.assertEqual(r["_code"], 1)
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())
        self.assertNotIn("Traceback", r.get("_err", ""))

    def test_exports_are_private_and_removed_after_success_and_after_failure(self):
        for mode in ("ok", "export_fail", "alter"):
            self.e.run("archive", mode=mode)
        paths = self.exports()
        self.assertGreater(len(paths), 0)
        for path in paths:
            self.assertFalse(os.path.exists(path), path)
            self.assertFalse(os.path.exists(os.path.dirname(path)), path)

    def test_export_is_created_private(self):
        seen = {}
        real = self.e.mod.engram
        def spy(cmd_args):
            if cmd_args and cmd_args[0] == "export":
                d = os.path.dirname(cmd_args[1])
                seen["dir"] = stat.S_IMODE(os.stat(d).st_mode)
            return real(cmd_args)
        with mock.patch.object(self.e.mod, "engram", spy):
            self.e.run_inproc("archive")
        self.assertEqual(seen["dir"], 0o700)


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

    def test_second_write_failure_rolls_back_first(self):
        if os.geteuid() == 0:
            self.skipTest("root ignores directory permissions")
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


class PlanIdTests(Base):
    def test_plan_id_covers_the_whole_plan(self):
        orig = json.loads((self.e.plan / "plan.json").read_text())
        changes = {
            "date": "2026-12-25",
            "engram_project": "another-project",
            "limits": {"MEMORY.md": 401, "USER.md": 200},
            "max_percent": {"MEMORY.md": 61, "USER.md": 80},
            "supersedes_pending": ["a1b2c3d4"],
            "archive_engram_files": ["MEMORY.md", "USER.md"],
            "targets": {"MEMORY.md": "USER.target.md", "USER.md": "MEMORY.target.md"},
        }
        for key, val in changes.items():
            with self.subTest(key=key):
                self.e.write_plan(plan_id=orig["plan_id"], **{key: val})
                r = self.e.run("check")
                self.assertEqual(r["_code"], 1, r)
                self.assertFalse(r["plan_id_valid"])
                self.assertTrue(any("plan_id" in p for p in r["problems"]), r)

    def test_swapped_base_and_target_give_another_id(self):
        orig = json.loads((self.e.plan / "plan.json").read_text())
        swapped = dict(orig, base_sha256=orig["target_sha256"], target_sha256=orig["base_sha256"])
        self.assertNotEqual(plan_id_for(orig), plan_id_for(swapped))
        self.e.write_plan(plan_id=orig["plan_id"], base_sha256=orig["target_sha256"],
                          target_sha256=orig["base_sha256"])
        r = self.e.run("check")
        self.assertFalse(r["plan_id_valid"])

    def test_plan_id_stable_when_unchanged(self):
        r = self.e.run("check")
        self.assertTrue(r["plan_id_valid"])


class PlanLoadTests(Base):
    def test_bad_pending_ids_refused_at_load(self):
        for bad in ("../x", "/etc/passwd", "A1B2C3D4", "a1b2c3d4\n", "a1b2c3d", "a1b2c3d45"):
            with self.subTest(pid=bad):
                self.e.write_plan(supersedes_pending=[bad])
                for cmd in ("check", "apply", "restore"):
                    r = self.e.run(cmd)
                    self.assertEqual(r["_code"], 1, (cmd, r))
                    self.assertIn("bad pending id", r.get("refusal", ""), (cmd, r))


class CrlfTests(Base):
    def test_crlf_target_refused(self):
        self.e.target_text["USER.md"] = SEP.replace("\n", "\r\n").join(TARGET_USER)
        self.e.write_plan()
        r = self.e.run("check")
        self.assertEqual(r["_code"], 1, r)
        self.assertTrue(any("CRLF" in p for p in r["problems"]), r)

    def test_crlf_live_file_refused(self):
        self.e.base_text["MEMORY.md"] = SEP.replace("\n", "\r\n").join(BASE_MEMORY)
        (self.e.mem / "MEMORY.md").write_bytes(self.e.base_text["MEMORY.md"].encode())
        self.e.write_plan()
        r = self.e.run("archive")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("CRLF", json.dumps(r))
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())
        self.assertEqual(self.e.engram_calls(), [])


class DashEntryTests(Base):
    def test_entry_starting_with_dash_refused_before_anything(self):
        self.e.base_text["MEMORY.md"] = SEP.join(["- dashed removed entry"] + BASE_MEMORY)
        (self.e.mem / "MEMORY.md").write_text(self.e.base_text["MEMORY.md"], encoding="utf-8")
        self.e.write_plan()
        r = self.e.run("archive")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("starts with", r["refusal"])
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())
        self.assertEqual([c for c in self.e.engram_calls() if c[0] == "save"], [])

    def test_dash_in_a_private_only_file_is_fine(self):
        self.e.base_text["USER.md"] = SEP.join(["- dashed private entry"] + BASE_USER)
        (self.e.mem / "USER.md").write_text(self.e.base_text["USER.md"], encoding="utf-8")
        self.e.write_plan()
        r = self.e.run("archive")
        self.assertEqual(r["_code"], 0, r)

    def test_fake_engram_really_rejects_a_dash_positional(self):
        p = subprocess.run([str(self.e.engram), "save", "title", "-x", "--topic", "t"],
                           capture_output=True, text=True,
                           env=dict(os.environ, FAKE_ENGRAM_DB=str(self.e.db),
                                    FAKE_ENGRAM_LOG=str(self.e.log)))
        self.assertEqual(p.returncode, 1)


class B1ApplyRollbackTests(Base):
    def test_failure_after_replace_rolls_back_the_replaced_file(self):
        self.archive_ok()
        real = self.e.mod.atomic_write
        calls = []

        def flaky(path, data):
            real(path, data)
            calls.append(path)
            if len(calls) == 1:
                raise OSError("directory fsync failed after rename")

        with patched(self.e.mod, "atomic_write", flaky):
            r = self.e.run_inproc("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})
        self.assertIs(r["rolled_back"], True)
        self.assertIn("MEMORY.md", r["restored"])
        self.assertFalse(self.e.applied.exists()
                         and json.loads(self.e.applied.read_text()).get("plans"))

    def test_rollback_that_cannot_be_verified_is_reported(self):
        self.archive_ok()
        real = self.e.mod.atomic_write
        calls = []

        def broken(path, data):
            calls.append(path)
            if len(calls) == 1:
                real(path, data)
                raise OSError("fsync failed after rename")
            raise OSError("disk gone")  # every rollback write fails

        with patched(self.e.mod, "atomic_write", broken):
            r = self.e.run_inproc("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIs(r["rolled_back"], False)
        self.assertIn("MEMORY.md", r["rollback_failed"])
        self.assertFalse(self.e.applied.exists()
                         and json.loads(self.e.applied.read_text()).get("plans"))

    def test_target_hash_verified_after_write(self):
        self.archive_ok()
        real = self.e.mod.atomic_write
        calls = []

        def corrupt_first(path, data):
            calls.append(path)
            real(path, b"not the target" if len(calls) == 1 else data)

        with patched(self.e.mod, "atomic_write", corrupt_first):
            r = self.e.run_inproc("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("target", r["refusal"])
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})

    def test_drift_under_the_lock_refused(self):
        self.archive_ok()
        real = self.e.mod.check_receipt

        def sneaky(args, plan, *a, **k):
            out = real(args, plan, *a, **k)
            (self.e.mem / "USER.md").write_text("someone wrote after the checks")
            return out

        with patched(self.e.mod, "check_receipt", sneaky):
            r = self.e.run_inproc("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.live("USER.md"), b"someone wrote after the checks")
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.base_text["MEMORY.md"])


class M1ResumableApplyTests(Base):
    def interrupted(self, which="MEMORY.md"):
        """Simulate a kill between the two replaces: one file target, one base."""
        self.archive_ok()
        (self.e.mem / which).write_text(self.e.target_text[which], encoding="utf-8")

    def test_mixed_state_apply_finishes_the_job(self):
        self.interrupted("MEMORY.md")
        stray = self.e.mem / ".plan-tmp-abc123"
        stray.write_text("half written")
        other = self.e.mem / ".tmp-not-ours"
        other.write_text("keep me")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "applied")
        self.assertTrue(r.get("resumed"))
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.target_text.items()})
        self.assertFalse(stray.exists())
        self.assertTrue(other.exists())
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        self.assertIn(pid, json.loads(self.e.applied.read_text())["plans"])

    def test_mixed_state_other_file_order(self):
        self.interrupted("USER.md")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.target_text.items()})

    def test_all_target_but_not_recorded_gets_recorded(self):
        self.archive_ok()
        for n, t in self.e.target_text.items():
            (self.e.mem / n).write_text(t, encoding="utf-8")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "applied")
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        rec = json.loads(self.e.applied.read_text())["plans"][pid]
        self.assertEqual(rec["after_sha256"], json.loads((self.e.plan / "plan.json").read_text())["target_sha256"])

    def test_foreign_content_is_still_drift(self):
        self.interrupted("MEMORY.md")
        (self.e.mem / "USER.md").write_text("someone else wrote this")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.live("USER.md"), b"someone else wrote this")
        self.assertFalse(self.e.applied.exists())

    def test_foreign_content_in_the_target_file_too(self):
        self.archive_ok()
        (self.e.mem / "MEMORY.md").write_text("neither base nor target")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)

    def test_dry_run_on_interrupted_state_writes_nothing(self):
        self.interrupted("MEMORY.md")
        stray = self.e.mem / ".plan-tmp-abc123"
        stray.write_text("half written")
        r = self.e.run("apply")
        self.assertEqual(r["_code"], 0, r)
        self.assertTrue(r["dry_run"])
        self.assertTrue(stray.exists())
        self.assertEqual(self.e.live("USER.md").decode(), self.e.base_text["USER.md"])
        self.assertFalse(self.e.applied.exists())

    def test_restore_returns_both_to_base_after_interruption(self):
        self.interrupted("MEMORY.md")
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})


class M3PendingChangedTests(Base):
    def test_apply_refuses_when_a_pending_proposal_changed_after_archive(self):
        self.archive_ok()
        (self.e.pend / "a1b2c3d4.json").write_text('{"id": "a1b2c3d4", "op": "edited"}')
        r = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("pending changed since archive: a1b2c3d4", r["refusal"])
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})
        self.assertIn("a1b2c3d4.json", self.e.pending_names())

    def test_restore_restores_what_it_can_and_lists_the_rest(self):
        self.archive_ok()
        self.assertEqual(self.e.run("apply", "--yes", "--supersede")["_code"], 0)
        bad = self.e.backup / "superseded" / "deadbeef.json"
        os.chmod(bad, 0o600)
        bad.write_text("corrupt copy")
        r = self.e.run("restore", "--yes")
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(r["status"], "restored_partial")
        self.assertEqual([x["id"] for x in r["pending_not_restored"]], ["deadbeef"])
        self.assertEqual(self.e.pending_names(), ["0f0f0f0f.json", "a1b2c3d4.json"])


class M4SupersedeFailureTests(Base):
    def test_supersede_failure_is_reported_and_a_rerun_finishes(self):
        self.archive_ok()
        real = self.e.mod.backup_file

        def failing(src, dest):
            if "deadbeef" in str(dest):
                raise PermissionError("queue not writable")
            return real(src, dest)

        with patched(self.e.mod, "backup_file", failing):
            r = self.e.run_inproc("apply", "--yes", "--supersede")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(r["not_moved"], ["deadbeef"])
        self.assertEqual(sorted(r["superseded"]), ["0f0f0f0f", "a1b2c3d4"])
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.target_text["MEMORY.md"])
        self.assertEqual(self.e.pending_names(), ["deadbeef.json"])
        r2 = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r2["_code"], 0, r2)
        self.assertEqual(self.e.pending_names(), [])
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        rec = json.loads(self.e.applied.read_text())["plans"][pid]
        self.assertEqual(sorted(rec["superseded"]), sorted(PENDING_IDS))
        self.assertTrue((self.e.backup / "superseded" / "deadbeef.json").exists())
        # and then it really is a no-op
        r3 = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r3["_code"], 0)
        self.assertEqual(r3["status"], "already_applied")

    def test_rerun_without_supersede_leaves_the_queue(self):
        self.archive_ok()
        self.e.run("apply", "--yes")
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["status"], "already_applied")
        self.assertEqual(len(self.e.pending_names()), 3)

    def test_rerun_supersede_refuses_a_changed_proposal(self):
        self.archive_ok()
        self.e.run("apply", "--yes")
        (self.e.pend / "deadbeef.json").write_text("changed later")
        r = self.e.run("apply", "--yes", "--supersede")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("pending changed since archive", r["refusal"])
        self.assertIn("deadbeef.json", self.e.pending_names())


class ReceiptTests(Base):
    def rewrite_receipt(self, fn):
        path = self.e.backup / "archive-receipt.json"
        rc = json.loads(path.read_text())
        fn(rc)
        os.chmod(path, 0o600)
        path.write_text(json.dumps(rc))

    def apply_refused(self, what):
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1, (what, r))
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})
        return r

    def test_receipt_of_another_plan(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc.update(plan_id="feedfacefeedface"))
        self.assertIn("another plan", self.apply_refused("planid")["refusal"])

    def test_receipt_with_unverified_entry(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc["entries"][0].update(status="failed"))
        self.assertIn("unverified", self.apply_refused("status")["refusal"])

    def test_receipt_with_no_entries(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc.update(entries=[]))
        self.apply_refused("empty")

    def test_receipt_with_fewer_entries(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc["entries"].pop())
        self.apply_refused("shorter")

    def test_receipt_with_different_entry_text(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc["entries"][0].update(sha256="0" * 64))
        self.apply_refused("entry hash")

    def test_receipt_backup_hashes_must_match_backup_files(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc["backup_sha256"].update({"USER.md": sha("other")}))
        self.apply_refused("backup hashes")

    def test_receipt_base_hashes_must_match_plan(self):
        self.archive_ok()
        self.rewrite_receipt(lambda rc: rc["base_sha256"].update({"USER.md": sha("other")}))
        self.apply_refused("base hashes")

    def test_rewritten_backup_with_consistent_sums_refused(self):
        self.archive_ok()
        b = self.e.backup
        os.chmod(b / "USER.md", 0o600)
        (b / "USER.md").write_text("a rewritten backup")
        os.chmod(b / "SHA256SUMS", 0o600)
        lines = []
        for line in (b / "SHA256SUMS").read_text().splitlines():
            h, name = line.split("  ", 1)
            lines.append("%s  %s" % (sha((b / name).read_bytes()), name))
        (b / "SHA256SUMS").write_text("\n".join(lines) + "\n")
        r = self.apply_refused("rewritten backup")
        self.assertIn("does not match", r["refusal"])

    def test_archive_refuses_a_backup_that_differs_from_base(self):
        real = self.e.mod.backup_file

        def bogus(src, dest):
            real(src, dest)
            if os.path.dirname(str(dest)) == str(self.e.backup) and str(dest).endswith("USER.md"):
                self.e.mod.write_private(str(dest), b"bogus backup")

        with patched(self.e.mod, "backup_file", bogus):
            r = self.e.run_inproc("archive")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("does not match base", r["refusal"])
        self.assertFalse((self.e.backup / "archive-receipt.json").exists())

    def test_plan_id_valid_guard_on_the_noop_path(self):
        self.archive_ok()
        self.assertEqual(self.e.run("apply", "--yes")["_code"], 0)
        orig = json.loads((self.e.plan / "plan.json").read_text())
        applied = json.loads(self.e.applied.read_text())
        # a plan with a forged id equal to an id that is recorded as applied
        forged = "feedfacefeedface"
        applied["plans"][forged] = applied["plans"].pop(orig["plan_id"])
        self.e.applied.write_text(json.dumps(applied))
        self.e.write_plan(plan_id=forged)
        r = self.e.run("apply", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertNotEqual(r.get("status"), "already_applied")


class M2RestoreDriftTests(Base):
    def applied_state(self, supersede=True):
        self.archive_ok()
        args = ["--yes"] + (["--supersede"] if supersede else [])
        self.assertEqual(self.e.run("apply", *args)["_code"], 0)

    def test_refuses_when_live_files_changed_since_apply(self):
        self.applied_state()
        (self.e.mem / "MEMORY.md").write_text("edited after the apply")
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("live files changed since apply (drifted)", r["refusal"])
        self.assertEqual(r["drifted"], ["MEMORY.md"])
        self.assertEqual(self.e.live("MEMORY.md"), b"edited after the apply")
        self.assertEqual(self.e.pending_names(), [])

    def test_dry_run_also_refuses_and_shows_what_would_be_lost(self):
        self.applied_state()
        (self.e.mem / "MEMORY.md").write_text("one\n§\ntwo\n§\nthree")
        r = self.e.run("restore")
        self.assertEqual(r["_code"], 1, r)
        lost = {x["file"]: x for x in r["would_overwrite"]}
        self.assertEqual(lost["MEMORY.md"]["live_entries"], 3)
        self.assertEqual(lost["MEMORY.md"]["base_entries"], len(BASE_MEMORY))
        self.assertNotEqual(lost["MEMORY.md"]["live_bytes"], lost["MEMORY.md"]["base_bytes"])

    def test_force_restores_anyway(self):
        self.applied_state()
        (self.e.mem / "MEMORY.md").write_text("edited after the apply")
        dry = self.e.run("restore", "--force")
        self.assertEqual(dry["_code"], 0, dry)
        self.assertTrue(dry["dry_run"])
        self.assertEqual(self.e.live("MEMORY.md"), b"edited after the apply")
        r = self.e.run("restore", "--yes", "--force")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})

    def test_nothing_to_restore_when_apply_never_ran(self):
        self.archive_ok()
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "nothing_to_restore")
        self.assertIn("nothing to restore", r["message"])
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})

    def test_restore_twice_is_a_noop(self):
        self.applied_state()
        self.assertEqual(self.e.run("restore", "--yes")["status"], "restored")
        before = self.e.hashes()
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(r["status"], "nothing_to_restore")
        self.assertEqual(self.e.hashes(), before)
        self.assertEqual(len(self.e.pending_names()), 3)


class M5RestoreAtomicityTests(Base):
    def applied_state(self):
        self.archive_ok()
        self.assertEqual(self.e.run("apply", "--yes", "--supersede")["_code"], 0)

    def target_hashes(self):
        return {n: sha(t) for n, t in self.e.target_text.items()}

    def test_second_write_failure_puts_the_first_back(self):
        self.applied_state()
        real = self.e.mod.atomic_write
        calls = []

        def flaky(path, data):
            calls.append(path)
            if len(calls) == 2:
                raise OSError("disk full")
            real(path, data)

        with patched(self.e.mod, "atomic_write", flaky):
            r = self.e.run_inproc("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.hashes(), self.target_hashes())
        self.assertEqual(r["put_back"], ["MEMORY.md"])
        self.assertIs(r["rolled_back"], True)
        self.assertEqual(self.e.pending_names(), [])
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        self.assertIn(pid, json.loads(self.e.applied.read_text())["plans"])

    def test_unverified_put_back_is_reported(self):
        self.applied_state()
        real = self.e.mod.atomic_write
        calls = []

        def flaky(path, data):
            calls.append(path)
            if len(calls) == 1:
                real(path, data)
            else:
                raise OSError("disk gone")

        with patched(self.e.mod, "atomic_write", flaky):
            r = self.e.run_inproc("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIs(r["rolled_back"], False)
        self.assertIn("MEMORY.md", r["rollback_failed"])

    def test_post_restore_base_hash_verified(self):
        self.applied_state()
        real = self.e.mod.atomic_write
        calls = []

        def corrupt_first(path, data):
            calls.append(path)
            real(path, b"corrupt" if len(calls) == 1 else data)

        with patched(self.e.mod, "atomic_write", corrupt_first):
            r = self.e.run_inproc("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("does not match base", r["refusal"])
        self.assertEqual(self.e.hashes(), self.target_hashes())

    def test_pending_destination_conflict_refused_before_any_write(self):
        self.applied_state()
        (self.e.pend / "a1b2c3d4.json").write_text("a different proposal took this id")
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("a1b2c3d4", json.dumps(r))
        self.assertEqual(self.e.hashes(), self.target_hashes())
        self.assertEqual((self.e.pend / "a1b2c3d4.json").read_text(), "a different proposal took this id")
        self.assertTrue((self.e.backup / "superseded" / "a1b2c3d4.json").exists())

    def test_restored_pending_copy_is_verified(self):
        self.applied_state()
        real = shutil.copyfile

        def bad_copy(src, dest, *a, **k):
            real(src, dest, *a, **k)
            Path(dest).write_text("garbled")

        with patched(self.e.mod.shutil, "copyfile", bad_copy):
            r = self.e.run_inproc("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertIn("does not verify", json.dumps(r))
        pid = json.loads((self.e.plan / "plan.json").read_text())["plan_id"]
        self.assertIn(pid, json.loads(self.e.applied.read_text())["plans"])

    def test_superseded_copy_checked_against_the_sums(self):
        self.applied_state()
        pend = self.e.backup / "pending" / "a1b2c3d4.json"
        sums = self.e.backup / "SHA256SUMS"
        # swap the archived copy and the sums consistently; the superseded copy no longer matches
        os.chmod(pend, 0o600)
        pend.write_text("rewritten archive copy")
        os.chmod(sums, 0o600)
        lines = []
        for line in sums.read_text().splitlines():
            h, name = line.split("  ", 1)
            lines.append("%s  %s" % (sha((self.e.backup / name).read_bytes()), name))
        sums.write_text("\n".join(lines) + "\n")
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.hashes(), {n: sha(t) for n, t in self.e.base_text.items()})
        self.assertEqual([x["id"] for x in r["pending_not_restored"]], ["a1b2c3d4"])
        self.assertNotIn("a1b2c3d4.json", self.e.pending_names())

    def test_both_backups_verified_before_writing(self):
        self.applied_state()
        os.chmod(self.e.backup / "USER.md", 0o600)
        (self.e.backup / "USER.md").write_text("corrupt")
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.hashes(), self.target_hashes())

    def test_unwritable_destination_refused_before_any_write(self):
        if os.geteuid() == 0:
            self.skipTest("root ignores directory permissions")
        self.applied_state()
        other = self.e.root / "other"
        other.mkdir()
        real = other / "USER.md"
        shutil.move(str(self.e.mem / "USER.md"), real)
        os.symlink(real, self.e.mem / "USER.md")
        os.chmod(other, 0o500)
        self.addCleanup(os.chmod, other, 0o700)
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 1, r)
        self.assertEqual(self.e.live("MEMORY.md").decode(), self.e.target_text["MEMORY.md"])

    def test_applied_record_cleared_only_after_success(self):
        self.applied_state()
        r = self.e.run("restore", "--yes")
        self.assertEqual(r["_code"], 0, r)
        self.assertEqual(json.loads(self.e.applied.read_text())["plans"], {})


class PrivacyAndFixtureTests(unittest.TestCase):
    """ODD T5: the public plan fixtures and the ODD carry synthetic content only."""

    def public_files(self):
        files = [ODD, TOOL_SRC, Path(__file__).resolve()] + sorted(
            p for p in FIXTURES.iterdir() if p.is_file())
        self.assertGreater(len(files), 4)
        return files

    # Patterns are assembled from pieces so this file does not match itself.
    PATTERNS = [
        "/opt" + "/data",
        "/ho" + "me/",
        "t" + r"\.me/",
        r"(?<![\w.])[0-9]{9,12}(?![\w])",
        r"(?<![\w.])@\w{5,}",
        r"(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])",
    ]

    def test_no_private_path_handle_or_hash(self):
        for f in self.public_files():
            text = f.read_text(encoding="utf-8")
            for pat in self.PATTERNS:
                self.assertIsNone(re.search(pat, text), (f.name, pat))

    def test_the_privacy_patterns_catch_what_they_claim(self):
        bad = ["see /opt" + "/data/x", "/ho" + "me/someone/file", "https://t" + ".me/somebody",
               "id 123" + "456789", "id 1234" + "56789012", "@some" + "handle", "a" * 64]
        for sample in bad:
            self.assertTrue(any(re.search(p, sample) for p in self.PATTERNS), sample)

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

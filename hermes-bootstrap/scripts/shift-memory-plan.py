#!/usr/bin/env python3
"""Apply one reviewed memory consolidation plan, once, safely (SHI-377).

  shift-memory-plan.py check   --plan-dir D --memory-dir D [--pending-dir D] [--applied-file F]
  shift-memory-plan.py archive --plan-dir D --memory-dir D --backup-dir D [--pending-dir D] [--applied-file F]
  shift-memory-plan.py apply   --plan-dir D --memory-dir D --backup-dir D [--pending-dir D]
                               --applied-file F [--supersede] [--yes] [--lock-timeout S]
  shift-memory-plan.py restore --plan-dir D --memory-dir D --backup-dir D [--pending-dir D]
                               --applied-file F [--yes] [--force] [--lock-timeout S]

Each subcommand prints one JSON object. Exit 0 only when ok, 1 for a refusal,
2 for usage errors. Python 3 standard library only, no network; the only
subprocess is the Engram binary (env SHIFT_ENGRAM_BIN, default "engram") used
by `archive`. apply and restore are dry runs unless --yes is given.

Memory files are lists of entries separated by a line holding only "§".
Files with CRLF line endings are refused (the format is LF only).
"""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

SEP_LINE = "§"
MEMORY_FILES = ("MEMORY.md", "USER.md")
PENDING_RE = re.compile(r"[0-9a-f]{8}\.json")
PENDING_ID_RE = re.compile(r"[0-9a-f]{8}")
TMP_PREFIX = ".plan-tmp-"  # temp files of atomic_write; the only ones this tool cleans
ENGRAM_TIMEOUT = 60
PLAN_ID_KEYS = ("archive_engram_files", "base_sha256", "date", "engram_project", "limits",
                "max_percent", "supersedes_pending", "target_sha256", "targets")
ENTRY_OK = ("saved", "already_present")


class Refusal(Exception):
    def __init__(self, msg, **extra):
        super().__init__(msg)
        self.extra = extra


def read_bytes(path):
    with open(path, "rb") as f:
        return f.read()


def sha_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha_file(path):
    return sha_bytes(read_bytes(path))


def sha_or_none(path):
    try:
        return sha_file(path)
    except OSError:
        return None


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def split_entries(text):
    if text.endswith("\n"):
        text = text[:-1]
    entries, cur = [], []
    for line in text.split("\n"):
        if line == SEP_LINE:
            entries.append("\n".join(cur))
            cur = []
        else:
            cur.append(line)
    entries.append("\n".join(cur))
    return entries


def plan_id_for(plan):
    """First 16 hex of sha256 over the canonical JSON of the plan without plan_id."""
    body = {k: plan[k] for k in PLAN_ID_KEYS}
    return sha_bytes(json.dumps(body, sort_keys=True, separators=(",", ":")).encode())[:16]


def load_plan(plan_dir):
    path = os.path.join(plan_dir, "plan.json")
    try:
        with open(path, encoding="utf-8") as f:
            plan = json.load(f)
        for k in ("plan_id",) + PLAN_ID_KEYS:
            plan[k]
        for n in MEMORY_FILES:
            for k in ("base_sha256", "targets", "target_sha256", "limits", "max_percent"):
                plan[k][n]
        if not isinstance(plan["supersedes_pending"], list):
            raise TypeError("supersedes_pending is not a list")
        plan_id_for(plan)
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise Refusal("plan.json unreadable or incomplete: %s" % e)
    for pid in plan["supersedes_pending"]:
        if not isinstance(pid, str) or not PENDING_ID_RE.fullmatch(pid):
            raise Refusal("plan.json: bad pending id %r" % (pid,))
    return plan


def read_text_file(path):
    return read_bytes(path).decode("utf-8")


def pending_ids(pending_dir):
    return [n[:-5] for n in sorted(os.listdir(pending_dir)) if PENDING_RE.fullmatch(n)]


def live_states(args, plan):
    """Per memory file: base, target or other (also when missing)."""
    out = {}
    for n in MEMORY_FILES:
        h = sha_or_none(os.path.join(args.memory_dir, n))
        out[n] = ("base" if h == plan["base_sha256"][n]
                  else "target" if h == plan["target_sha256"][n] else "other")
    return out


def do_check(args, plan, allow_target=False):
    problems = []
    res = {"command": "check", "plan_id": plan["plan_id"]}
    base, target = plan["base_sha256"], plan["target_sha256"]
    res["plan_id_valid"] = plan["plan_id"] == plan_id_for(plan)
    if not res["plan_id_valid"]:
        problems.append("plan_id differs from the one derived from the plan")
    for n in MEMORY_FILES:
        tpath = os.path.join(args.plan_dir, plan["targets"][n])
        try:
            raw = read_bytes(tpath)
        except OSError as e:
            problems.append("%s: target unreadable (%s)" % (n, e))
            continue
        if sha_bytes(raw) != target[n]:
            problems.append("%s: target_sha256 mismatch" % n)
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            problems.append("%s: target is not UTF-8" % n)
            continue
        if "\r" in text:
            problems.append("%s: target has CRLF line endings, not supported" % n)
        entries = split_entries(text)
        if any(not e.strip() for e in entries):
            problems.append("%s: empty entry" % n)
        if len(entries) != len(set(entries)):
            problems.append("%s: duplicate entry" % n)
        chars = len(text)
        limit, pct = plan["limits"][n], plan["max_percent"][n]
        if chars > limit:
            problems.append("%s: %d chars over limit %d" % (n, chars, limit))
        if chars * 100 > limit * pct:
            problems.append("%s: %d chars over max_percent %d%% of %d" % (n, chars, pct, limit))
    states = live_states(args, plan)
    res["states"] = states
    ok_states = ("base", "target") if allow_target else ("base",)
    drifted = [n for n in MEMORY_FILES if states[n] not in ok_states]
    res["drifted"] = drifted
    res["base_matches"] = all(states[n] == "base" for n in MEMORY_FILES)
    if drifted:
        problems.append("live files differ from base: %s" % ", ".join(drifted))
    for n in MEMORY_FILES:
        try:
            if b"\r" in read_bytes(os.path.join(args.memory_dir, n)):
                problems.append("%s: live file has CRLF line endings, not supported" % n)
        except OSError:
            pass
    res["unlisted_pending"], res["missing_pending"] = [], []
    if args.pending_dir:
        have = pending_ids(args.pending_dir)
        res["unlisted_pending"] = [i for i in have if i not in plan["supersedes_pending"]]
        res["missing_pending"] = [i for i in plan["supersedes_pending"] if i not in have]
        if res["unlisted_pending"]:
            problems.append("pending proposals not in the plan: %s" % ", ".join(res["unlisted_pending"]))
        if res["missing_pending"] and not allow_target:
            problems.append("plan lists pending proposals that do not exist: %s" % ", ".join(res["missing_pending"]))
    res["already_applied"] = plan["plan_id"] in load_applied(args.applied_file)["plans"]
    res["problems"] = problems
    res["ok"] = not problems
    return res


def load_applied(path):
    if not path or not os.path.exists(path):
        return {"plans": {}}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        data.setdefault("plans", {})
        return data
    except (OSError, ValueError):
        raise Refusal("applied file unreadable: refusing to guess")


def write_private(path, data):
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def save_applied(path, data):
    write_private(path, (json.dumps(data, indent=2, sort_keys=True) + "\n").encode())


def ensure_backup_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def backup_file(src, dest):
    os.makedirs(os.path.dirname(dest), mode=0o700, exist_ok=True)
    write_private(dest, read_bytes(src))


def sums_lines(backup_dir, names):
    return "".join("%s  %s\n" % (sha_file(os.path.join(backup_dir, n)), n) for n in names)


def verify_sums(backup_dir):
    """Return {relative name: sha}; raise Refusal on any mismatch."""
    path = os.path.join(backup_dir, "SHA256SUMS")
    try:
        lines = read_bytes(path).decode("utf-8").splitlines()
    except OSError:
        raise Refusal("backup has no SHA256SUMS")
    out = {}
    for line in lines:
        m = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        if not m or ".." in m.group(2).split("/") or m.group(2).startswith("/"):
            raise Refusal("SHA256SUMS malformed")
        want, name = m.groups()
        try:
            got = sha_file(os.path.join(backup_dir, name))
        except OSError:
            raise Refusal("SHA256SUMS mismatch: %s missing" % name)
        if got != want:
            raise Refusal("SHA256SUMS mismatch: %s" % name)
        out[name] = want
    for n in MEMORY_FILES:
        if n not in out:
            raise Refusal("SHA256SUMS does not cover %s" % n)
    return out


# ---------------------------------------------------------------- archive
def engram(cmd_args):
    binary = os.environ.get("SHIFT_ENGRAM_BIN", "engram")
    try:
        p = subprocess.run([binary] + cmd_args, capture_output=True, text=True,
                           timeout=ENGRAM_TIMEOUT)
    except (OSError, subprocess.SubprocessError) as e:
        raise Refusal("engram not runnable: %s" % e)
    return p


def engram_export(project):
    """Full, parsed Engram export of one project. `engram search` only returns an excerpt,
    so it can never prove that an entry exists or is intact. The export is written to a
    private directory (0700, file 0600) that is always removed, on success and on error."""
    d = tempfile.mkdtemp(prefix="memplan-engram-")
    try:
        os.chmod(d, 0o700)
        path = os.path.join(d, "export.json")
        p = engram(["export", path, "--project", project])
        if p.returncode != 0:
            raise Refusal("engram export failed for project %s" % project)
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            raise Refusal("engram export is not readable JSON for project %s" % project)
        obs = data.get("observations") if isinstance(data, dict) else None
        if not isinstance(obs, list):
            raise Refusal("engram export has no observations list")
        return [o for o in obs if isinstance(o, dict)]
    finally:
        shutil.rmtree(d, ignore_errors=True)


def engram_has(topic, project, content, observations=None):
    """True only when exactly one live record in `project` has this topic and exactly this
    content. A different project, topic, content or a deleted record never counts; two live
    records on one topic are a refusal, because a retry must not pile up duplicates."""
    obs = engram_export(project) if observations is None else observations
    live = [o for o in obs
            if o.get("topic_key") == topic and o.get("project") == project
            and not o.get("deleted_at")]
    if not live:
        return False
    if len(live) > 1:
        raise Refusal("more than one live Engram record for %s" % topic)
    # Engram trims one trailing newline from the stored content.
    return live[0].get("content") in (content, content.rstrip("\n"))


def planned_entries(plan, base_text, target_text):
    """Entries the plan removes, numbered across both files, with their Engram topic."""
    out, counter = [], 0
    for n in MEMORY_FILES:
        keep = set(split_entries(target_text[n]))
        for e in split_entries(base_text[n]):
            if e in keep:
                continue
            counter += 1
            out.append({"file": n, "n": counter, "text": e,
                        "topic": "memory/archive/%s/%d" % (plan["date"], counter),
                        "sha256": sha_bytes(e.encode()),
                        "engram": n in plan["archive_engram_files"]})
    return out


def read_texts(dirpath, names_by_file):
    return {n: read_text_file(os.path.join(dirpath, names_by_file[n])) for n in MEMORY_FILES}


def do_archive(args, plan):
    chk = do_check(args, plan)
    if not chk["ok"]:
        raise Refusal("check failed", problems=chk["problems"])
    base_raw = {n: read_bytes(os.path.join(args.memory_dir, n)) for n in MEMORY_FILES}
    for n in MEMORY_FILES:
        if sha_bytes(base_raw[n]) != plan["base_sha256"][n]:
            raise Refusal("live %s changed during the check" % n)
    base_text = {n: base_raw[n].decode("utf-8") for n in MEMORY_FILES}
    target_text = read_texts(args.plan_dir, plan["targets"])
    planned = planned_entries(plan, base_text, target_text)
    # `engram save` takes the entry as a positional argument and reads a leading
    # dash as a flag, and there is no `--` form or stdin form (checked against
    # engram 3.8.0): fail closed before anything is written or sent.
    for p in planned:
        if p["engram"] and p["text"].lstrip().startswith("-"):
            raise Refusal("archive entry %d of %s starts with '-': engram save would read it "
                          "as a flag; reword the entry in the base or move %s to private-only"
                          % (p["n"], p["file"], p["file"]), entry=p["n"])

    ensure_backup_dir(args.backup_dir)
    for n in MEMORY_FILES:
        backup_file(os.path.join(args.memory_dir, n), os.path.join(args.backup_dir, n))
    names = list(MEMORY_FILES)
    pend_hashes = {}
    if args.pending_dir:
        for pid in pending_ids(args.pending_dir):
            rel = "pending/%s.json" % pid
            backup_file(os.path.join(args.pending_dir, pid + ".json"),
                        os.path.join(args.backup_dir, rel))
            pend_hashes[pid] = sha_file(os.path.join(args.backup_dir, rel))
            names.append(rel)
    write_private(os.path.join(args.backup_dir, "SHA256SUMS"),
                  sums_lines(args.backup_dir, names).encode())
    verify_sums(args.backup_dir)
    for n in MEMORY_FILES:
        if sha_file(os.path.join(args.backup_dir, n)) != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match base" % n)

    entries = []
    project = plan["engram_project"]
    # One full export up front decides what already exists; the read-back after each save
    # re-exports, so it checks what Engram really holds and not what we asked it to store.
    before = engram_export(project) if any(p["engram"] for p in planned) else []
    for p in planned:
        rec = {"file": p["file"], "n": p["n"], "topic": p["topic"], "sha256": p["sha256"]}
        if not p["engram"]:
            rec["status"] = "private_only"
        elif engram_has(p["topic"], project, p["text"], before):
            rec["status"] = "already_present"
        else:
            title = "Memory archive %s #%d" % (plan["date"], p["n"])
            r = engram(["save", title, p["text"], "--type", "learning", "--project",
                        project, "--scope", "project", "--topic", p["topic"]])
            if r.returncode != 0:
                raise Refusal("engram save failed for %s" % p["topic"], entry=p["n"])
            rec["status"] = "saved"
        entries.append(rec)
    # Final read-back of every Engram-bound entry from a fresh full export.
    if any(p["engram"] for p in planned):
        after = engram_export(project)
        for p in planned:
            if p["engram"] and not engram_has(p["topic"], project, p["text"], after):
                raise Refusal("engram read-back mismatch for %s" % p["topic"], entry=p["n"])
    receipt = {
        "plan_id": plan["plan_id"], "created": now(),
        "base_sha256": plan["base_sha256"],
        "backup_sha256": {n: sha_file(os.path.join(args.backup_dir, n)) for n in MEMORY_FILES},
        "pending": pend_hashes,
        "entries": entries,
    }
    write_private(os.path.join(args.backup_dir, "archive-receipt.json"),
                  (json.dumps(receipt, indent=2, sort_keys=True) + "\n").encode())
    return {"command": "archive", "plan_id": plan["plan_id"], "entries": entries,
            "backup_dir_files": names + ["SHA256SUMS", "archive-receipt.json"]}


# ------------------------------------------------------------------ apply
class Locks:
    def __init__(self, memory_dir, timeout):
        self.paths = [os.path.join(memory_dir, n + ".lock") for n in MEMORY_FILES]
        self.timeout = timeout
        self.fds = []

    def __enter__(self):
        deadline = time.monotonic() + self.timeout
        try:
            for p in self.paths:
                fd = os.open(p, os.O_CREAT | os.O_RDWR, 0o600)
                self.fds.append(fd)
                while True:
                    try:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise Refusal("memory lock busy: %s" % os.path.basename(p))
                        time.sleep(0.05)
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *a):
        for fd in self.fds:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)
        self.fds = []


def atomic_write(path, data):
    """Replace the file `path` resolves to; keep its mode; fsync before rename."""
    real = os.path.realpath(path)
    d = os.path.dirname(real)
    mode = os.stat(real).st_mode & 0o7777
    fd, tmp = tempfile.mkstemp(dir=d, prefix=TMP_PREFIX)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, real)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    dfd = os.open(d, os.O_RDONLY)
    try:
        os.fsync(dfd)
    finally:
        os.close(dfd)


def put_file(path, data):
    if os.path.lexists(path):
        atomic_write(path, data)
    else:
        write_private(path, data)


def clean_stray_tmp(memory_dir):
    """Remove leftovers of an interrupted atomic_write. Call only with the locks held."""
    removed = []
    for name in sorted(os.listdir(memory_dir)):
        path = os.path.join(memory_dir, name)
        if name.startswith(TMP_PREFIX) and os.path.isfile(path) and not os.path.islink(path):
            os.unlink(path)
            removed.append(name)
    return removed


def check_receipt(args, plan, live="base"):  # live: "base", "either" or "" (not checked)
    path = os.path.join(args.backup_dir, "archive-receipt.json")
    try:
        receipt = json.loads(read_bytes(path).decode("utf-8"))
    except (OSError, ValueError):
        raise Refusal("no valid archive receipt in backup-dir")
    if not isinstance(receipt, dict):
        raise Refusal("no valid archive receipt in backup-dir")
    if receipt.get("plan_id") != plan["plan_id"]:
        raise Refusal("archive receipt belongs to another plan")
    sums = verify_sums(args.backup_dir)
    for n in MEMORY_FILES:
        if receipt.get("base_sha256", {}).get(n) != plan["base_sha256"][n]:
            raise Refusal("archive receipt hashes differ from plan base")
        bh = sha_file(os.path.join(args.backup_dir, n))
        if bh != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match base" % n)
        if receipt.get("backup_sha256", {}).get(n) != bh:
            raise Refusal("archive receipt backup hash of %s differs from the backup" % n)
    if live:
        ok = ("base",) if live == "base" else ("base", "target")
        for n, st in live_states(args, plan).items():
            if st not in ok:
                raise Refusal("live %s differs from base (stale plan)" % n)
    # the receipt must list exactly the entries this plan removes
    base_text = {n: read_text_file(os.path.join(args.backup_dir, n)) for n in MEMORY_FILES}
    target_text = read_texts(args.plan_dir, plan["targets"])
    want = planned_entries(plan, base_text, target_text)
    got = receipt.get("entries")
    if not isinstance(got, list) or len(got) != len(want):
        raise Refusal("archive receipt entries differ from the plan")
    for w, g in zip(want, got):
        if not isinstance(g, dict) or any(g.get(k) != w[k] for k in ("file", "n", "topic", "sha256")):
            raise Refusal("archive receipt entries differ from the plan")
        if g.get("status") not in (ENTRY_OK if w["engram"] else ("private_only",)):
            raise Refusal("archive receipt has an unverified entry")
    # pending proposals: the receipt, the backup and the live queue must agree
    rp = receipt.get("pending")
    sums_pending = {k[len("pending/"):-5]: v for k, v in sums.items()
                    if k.startswith("pending/") and PENDING_RE.fullmatch(k[len("pending/"):])}
    if not isinstance(rp, dict) or rp != sums_pending:
        raise Refusal("archive receipt pending list differs from the backup")
    if args.pending_dir:
        have = pending_ids(args.pending_dir)
        changed = sorted(pid for pid in have if sha_or_none(
            os.path.join(args.pending_dir, pid + ".json")) != rp.get(pid))
        if changed:
            raise Refusal("pending changed since archive: %s" % ", ".join(changed),
                          pending_changed=changed)
    return receipt


def targets_bytes(args, plan):
    return {n: read_bytes(os.path.join(args.plan_dir, plan["targets"][n]))
            for n in MEMORY_FILES}


def roll_back_to(args, plan, backups):
    """Put every file whose live hash is not the base back; verify. -> (restored, failed)."""
    restored, failed = [], []
    for n in MEMORY_FILES:
        path = os.path.join(args.memory_dir, n)
        if sha_or_none(path) == plan["base_sha256"][n]:
            continue
        try:
            put_file(path, backups[n])
        except OSError:
            pass
        if sha_or_none(path) == plan["base_sha256"][n]:
            restored.append(n)
        else:
            failed.append(n)
    return restored, failed


def do_apply(args, plan):
    chk = do_check(args, plan, allow_target=True)
    if chk["already_applied"] and chk["plan_id_valid"]:
        return finish_applied(args, plan)
    if not chk["ok"]:
        raise Refusal("check failed", problems=chk["problems"])
    if args.supersede and not args.pending_dir:
        raise Refusal("--supersede needs --pending-dir")
    receipt = check_receipt(args, plan, live="either")
    tb = targets_bytes(args, plan)
    todo = [n for n in MEMORY_FILES if chk["states"][n] == "base"]
    res = {"command": "apply", "plan_id": plan["plan_id"],
           "before_sha256": plan["base_sha256"], "after_sha256": plan["target_sha256"],
           "resumed": len(todo) < len(MEMORY_FILES),
           "supersede": list(plan["supersedes_pending"]) if args.supersede else []}
    if not args.yes:
        res.update(status="dry_run", dry_run=True)
        return res
    if not args.applied_file:
        raise Refusal("--applied-file is required for apply --yes")
    applied = load_applied(args.applied_file)
    backups = {n: read_bytes(os.path.join(args.backup_dir, n)) for n in MEMORY_FILES}
    with Locks(args.memory_dir, args.lock_timeout):
        states = live_states(args, plan)  # re-check under the lock
        for n in MEMORY_FILES:
            if states[n] not in ("base", "target"):
                raise Refusal("live %s changed before the lock was held" % n)
        res["cleaned_tmp"] = clean_stray_tmp(args.memory_dir)
        try:
            for n in MEMORY_FILES:
                if states[n] == "base":
                    atomic_write(os.path.join(args.memory_dir, n), tb[n])
                if sha_file(os.path.join(args.memory_dir, n)) != plan["target_sha256"][n]:
                    raise OSError("%s does not match target after write" % n)
            applied["plans"][plan["plan_id"]] = {
                "applied_at": now(), "before_sha256": plan["base_sha256"],
                "after_sha256": plan["target_sha256"], "superseded": []}
            save_applied(args.applied_file, applied)
        except BaseException as e:
            restored, failed = roll_back_to(args, plan, backups)
            applied["plans"].pop(plan["plan_id"], None)
            raise Refusal("write failed: %s" % e, rolled_back=not failed,
                          restored=restored, rollback_failed=failed,
                          **({"rollback_failed_reason": "rollback not verified: files differ from base"}
                             if failed else {}))
    res.update(status="applied", dry_run=False)
    if args.supersede:
        res["superseded"] = run_supersede(args, plan, applied, receipt)
    return res


def finish_applied(args, plan):
    """The plan is recorded as applied: with --supersede, finish moving what is left."""
    res = {"command": "apply", "plan_id": plan["plan_id"], "status": "already_applied"}
    if not args.supersede:
        return res
    if not args.pending_dir:
        raise Refusal("--supersede needs --pending-dir")
    left = [pid for pid in plan["supersedes_pending"]
            if os.path.exists(os.path.join(args.pending_dir, pid + ".json"))]
    res["supersede"] = left
    if not left:
        return res
    receipt = check_receipt(args, plan, live="")
    if not args.yes:
        res.update(status="dry_run", dry_run=True)
        return res
    if not args.applied_file:
        raise Refusal("--applied-file is required for apply --yes")
    res["superseded"] = run_supersede(args, plan, load_applied(args.applied_file), receipt)
    res["status"] = "applied_supersede_finished"
    return res


def run_supersede(args, plan, applied, receipt):
    """Move the listed proposals, record what moved; any OSError is reported, exit 1."""
    moved, failed = [], []
    try:
        moved, failed = supersede(args, plan)
    finally:
        rec = applied["plans"].get(plan["plan_id"])
        if rec is not None and moved:
            rec["superseded"] = sorted(set(rec.get("superseded", [])) | set(moved))
            save_applied(args.applied_file, applied)
    if failed:
        raise Refusal("supersede failed for: %s" % ", ".join(f["id"] for f in failed),
                      applied=True, superseded=sorted(moved),
                      not_moved=[f["id"] for f in failed], errors=failed)
    return sorted(moved)


def supersede(args, plan):
    sdir = os.path.join(args.backup_dir, "superseded")
    moved, failed = [], []
    try:
        os.makedirs(sdir, mode=0o700, exist_ok=True)
    except OSError as e:
        return [], [{"id": pid, "error": str(e)} for pid in plan["supersedes_pending"]
                    if os.path.exists(os.path.join(args.pending_dir, pid + ".json"))]
    for pid in plan["supersedes_pending"]:
        src = os.path.join(args.pending_dir, pid + ".json")
        if not os.path.exists(src):
            continue
        try:
            want = sha_file(src)
            dest = os.path.join(sdir, pid + ".json")
            backup_file(src, dest)
            if sha_file(dest) != want:
                raise OSError("superseded copy of %s does not verify" % pid)
            os.unlink(src)
            moved.append(pid)
        except OSError as e:
            failed.append({"id": pid, "error": str(e)})
    return moved, failed


# ---------------------------------------------------------------- restore
def count_entries(raw):
    return len(split_entries(raw.decode("utf-8", errors="replace"))) if raw else 0


def read_or_empty(path):
    try:
        return read_bytes(path)
    except OSError:
        return b""


def do_restore(args, plan):
    sums = verify_sums(args.backup_dir)
    data = {}
    for n in MEMORY_FILES:
        data[n] = read_bytes(os.path.join(args.backup_dir, n))
        if sums[n] != plan["base_sha256"][n] or sha_bytes(data[n]) != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match the plan base" % n)
    sdir = os.path.join(args.backup_dir, "superseded")
    names = sorted(f for f in (os.listdir(sdir) if os.path.isdir(sdir) else [])
                   if PENDING_RE.fullmatch(f))
    if names and not args.pending_dir:
        raise Refusal("superseded proposals found: --pending-dir is required")
    verified, not_restored = [], []
    for f in names:  # each proposal on its own: one bad copy does not block the rest
        h = sha_or_none(os.path.join(sdir, f))
        if h is None or sums.get("pending/" + f) != h:
            not_restored.append({"id": f[:-5], "reason": "superseded copy does not match the backup"})
        else:
            verified.append(f)
    conflicts = [f[:-5] for f in verified
                 if os.path.exists(os.path.join(args.pending_dir, f))
                 and sha_file(os.path.join(args.pending_dir, f)) != sha_file(os.path.join(sdir, f))]
    if conflicts:
        raise Refusal("pending queue already holds a different proposal for: %s; nothing changed"
                      % ", ".join(conflicts), pending_conflicts=conflicts)

    states = live_states(args, plan)
    need = [n for n in MEMORY_FILES if states[n] != "base"]
    drifted = [n for n in MEMORY_FILES if states[n] == "other"]
    would_overwrite = [{"file": n, "state": states[n],
                        "live_bytes": len(read_or_empty(os.path.join(args.memory_dir, n))),
                        "base_bytes": len(data[n]),
                        "live_entries": count_entries(read_or_empty(os.path.join(args.memory_dir, n))),
                        "base_entries": count_entries(data[n])} for n in drifted]
    if drifted and not args.force:
        raise Refusal("live files changed since apply (drifted): %s; use --force to overwrite them"
                      % ", ".join(drifted), drifted=drifted, would_overwrite=would_overwrite)
    res = {"command": "restore", "plan_id": plan["plan_id"], "restores": need,
           "pending_back": [f[:-5] for f in verified], "pending_not_restored": not_restored,
           "would_overwrite": would_overwrite}
    if not need and not verified:
        res.update(status="nothing_to_restore", message="nothing to restore", dry_run=not args.yes)
        if args.yes and args.applied_file:
            applied = load_applied(args.applied_file)
            if applied["plans"].pop(plan["plan_id"], None) is not None:
                save_applied(args.applied_file, applied)
        return res
    if not args.yes:
        res.update(status="dry_run", dry_run=True)
        return res
    if not args.applied_file:
        raise Refusal("--applied-file is required for restore --yes")
    applied = load_applied(args.applied_file)
    for n in need:  # both destinations writable before the first write
        real = os.path.realpath(os.path.join(args.memory_dir, n))
        if not (os.access(os.path.dirname(real), os.W_OK | os.X_OK)
                and (not os.path.exists(real) or os.access(real, os.W_OK))):
            raise Refusal("%s is not writable; nothing changed" % n)
    if verified and not os.access(args.pending_dir, os.W_OK | os.X_OK):
        raise Refusal("pending dir is not writable; nothing changed")
    with Locks(args.memory_dir, args.lock_timeout):
        states = live_states(args, plan)
        if [n for n in MEMORY_FILES if states[n] == "other"] and not args.force:
            raise Refusal("live files changed since apply (drifted)",
                          drifted=[n for n in MEMORY_FILES if states[n] == "other"])
        need = [n for n in MEMORY_FILES if states[n] != "base"]
        prior = {n: read_or_empty(os.path.join(args.memory_dir, n)) for n in need}
        existed = {n: os.path.lexists(os.path.join(args.memory_dir, n)) for n in need}
        try:
            for n in need:
                target = os.path.join(args.memory_dir, n)
                put_file(target, data[n])
                if sha_file(target) != plan["base_sha256"][n]:
                    raise Refusal("restored %s does not match base" % n)
        except (OSError, Refusal) as e:
            put_back, failed = [], []
            for n in need:
                target = os.path.join(args.memory_dir, n)
                if sha_or_none(target) == sha_bytes(prior[n]) or \
                        (not existed[n] and not os.path.lexists(target)):
                    continue
                try:
                    put_file(target, prior[n])
                except OSError:
                    pass
                if sha_or_none(target) == sha_bytes(prior[n]):
                    put_back.append(n)
                else:
                    failed.append(n)
            msg = str(e) if isinstance(e, Refusal) else "restore write failed: %s" % e
            raise Refusal(msg, rolled_back=not failed, put_back=put_back, rollback_failed=failed)
    back, failed_pending = [], []
    for f in verified:
        dest, src = os.path.join(args.pending_dir, f), os.path.join(sdir, f)
        created = False
        try:
            if not os.path.exists(dest):
                shutil.copyfile(src, dest)
                created = True
            if sha_file(dest) != sha_file(src):
                if created:
                    os.unlink(dest)
                raise OSError("restored proposal %s does not verify" % f)
            os.unlink(src)
            back.append(f[:-5])
        except OSError as e:
            failed_pending.append({"id": f[:-5], "reason": str(e)})
    res["pending_back"] = back
    res["pending_not_restored"] = not_restored + failed_pending
    if failed_pending:  # keep the applied record: the restore is not complete
        res.update(status="restored_partial", dry_run=False, ok=False)
        return res
    if applied["plans"].pop(plan["plan_id"], None) is not None or os.path.exists(args.applied_file):
        save_applied(args.applied_file, applied)
    res.update(status="restored_partial" if not_restored else "restored", dry_run=False)
    if not_restored:
        res["ok"] = False
    return res


# ------------------------------------------------------------------- main
def build_parser():
    ap = argparse.ArgumentParser(prog="shift-memory-plan.py", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    for name in ("check", "archive", "apply", "restore"):
        p = sub.add_parser(name)
        p.add_argument("--plan-dir", required=True)
        p.add_argument("--memory-dir", required=True)
        p.add_argument("--pending-dir")
        p.add_argument("--applied-file", required=name in ("apply", "restore"))
        p.add_argument("--backup-dir", required=name != "check")
        if name in ("apply", "restore"):
            p.add_argument("--yes", action="store_true")
            p.add_argument("--lock-timeout", type=float, default=10.0)
        if name == "apply":
            p.add_argument("--supersede", action="store_true")
        if name == "restore":
            p.add_argument("--force", action="store_true",
                           help="overwrite live files that are neither the plan base nor the target")
    return ap


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        plan = load_plan(args.plan_dir)
        fn = {"check": do_check, "archive": do_archive, "apply": do_apply,
              "restore": do_restore}[args.command]
        res = fn(args, plan)
        ok = res.get("ok", True)
        res["ok"] = ok
    except Refusal as r:
        res = {"command": args.command, "ok": False, "refusal": str(r)}
        res.update(r.extra)
        ok = False
    print(json.dumps(res, sort_keys=True))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

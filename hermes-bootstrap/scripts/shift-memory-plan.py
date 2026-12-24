#!/usr/bin/env python3
"""Apply one reviewed memory consolidation plan, once, safely (SHI-377).

  shift-memory-plan.py check   --plan-dir D --memory-dir D [--pending-dir D] [--applied-file F]
  shift-memory-plan.py archive --plan-dir D --memory-dir D --backup-dir D [--pending-dir D] [--applied-file F]
  shift-memory-plan.py apply   --plan-dir D --memory-dir D --backup-dir D [--pending-dir D]
                               --applied-file F [--supersede] [--yes] [--lock-timeout S]
  shift-memory-plan.py restore --plan-dir D --memory-dir D --backup-dir D [--pending-dir D]
                               --applied-file F [--yes] [--lock-timeout S]

Each subcommand prints one JSON object. Exit 0 only when ok, 1 for a refusal,
2 for usage errors. Python 3 standard library only, no network; the only
subprocess is the Engram binary (env SHIFT_ENGRAM_BIN, default "engram") used
by `archive`. apply and restore are dry runs unless --yes is given.

Memory files are lists of entries separated by a line holding only "§".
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
PENDING_RE = re.compile(r"^([0-9a-f]{8})\.json$")
ENGRAM_TIMEOUT = 60


class Refusal(Exception):
    def __init__(self, msg, **extra):
        super().__init__(msg)
        self.extra = extra


def sha_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha_file(path):
    with open(path, "rb") as f:
        return sha_bytes(f.read())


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


def plan_id_for(base, target):
    return sha_bytes("\n".join(sorted(list(base.values()) + list(target.values()))).encode())[:16]


def load_plan(plan_dir):
    path = os.path.join(plan_dir, "plan.json")
    try:
        with open(path, encoding="utf-8") as f:
            plan = json.load(f)
        for k in ("plan_id", "base_sha256", "targets", "target_sha256", "limits",
                  "max_percent", "supersedes_pending", "archive_engram_files",
                  "engram_project", "date"):
            plan[k]
        for n in MEMORY_FILES:
            for k in ("base_sha256", "targets", "target_sha256", "limits", "max_percent"):
                plan[k][n]
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise Refusal("plan.json unreadable or incomplete: %s" % e)
    for pid in plan["supersedes_pending"]:
        if not re.fullmatch(r"[0-9a-f]{8}", str(pid)):
            raise Refusal("plan.json: bad pending id %r" % (pid,))
    return plan


def read_text_file(path):
    with open(path, "rb") as f:
        return f.read().decode("utf-8")


def pending_ids(pending_dir):
    ids = []
    for n in sorted(os.listdir(pending_dir)):
        m = PENDING_RE.match(n)
        if m:
            ids.append(m.group(1))
    return ids


def do_check(args, plan):
    problems = []
    res = {"command": "check", "plan_id": plan["plan_id"]}
    base, target = plan["base_sha256"], plan["target_sha256"]
    expected = plan_id_for(base, target)
    res["plan_id_valid"] = plan["plan_id"] == expected
    if not res["plan_id_valid"]:
        problems.append("plan_id differs from the one derived from the hashes")
    for n in MEMORY_FILES:
        tpath = os.path.join(args.plan_dir, plan["targets"][n])
        try:
            raw = open(tpath, "rb").read()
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
    drifted = []
    for n in MEMORY_FILES:
        try:
            live = sha_file(os.path.join(args.memory_dir, n))
        except OSError:
            live = None
        if live != base[n]:
            drifted.append(n)
    res["drifted"] = drifted
    res["base_matches"] = not drifted
    if drifted:
        problems.append("live files differ from base: %s" % ", ".join(drifted))
    res["unlisted_pending"], res["missing_pending"] = [], []
    if args.pending_dir:
        have = pending_ids(args.pending_dir)
        res["unlisted_pending"] = [i for i in have if i not in plan["supersedes_pending"]]
        res["missing_pending"] = [i for i in plan["supersedes_pending"] if i not in have]
        if res["unlisted_pending"]:
            problems.append("pending proposals not in the plan: %s" % ", ".join(res["unlisted_pending"]))
        if res["missing_pending"]:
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
    write_private(dest, open(src, "rb").read())


def sums_lines(backup_dir, names):
    return "".join("%s  %s\n" % (sha_file(os.path.join(backup_dir, n)), n) for n in names)


def verify_sums(backup_dir):
    """Return {relative name: sha}; raise Refusal on any mismatch."""
    path = os.path.join(backup_dir, "SHA256SUMS")
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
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


def engram_has(topic, project, content):
    p = engram(["search", topic, "--project", project])
    if p.returncode != 0:
        if "unknown project" in p.stderr:  # nothing was ever saved there
            return False
        raise Refusal("engram search failed for %s" % topic)
    # The whole entry must appear as its own block of lines, not as a substring
    # of something longer: an altered or extended copy is a mismatch.
    return re.search(r"(?:^|\n)" + re.escape(content) + r"(?:\n|$)", p.stdout) is not None


def do_archive(args, plan):
    chk = do_check(args, plan)
    if not chk["ok"]:
        raise Refusal("check failed", problems=chk["problems"])
    ensure_backup_dir(args.backup_dir)
    for n in MEMORY_FILES:
        backup_file(os.path.join(args.memory_dir, n), os.path.join(args.backup_dir, n))
    names = list(MEMORY_FILES)
    if args.pending_dir:
        for pid in pending_ids(args.pending_dir):
            rel = "pending/%s.json" % pid
            backup_file(os.path.join(args.pending_dir, pid + ".json"),
                        os.path.join(args.backup_dir, rel))
            names.append(rel)
    write_private(os.path.join(args.backup_dir, "SHA256SUMS"),
                  sums_lines(args.backup_dir, names).encode())
    verify_sums(args.backup_dir)
    for n in MEMORY_FILES:
        if sha_file(os.path.join(args.backup_dir, n)) != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match base" % n)

    entries, counter = [], 0
    for n in MEMORY_FILES:
        base_entries = split_entries(read_text_file(os.path.join(args.memory_dir, n)))
        target_set = set(split_entries(read_text_file(os.path.join(args.plan_dir, plan["targets"][n]))))
        for e in base_entries:
            if e in target_set:
                continue
            counter += 1
            topic = "memory/archive/%s/%d" % (plan["date"], counter)
            rec = {"file": n, "n": counter, "topic": topic, "sha256": sha_bytes(e.encode())}
            if n not in plan["archive_engram_files"]:
                rec["status"] = "private_only"
            elif engram_has(topic, plan["engram_project"], e):
                rec["status"] = "already_present"
            else:
                title = "Memory archive %s #%d" % (plan["date"], counter)
                p = engram(["save", title, e, "--type", "learning", "--project",
                            plan["engram_project"], "--scope", "project", "--topic", topic])
                if p.returncode != 0:
                    raise Refusal("engram save failed for %s" % topic, entry=counter)
                if not engram_has(topic, plan["engram_project"], e):
                    raise Refusal("engram read-back mismatch for %s" % topic, entry=counter)
                rec["status"] = "saved"
            entries.append(rec)
    receipt = {
        "plan_id": plan["plan_id"], "created": now(),
        "base_sha256": plan["base_sha256"],
        "backup_sha256": {n: sha_file(os.path.join(args.backup_dir, n)) for n in MEMORY_FILES},
        "pending": sorted(pid for pid in (pending_ids(args.pending_dir) if args.pending_dir else [])),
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
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".plan-tmp-")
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


def check_receipt(args, plan):
    path = os.path.join(args.backup_dir, "archive-receipt.json")
    try:
        receipt = json.load(open(path, encoding="utf-8"))
    except (OSError, ValueError):
        raise Refusal("no valid archive receipt in backup-dir")
    if receipt.get("plan_id") != plan["plan_id"]:
        raise Refusal("archive receipt belongs to another plan")
    verify_sums(args.backup_dir)
    for n in MEMORY_FILES:
        if receipt.get("base_sha256", {}).get(n) != plan["base_sha256"][n]:
            raise Refusal("archive receipt hashes differ from plan base")
        if sha_file(os.path.join(args.backup_dir, n)) != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match base" % n)
        if sha_file(os.path.join(args.memory_dir, n)) != plan["base_sha256"][n]:
            raise Refusal("live %s differs from base (stale plan)" % n)
    for e in receipt.get("entries", []):
        if e.get("status") not in ("saved", "already_present", "private_only"):
            raise Refusal("archive receipt has an unverified entry")
    return receipt


def targets_bytes(args, plan):
    return {n: open(os.path.join(args.plan_dir, plan["targets"][n]), "rb").read()
            for n in MEMORY_FILES}


def do_apply(args, plan):
    chk = do_check(args, plan)
    if chk["already_applied"] and chk["plan_id_valid"]:
        return {"command": "apply", "plan_id": plan["plan_id"], "status": "already_applied"}
    if not chk["ok"]:
        raise Refusal("check failed", problems=chk["problems"])
    check_receipt(args, plan)
    if args.supersede and not args.pending_dir:
        raise Refusal("--supersede needs --pending-dir")
    tb = targets_bytes(args, plan)
    res = {"command": "apply", "plan_id": plan["plan_id"],
           "before_sha256": plan["base_sha256"], "after_sha256": plan["target_sha256"],
           "supersede": list(plan["supersedes_pending"]) if args.supersede else []}
    if not args.yes:
        res.update(status="dry_run", dry_run=True)
        return res
    if not args.applied_file:
        raise Refusal("--applied-file is required for apply --yes")
    applied = load_applied(args.applied_file)
    backups = {n: open(os.path.join(args.backup_dir, n), "rb").read() for n in MEMORY_FILES}
    with Locks(args.memory_dir, args.lock_timeout):
        for n in MEMORY_FILES:  # re-check under the lock
            if sha_file(os.path.join(args.memory_dir, n)) != plan["base_sha256"][n]:
                raise Refusal("live %s changed before the lock was held" % n)
        done = []
        try:
            for n in MEMORY_FILES:
                atomic_write(os.path.join(args.memory_dir, n), tb[n])
                done.append(n)
                if sha_file(os.path.join(args.memory_dir, n)) != plan["target_sha256"][n]:
                    raise OSError("%s does not match target after write" % n)
            applied["plans"][plan["plan_id"]] = {
                "applied_at": now(), "before_sha256": plan["base_sha256"],
                "after_sha256": plan["target_sha256"], "superseded": []}
            save_applied(args.applied_file, applied)
        except BaseException as e:
            failed = []
            for n in done:
                try:
                    atomic_write(os.path.join(args.memory_dir, n), backups[n])
                except OSError:
                    failed.append(n)
            applied["plans"].pop(plan["plan_id"], None)
            raise Refusal("write failed: %s" % e, rolled_back=not failed,
                          rollback_failed=failed)
    res.update(status="applied", dry_run=False)
    if args.supersede:
        moved = supersede(args, plan)
        applied["plans"][plan["plan_id"]]["superseded"] = moved
        save_applied(args.applied_file, applied)
        res["superseded"] = moved
    return res


def supersede(args, plan):
    sdir = os.path.join(args.backup_dir, "superseded")
    os.makedirs(sdir, mode=0o700, exist_ok=True)
    moved = []
    for pid in plan["supersedes_pending"]:
        src = os.path.join(args.pending_dir, pid + ".json")
        if not os.path.exists(src):
            continue
        want = sha_file(src)
        dest = os.path.join(sdir, pid + ".json")
        backup_file(src, dest)
        if sha_file(dest) != want:
            raise Refusal("superseded copy of %s does not verify" % pid)
        os.unlink(src)
        moved.append(pid)
    return moved


# ---------------------------------------------------------------- restore
def do_restore(args, plan):
    sums = verify_sums(args.backup_dir)
    for n in MEMORY_FILES:
        if sums[n] != plan["base_sha256"][n]:
            raise Refusal("backup of %s does not match the plan base" % n)
    sdir = os.path.join(args.backup_dir, "superseded")
    back = sorted(f for f in (os.listdir(sdir) if os.path.isdir(sdir) else [])
                  if PENDING_RE.match(f))
    for f in back:
        if sums.get("pending/" + f) != sha_file(os.path.join(sdir, f)):
            raise Refusal("superseded copy %s does not match the backup" % f)
    if back and not args.pending_dir:
        raise Refusal("superseded proposals found: --pending-dir is required")
    res = {"command": "restore", "plan_id": plan["plan_id"],
           "restores": list(MEMORY_FILES), "pending_back": [f[:-5] for f in back]}
    if not args.yes:
        res.update(status="dry_run", dry_run=True)
        return res
    if not args.applied_file:
        raise Refusal("--applied-file is required for restore --yes")
    applied = load_applied(args.applied_file)
    data = {n: open(os.path.join(args.backup_dir, n), "rb").read() for n in MEMORY_FILES}
    with Locks(args.memory_dir, args.lock_timeout):
        for n in MEMORY_FILES:
            target = os.path.join(args.memory_dir, n)
            if os.path.exists(target):
                atomic_write(target, data[n])
            else:
                write_private(target, data[n])
            if sha_file(target) != plan["base_sha256"][n]:
                raise Refusal("restored %s does not match base" % n)
    for f in back:
        dest = os.path.join(args.pending_dir, f)
        src = os.path.join(sdir, f)
        if not os.path.exists(dest):
            shutil.copyfile(src, dest)
        if sha_file(dest) != sha_file(src):
            raise Refusal("restored proposal %s does not verify" % f)
        os.unlink(src)
    if applied["plans"].pop(plan["plan_id"], None) is not None or os.path.exists(args.applied_file):
        save_applied(args.applied_file, applied)
    res.update(status="restored", dry_run=False)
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

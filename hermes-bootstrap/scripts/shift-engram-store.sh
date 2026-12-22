#!/usr/bin/env bash
# Backup and rollback of the Engram store ($HERMES_HOME/.engram/engram.db). SHI-383.
#
#   shift-engram-store.sh backup              consistent copy in $HERMES_HOME/backups/engram/<UTC time>/; prints its path
#   shift-engram-store.sh verify <dir>        checksum and integrity of a backup
#   shift-engram-store.sh check <dir>         the live store is healthy and lost nothing of that backup (run it right after
#                                             an upgrade: a memory deleted on purpose later also counts as lost)
#   shift-engram-store.sh restore <dir> --yes puts the backup back; the current store is kept aside, never deleted: every
#                                             file as it was found in as-found/, next to the same store in a single file
#
# The store runs in WAL mode: recent memories live in engram.db-wal, so copying engram.db alone loses them. The copy goes
# through SQLite's backup API, which is safe while Hermes runs. Stop the gateway before `restore`: it refuses when it finds the store open, but
# SQLite gives no way to see an idle connection to an empty store or to one that is not in WAL mode.
# Run it as the hermes user. It prints counts and paths, never the content of a memory.
set -euo pipefail
umask 077
export HERMES_HOME="${HERMES_HOME:-/opt/data}"
exec python3 -I - "$@" <<'PY'
import hashlib, os, shutil, sqlite3, sys, time
from pathlib import Path

HOME = Path(os.environ["HERMES_HOME"])
STORE = HOME / ".engram"
LIVE = STORE / "engram.db"
FILES = ("engram.db", "engram.db-wal", "engram.db-shm", "engram.db-journal")


def die(message, code=1):
    print(f"refused: {message}", file=sys.stderr)
    sys.exit(code)


def stamp():
    return time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()) + f"-{os.getpid()}"


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_only(path, immutable=False):
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro{'&immutable=1' if immutable else ''}", uri=True)


def ids(con):
    """Integrity first, then the ids of the observations and the number of sessions."""
    result = con.execute("pragma integrity_check").fetchone()[0]
    if result != "ok":
        raise sqlite3.DatabaseError(f"integrity check: {result}")
    return ({r[0] for r in con.execute("select id from observations")},
            con.execute("select count(*) from sessions").fetchone()[0])


def verify(folder):
    db, sums = folder / "engram.db", folder / "SHA256SUMS"
    if not db.is_file() or not sums.is_file():
        die(f"{folder} is not a backup (engram.db and SHA256SUMS expected)")
    if sums.read_text().split()[:1] != [sha256(db)]:
        die(f"{db} does not match its checksum")
    con = read_only(db, immutable=True)
    try:
        return ids(con)
    finally:
        con.close()


def backup():
    if not LIVE.is_file():
        die(f"no Engram store at {LIVE}")
    folder = HOME / "backups" / "engram" / stamp()
    folder.mkdir(parents=True, mode=0o700)
    try:
        source, target = read_only(LIVE), sqlite3.connect(folder / "engram.db")
        source.backup(target)
        target.execute("pragma journal_mode=delete")   # one self-contained file, no -wal beside it
        target.close()
        source.close()
        (folder / "SHA256SUMS").write_text(f"{sha256(folder / 'engram.db')}  engram.db\n")
        observations, sessions = verify(folder)
    except BaseException:
        shutil.rmtree(folder)
        raise
    print(f"backup: {folder}")
    print(f"observations={len(observations)} sessions={sessions}")


def readable(con):
    """Ids of the memories that can still be read: not deleted and, where the store has the column, not empty."""
    columns = {r[1] for r in con.execute("pragma table_info(observations)")}
    where = [c for c, needed in (("deleted_at is null", "deleted_at"), ("content != ''", "content")) if needed in columns]
    return {r[0] for r in con.execute("select id from observations" + (" where " + " and ".join(where) if where else ""))}


def check(folder):
    old, old_sessions = verify(folder)
    saved, live = read_only(folder / "engram.db", immutable=True), read_only(LIVE)
    try:
        now, sessions = ids(live)
        missing, unreadable = len(old - now), len((readable(saved) & now) - readable(live))
    finally:
        saved.close()
        live.close()
    print(f"observations: backup={len(old)} live={len(now)} missing={missing} deleted_or_emptied={unreadable}; "
          f"sessions: backup={old_sessions} live={sessions}; integrity ok")
    sys.exit(1 if missing or unreadable or sessions < old_sessions else 0)


def in_use(reason):
    die(f"the Engram store is in use or cannot be opened ({reason}): stop the gateway first")


def release_live():
    """Leaving WAL mode needs the store to itself, also across containers, so it fails if anything has it open. It rewrites
    the files (that folds the -wal into engram.db), so it only runs once an untouched copy of them exists."""
    con = sqlite3.connect(LIVE, timeout=2)
    try:
        if con.execute("pragma journal_mode=delete").fetchone()[0] != "delete":
            in_use("still in WAL mode")
        con.execute("begin exclusive")
        con.rollback()
    except sqlite3.OperationalError as e:
        in_use(e)
    except sqlite3.DatabaseError as e:
        print(f"warning: the current store is damaged ({e})", file=sys.stderr)
    finally:
        con.close()


def untouched(raw):
    """Whether the files that hold data are still what was copied (the -shm is only an index that SQLite rebuilds)."""
    for name in ("engram.db", "engram.db-wal", "engram.db-journal"):
        now, then = STORE / name, raw / name
        if now.exists() != then.exists() or (now.exists() and sha256(now) != sha256(then)):
            return False
    return True


def restore(folder):
    observations, sessions = verify(folder)
    STORE.mkdir(mode=0o700, exist_ok=True)
    fresh, aside = STORE / f"engram.db.restore-{os.getpid()}", STORE / f"replaced-{stamp()}"
    try:
        shutil.copyfile(folder / "engram.db", fresh)
        if sha256(fresh) != sha256(folder / "engram.db"):
            die("the copy does not match the backup")
        if any((STORE / name).exists() for name in FILES):
            raw = aside / "as-found"
            raw.mkdir(mode=0o700, parents=True)
            try:
                for name in FILES:
                    if (STORE / name).exists():
                        shutil.copyfile(STORE / name, raw / name)
            except BaseException:
                shutil.rmtree(aside)   # an incomplete copy; the store has not been opened yet
                raise
            try:
                if LIVE.exists():
                    release_live()
            except SystemExit:
                # Refusing is not proof that nothing changed: SQLite may already have dropped or folded the -wal.
                if untouched(raw):
                    shutil.rmtree(aside)
                else:
                    print(f"the store changed while it was being opened; its files as they were are in {raw}", file=sys.stderr)
                raise
            print(f"previous store: {aside}", flush=True)
            # Every file goes, engram.db last: a -wal left behind would be replayed over the restored store.
            for name in reversed(FILES):
                if (STORE / name).exists():
                    os.replace(STORE / name, aside / name)
        os.replace(fresh, LIVE)
    finally:
        fresh.unlink(missing_ok=True)
    con = read_only(LIVE)
    try:
        if ids(con) != (observations, sessions):
            die(f"the restored store does not match the backup; the previous one is in {aside}")
    finally:
        con.close()
    print(f"restored: observations={len(observations)} sessions={sessions}")


args = sys.argv[1:]
try:
    if args == ["backup"]:
        backup()
    elif len(args) == 2 and args[0] == "verify":
        observations, sessions = verify(Path(args[1]))
        print(f"valid: observations={len(observations)} sessions={sessions}")
    elif len(args) == 2 and args[0] == "check":
        check(Path(args[1]))
    elif len(args) == 3 and args[0] == "restore" and args[2] == "--yes":
        restore(Path(args[1]))
    else:
        die("usage: shift-engram-store.sh backup | verify <dir> | check <dir> | restore <dir> --yes", 2)
except (sqlite3.Error, OSError) as e:
    die(str(e))
PY

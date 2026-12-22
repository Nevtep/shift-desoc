#!/usr/bin/env bash
# Backup and rollback of the Engram store ($HERMES_HOME/.engram/engram.db). SHI-383.
#
#   shift-engram-store.sh backup              consistent copy in $HERMES_HOME/backups/engram/<UTC time>/; prints its path
#   shift-engram-store.sh verify <dir>        checksum and integrity of a backup
#   shift-engram-store.sh check <dir>         the live store is healthy and still holds every memory of that backup
#   shift-engram-store.sh restore <dir> --yes puts the backup back; the current store is moved aside, never deleted
#
# The store runs in WAL mode: recent memories live in engram.db-wal, so copying engram.db alone loses them. The copy goes
# through SQLite's backup API, which is safe while Hermes runs. `restore` needs the gateway stopped and refuses otherwise.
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


def check(folder):
    old, _ = verify(folder)
    con = read_only(LIVE)
    try:
        now, sessions = ids(con)
    finally:
        con.close()
    missing = len(old - now)
    print(f"observations: backup={len(old)} live={len(now)} missing={missing}; live sessions={sessions}; integrity ok")
    sys.exit(1 if missing else 0)


def release_live():
    """Leaving WAL mode needs the store to itself, also across containers, so it fails if anything has it open. It also
    folds the -wal into engram.db, which makes the copy that is moved aside complete."""
    con = sqlite3.connect(LIVE, timeout=2)
    try:
        if con.execute("pragma journal_mode=delete").fetchone()[0] != "delete":
            die("the Engram store is in use: stop the gateway first")
    except sqlite3.OperationalError as e:
        die(f"the Engram store is in use or cannot be opened ({e}): stop the gateway first")
    except sqlite3.DatabaseError as e:
        print(f"warning: the current store is damaged ({e}); it is moved aside as it is", file=sys.stderr)
    finally:
        con.close()


def restore(folder):
    observations, sessions = verify(folder)
    STORE.mkdir(mode=0o700, exist_ok=True)
    fresh = STORE / f"engram.db.restore-{os.getpid()}"
    shutil.copyfile(folder / "engram.db", fresh)
    try:
        if sha256(fresh) != sha256(folder / "engram.db"):
            die("the copy does not match the backup")
        if LIVE.exists():
            release_live()
            aside = STORE / f"replaced-{stamp()}"
            aside.mkdir(mode=0o700)
            for name in ("engram.db-wal", "engram.db-shm", "engram.db"):
                if (STORE / name).exists():
                    os.replace(STORE / name, aside / name)
            print(f"previous store: {aside}")
        os.replace(fresh, LIVE)
    finally:
        fresh.unlink(missing_ok=True)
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

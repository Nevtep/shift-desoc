#!/usr/bin/env bash
# shift-engram-store.sh: backup, verify, check and restore of the Engram store, on throwaway WAL databases. SHI-383.
# Set ENGRAM_BIN to a real engram binary to also prove that it opens a restored store.
#
#   bash hermes-bootstrap/tests/engram-store.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/hermes-bootstrap/scripts/shift-engram-store.sh"
WORK="$(mktemp -d)"
holder=""
cleanup() { [[ -z "$holder" ]] || kill "$holder" 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
export HERMES_HOME="$WORK/home"
DB="$HERMES_HOME/.engram/engram.db"
mkdir -p "$HERMES_HOME/.engram"

sql() { # <db> <statement>: runs it and prints the first column of every row
  python3 - "$1" "$2" <<'PY'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
for row in c.execute(sys.argv[2]):
    print(row[0])
c.commit()
PY
}
# A store whose last write lives only in the WAL: the writer exits without closing, so nothing is checkpointed.
python3 - "$DB" <<'PY'
import os, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute("pragma journal_mode=wal")
c.execute("pragma wal_autocheckpoint=0")
c.execute("create table observations (id integer primary key, title text, content text default 'text', deleted_at text)")
c.execute("create table sessions (id text primary key)")
c.execute("insert into sessions values ('s1')")
c.commit()
c.execute("pragma wal_checkpoint(truncate)")
c.executemany("insert into observations (id, title) values (?, ?)", [(1, "one"), (2, "two"), (3, "three")])
c.commit()
os._exit(0)
PY
run() { local out="$1"; shift; rc=0; bash "$SCRIPT" "$@" > "$out" 2>&1 || rc=$?; }

cp "$DB" "$WORK/plain-copy.db"
check "fixture: a plain copy of engram.db loses the WAL rows" test "$(sql "$WORK/plain-copy.db" 'select count(*) from observations')" = 0

run "$WORK/backup.out" backup
B="$(sed -n 's/^backup: //p' "$WORK/backup.out")"
check "backup succeeds and prints its directory" test "$rc" = 0 -a -d "$B"
check "backup reports the counts" grep -q 'observations=3 sessions=1' "$WORK/backup.out"
check "backup holds the rows that were only in the WAL" test "$(sql "$B/engram.db" 'select count(*) from observations')" = 3
check "backup files are private" test "$(mode "$B")/$(mode "$B/engram.db")" = 700/600
check "backup leaves the live store untouched" test "$(sql "$DB" 'select count(*) from observations')" = 3
run "$WORK/verify.out" verify "$B"; check "verify accepts a good backup" test "$rc" = 0

sql "$DB" "insert into observations (id, title) values (4, 'four')"
run "$WORK/check.out" check "$B"
check "check passes when the live store holds everything in the backup" test "$rc" = 0
check "check reports both counts" grep -q 'backup=3 live=4 missing=0' "$WORK/check.out"
sql "$DB" "delete from observations where id = 2"
run "$WORK/lost.out" check "$B"
check "check fails when a memory of the backup is gone" test "$rc" = 1
check "check says how many are missing" grep -q 'missing=1' "$WORK/lost.out"

sql "$DB" "insert into observations (id, title) values (2, 'two')"
for change in "update observations set deleted_at = 'now' where id = 1" "update observations set content = '' where id = 1" "delete from sessions"; do
  sql "$DB" "$change"
  run "$WORK/quiet.out" check "$B"; check "check notices: $change" test "$rc" = 1
  sql "$DB" "update observations set deleted_at = null, content = 'text'"; sql "$DB" "insert or ignore into sessions values ('s1')"
done
run "$WORK/check2.out" check "$B"; check "check passes again once nothing is lost" test "$rc" = 0
sql "$DB" "delete from observations where id = 2"

cp -R "$B" "$WORK/bad"; printf 'x' >> "$WORK/bad/engram.db"
run "$WORK/bad.out" verify "$WORK/bad"; check "verify rejects a modified backup" test "$rc" != 0
run "$WORK/badrestore.out" restore "$WORK/bad" --yes
check "restore refuses a modified backup and keeps the live store" test "$rc" != 0 -a "$(sql "$DB" 'select count(*) from observations')" = 3
run "$WORK/noyes.out" restore "$B"
check "restore without --yes changes nothing" test "$rc" = 2 -a "$(sql "$DB" 'select count(*) from observations')" = 3

python3 - "$DB" "$WORK/held" <<'PY' &
import sqlite3, sys, time
c = sqlite3.connect(sys.argv[1]); c.execute("select count(*) from observations").fetchone()
open(sys.argv[2], "w").close(); time.sleep(60)
PY
holder=$!
for _ in $(seq 50); do [[ -e "$WORK/held" ]] && break; sleep 0.1; done
run "$WORK/busy.out" restore "$B" --yes
check "restore refuses while another process has the store open" test "$rc" != 0
check "restore explains that the gateway must be stopped" grep -qi 'stop the gateway' "$WORK/busy.out"
check "a refused restore of a healthy store leaves no copy behind" test -z "$(find "$HERMES_HOME/.engram" -name 'replaced-*')"
check "a refused restore changes nothing" test "$(sql "$DB" 'select count(*) from observations')" = 3
kill "$holder"; wait "$holder" 2>/dev/null || true; holder=""

run "$WORK/restore.out" restore "$B" --yes
aside="$(sed -n 's/^previous store: //p' "$WORK/restore.out")"
check "restore succeeds" test "$rc" = 0
check "the live store is the backup again" test "$(sql "$DB" "select group_concat(title) from observations")" = "one,two,three"
check "the previous store is kept, complete" test "$(sql "$aside/engram.db" "select group_concat(title) from observations")" = "one,three,four"
check "the restored store is private" test "$(mode "$DB")" = 600
check "the backup is still valid after the restore" bash "$SCRIPT" verify "$B"

printf 'not a database, not even close to one' > "$DB"; rm -f "$DB-wal" "$DB-shm"
run "$WORK/corrupt.out" restore "$B" --yes
check "a corrupt live store can be restored" test "$rc" = 0 -a "$(sql "$DB" 'select count(*) from observations')" = 3

# Hard cases of a damaged store, each with 20 memories that live only in the WAL.
damaged_store() { # <home>: a db with 1 memory and a WAL with 20 more, left by a process that died
  mkdir -p "$1/.engram"; python3 - "$1/.engram/engram.db" <<'PY'
import os, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute("pragma journal_mode=wal"); c.execute("pragma wal_autocheckpoint=0")
c.execute("create table observations (id integer primary key, title text, content text, deleted_at text)")
c.execute("create table sessions (id text primary key)")
c.execute("insert into observations values (1000, 'base', 'x', null)"); c.commit()
c.execute("pragma wal_checkpoint(truncate)")
for i in range(20):
    c.execute("insert into observations values (?, 'wal', ?, null)", (2000 + i, "y" * 9000)); c.commit()
os._exit(0)
PY
}
hard() { # <name>: restores the good backup over $H and checks the outcome
  cp "$H/.engram/engram.db-wal" "$WORK/wal.before"
  rc=0; HERMES_HOME="$H" bash "$SCRIPT" restore "$B" --yes > "$WORK/hard.out" 2>&1 || rc=$?
  check "$1: restore succeeds" test "$rc" = 0
  titles="$(sql "$H/.engram/engram.db" "select group_concat(title) from observations" 2>&1 || true)"
  check "$1: the live store is exactly the backup" test "$titles" = "one,two,three"
  check "$1: the original WAL is kept byte for byte" bash -c "find '$H/.engram' -mindepth 2 -name engram.db-wal -exec cmp -s {} '$WORK/wal.before' \\; -print | grep -q ."
}
H="$WORK/h1"; damaged_store "$H"; rm "$H/.engram/engram.db"; hard "engram.db missing, WAL left behind"
H="$WORK/h2"; damaged_store "$H"; : > "$H/.engram/engram.db"; hard "engram.db empty"
H="$WORK/h3"; damaged_store "$H"
python3 - "$H/.engram/engram.db-wal" <<'PY'
import sys
with open(sys.argv[1], "r+b") as f:
    f.seek(32 + 24 + 100); f.write(b"\xff" * 64)   # inside the first frame: SQLite drops every frame from here on
PY
hard "WAL damaged"

# An empty engram.db held open by a process: opening it makes SQLite drop the WAL, so a refusal must keep the copy.
H="$WORK/h5"; damaged_store "$H"; : > "$H/.engram/engram.db"; cp "$H/.engram/engram.db-wal" "$WORK/wal.before"
python3 - "$H/.engram/engram.db" "$WORK/held5" <<'PY' &
import fcntl, struct, sys, time
f = open(sys.argv[1], "r+b")
fcntl.lockf(f, fcntl.LOCK_SH | fcntl.LOCK_NB, 510, 0x40000000 + 2)   # the lock of a SQLite reader
open(sys.argv[2], "w").close(); time.sleep(60)
PY
holder=$!
for _ in $(seq 50); do [[ -e "$WORK/held5" ]] && break; sleep 0.1; done
rc=0; HERMES_HOME="$H" bash "$SCRIPT" restore "$B" --yes > "$WORK/held5.out" 2>&1 || rc=$?
kill "$holder"; wait "$holder" 2>/dev/null || true; holder=""
check "empty store in use: restore refuses" test "$rc" = 1
check "empty store in use: the WAL still exists byte for byte" bash -c "find '$H/.engram' -name engram.db-wal -exec cmp -s {} '$WORK/wal.before' \\; -print | grep -q ."
check "empty store in use: a kept copy is announced" bash -c "[[ -e '$H/.engram/engram.db-wal' ]] || grep -q 'as-found' '$WORK/held5.out'"

if [[ "$(id -u)" != 0 ]]; then
  H="$WORK/h6"; damaged_store "$H"; chmod 000 "$H/.engram/engram.db-wal"
  rc=0; HERMES_HOME="$H" bash "$SCRIPT" restore "$B" --yes > "$WORK/h6.out" 2>&1 || rc=$?
  check "a copy that fails half way is removed and the store is not touched" test "$rc" != 0 -a -z "$(find "$H/.engram" -name 'replaced-*' -o -name '*.restore-*')" -a -e "$H/.engram/engram.db-wal"
fi

# A backup that is corrupt but matches its checksum, and one that fails half way.
mkdir "$WORK/rotten"
python3 - "$B/engram.db" "$WORK/rotten" <<'PY'
import hashlib, pathlib, sys
b = bytearray(open(sys.argv[1], "rb").read()); b[4096:] = b"\x5a" * (len(b) - 4096)
out = pathlib.Path(sys.argv[2]); (out / "engram.db").write_bytes(b)
(out / "SHA256SUMS").write_text(hashlib.sha256(b).hexdigest() + "  engram.db\n")
PY
mkdir "$WORK/subtle"   # every page reads fine; only the integrity check sees the NULL in a NOT NULL column
python3 - "$WORK/subtle" <<'PY'
import hashlib, pathlib, sqlite3, sys
out = pathlib.Path(sys.argv[1]); c = sqlite3.connect(out / "engram.db")
c.execute("create table observations (id integer primary key, title text)"); c.execute("create table sessions (id text)")
c.execute("insert into observations values (1, null)"); c.commit()
c.execute("pragma writable_schema=on")
c.execute("update sqlite_master set sql = 'create table observations (id integer primary key, title text not null)' where name = 'observations'")
c.commit(); c.close()
(out / "SHA256SUMS").write_text(hashlib.sha256((out / "engram.db").read_bytes()).hexdigest() + "  engram.db\n")
PY
run "$WORK/subtle.out" verify "$WORK/subtle"; check "verify runs the integrity check" test "$rc" = 1
check "and names it" grep -q 'integrity check' "$WORK/subtle.out"
run "$WORK/rotten.out" verify "$WORK/rotten"; check "verify rejects a corrupt database whose checksum matches" test "$rc" != 0
mkdir -p "$WORK/h4/.engram"; printf 'garbage that is long enough to be read as a header, and is not one' > "$WORK/h4/.engram/engram.db"
HERMES_HOME="$WORK/h4" run "$WORK/half.out" backup
check "a backup that fails half way is removed" test "$rc" != 0 -a -z "$(ls -A "$WORK/h4/backups/engram")"

rm -f "$DB"*
run "$WORK/none.out" backup; check "backup fails when there is no store" test "$rc" != 0
check "a failed backup leaves no directory behind" test "$(find "$HERMES_HOME/backups/engram" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = 1

if [[ -n "${ENGRAM_BIN:-}" ]]; then
  export HOME="$WORK/home2" HERMES_HOME="$WORK/home2" ENGRAM_DATA_DIR="$WORK/home2/.engram"; mkdir -p "$HOME"; cd "$HOME"
  "$ENGRAM_BIN" save "kept memory" "before the backup" --project probe >/dev/null
  run "$WORK/real.out" backup; R="$(sed -n 's/^backup: //p' "$WORK/real.out")"
  "$ENGRAM_BIN" save "later memory" "after the backup" --project probe >/dev/null
  run "$WORK/real2.out" restore "$R" --yes
  check "real engram: the restored store has the old memory" bash -c "'$ENGRAM_BIN' search 'kept memory' --project probe | grep -q 'kept memory'"
  check "real engram: and not the later one" bash -c "! '$ENGRAM_BIN' search 'later memory' --project probe | grep -q 'after the backup'"
else
  echo "skip - real engram cases (set ENGRAM_BIN)"
fi

# One Engram version everywhere.
want="$(sed -n 's/^ARG ENGRAM_VERSION=//p' "$ROOT/docker/Dockerfile.hermes")"
check "the image pins 3.8.0" test "$want" = 3.8.0
check "the compose default is the same version" grep -qF "ENGRAM_VERSION: \${ENGRAM_VERSION:-$want}" "$ROOT/docker-compose.hermes.yml"
check "the env example is the same version" grep -qx "ENGRAM_VERSION=$want" "$ROOT/.env.hermes.example"

echo
if (( failures )); then echo "$failures check(s) failed" >&2; exit 1; fi
echo "all engram-store checks passed"

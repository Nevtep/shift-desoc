#!/usr/bin/env python3
"""Persistent Telegram approval of reels (SHI-373). No network here: the Hermes plugin sends and receives, this module decides.

A finished reel that passed QC becomes a request. The owner answers with three buttons. Only a tap of the configured approver,
in the approver's own chat, on the newest version of a request that is still pending and not expired, creates an approval.
The approval is bound to the publication key, the SHA-256 of the video and of the caption, the slot and an expiry, and sealed
with an HMAC whose key lives in a 0600 file. Waiting is a database row and a timer (`tick`), never a process.

Limit, stated in odd/tasks/shi-373-instagram-reel-publish.md: the agent and the gateway run as the same system user, so the
seal defends against mistakes, stale buttons and double taps, not against a compromised agent.
"""
import contextlib
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from pathlib import Path

DAY = 86400.0
HOUR = 3600.0
LIVE = ("pending", "awaiting_changes", "changes_received", "approved")
SUPERSEDABLE = LIVE + ("consumed",)   # a claimed approval that did not reach media_publish yet can still be withdrawn
TZ = ZoneInfo("America/Argentina/Cordoba")
BACKOFF = (60.0, 300.0, 900.0, 900.0, 900.0)    # after the 1st, 2nd... failed delivery of an outbox item
MAX_TRIES = 5
TELEGRAM_VIDEO_LIMIT = 50 * 1024 * 1024
LABELS = (("a", "✅ Aprobar"), ("c", "✏️ Solicitar cambios"), ("r", "❌ Rechazar"))
SCHEMA = """
create table if not exists requests (
  id integer primary key autoincrement, key text not null, version integer not null,
  video_path text not null, video_sha text not null, caption text not null, caption_sha text not null,
  title text, series text, duration_s real, slot real not null, status text not null, nonce text not null,
  created_at real not null, expires_at real not null, reminded_at real, decided_at real, message_id integer);
create index if not exists requests_key on requests(key);
create table if not exists approvals (
  id integer primary key autoincrement, request_id integer not null unique, key text not null, video_sha text not null,
  caption_sha text not null, approver_id integer not null, chat_id integer not null, slot real not null, expires_at real not null,
  decided_at real not null, update_id integer, nonce text not null, status text not null, seal text not null, consumed_at real);
create table if not exists outbox (
  id integer primary key autoincrement, request_id integer not null, kind text not null, text text not null,
  buttons text not null, video_path text, created_at real not null, sent_at real, message_id integer,
  attempts integer not null default 0, next_try_at real not null default 0, video_sent_at real, degraded integer not null default 0,
  edit_done integer not null default 0, note text);
create table if not exists changes (id integer primary key autoincrement, request_id integer not null, text text not null, at real not null);
create table if not exists seen_updates (update_id integer primary key, at real not null);
"""


class ApprovalError(Exception):
    pass


class Lapsed(ApprovalError):
    """The approval expired or its slot window closed without publishing."""


class ContentChanged(ApprovalError):
    """The video or the caption is no longer the approved one."""


class NotYet(ApprovalError):
    """The approval is good but its slot has not arrived: the publisher waits, it is not a failure."""


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def next_slot_policy(now):
    """The next Monday, Wednesday or Friday at 16:00 in Córdoba that is strictly after now + 3 h."""
    floor = datetime.fromtimestamp(now + 3 * HOUR, TZ)
    day = floor.date()
    for _ in range(8):
        if day.weekday() in (0, 2, 4):
            cand = datetime(day.year, day.month, day.day, 16, 0, tzinfo=TZ)
            if cand > floor:
                return cand.timestamp()
        day += timedelta(days=1)
    raise ApprovalError("no slot found")


DEFAULT_ALLOWED = ("/opt/data/outputs", "/opt/data/instagram-publish")


def allowed_dirs_from(environ):
    """The directories a reel may live in: the defaults plus SHIFT_REEL_ALLOWED_DIRS (colon separated)."""
    extra = [x for x in (environ.get("SHIFT_REEL_ALLOWED_DIRS") or "").split(":") if x.strip()]
    return [Path(x).resolve() for x in (*DEFAULT_ALLOWED, *extra)]


def _slot_text(slot):
    utc = datetime.fromtimestamp(slot, timezone.utc)
    local = utc + timedelta(hours=-3)
    return f"{utc:%Y-%m-%d %H:%M} UTC ({local:%H:%M} hora de Córdoba)"


class Store:
    # The error classes travel with the store so a caller that loaded this file as its own module catches the right ones.
    ApprovalError, NotYet, Lapsed, ContentChanged = ApprovalError, NotYet, Lapsed, ContentChanged

    def __init__(self, db_path, key_path, approver_id, clock=time.time, days=7, reminder_hours=24, grace_hours=2, next_slot=None, allowed_dirs=None):
        self.db_path, self.key_path = Path(db_path), Path(key_path)
        self.approver_id, self.clock, self.days, self.reminder_hours = int(approver_id), clock, days, reminder_hours
        self.grace = grace_hours * HOUR
        self.allowed_dirs = [Path(p).resolve() for p in allowed_dirs] if allowed_dirs is not None else None
        self.next_slot = next_slot or next_slot_policy
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._key = self._load_key()
        with self._tx() as c:
            for statement in filter(None, (x.strip() for x in SCHEMA.split(";"))):
                c.execute(statement)
            have = {r["name"] for r in c.execute("pragma table_info(outbox)")}
            for col, decl in (("attempts", "integer not null default 0"), ("next_try_at", "real not null default 0"),
                              ("video_sent_at", "real"), ("degraded", "integer not null default 0"),
                              ("edit_done", "integer not null default 0"), ("note", "text")):
                if col not in have:
                    c.execute(f"alter table outbox add column {col} {decl}")

    # -- plumbing -----------------------------------------------------------------------------------------------------
    def _load_key(self):
        """The key appears whole and private or not at all: it is written to a 0600 temp file, synced, then linked into place
        (link fails if another process got there first, and that one's key wins). A key under 32 bytes is refused."""
        self.key_path.parent.mkdir(parents=True, exist_ok=True)
        if not self.key_path.exists():
            tmp = self.key_path.with_name(f"{self.key_path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(secrets.token_bytes(32))
                    f.flush()
                    os.fsync(f.fileno())
                try:
                    os.link(tmp, self.key_path)
                except FileExistsError:
                    pass
            finally:
                with contextlib.suppress(OSError):
                    os.unlink(tmp)
        os.chmod(self.key_path, 0o600)
        key = self.key_path.read_bytes()
        if len(key) < 32:
            raise ApprovalError(f"the approval key file {self.key_path} is {len(key)} bytes; it must be at least 32 "
                                "(remove it only if no approval is pending, a new one is created on the next start)")
        return key

    @contextlib.contextmanager
    def _tx(self):
        conn = sqlite3.connect(self.db_path, timeout=30, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("pragma journal_mode=wal")
            conn.execute("begin immediate")
            yield conn
            conn.execute("commit")
        except BaseException:
            with contextlib.suppress(sqlite3.Error):
                conn.execute("rollback")
            raise
        finally:
            conn.close()

    def _seal(self, row):
        fields = ("request_id", "key", "video_sha", "caption_sha", "approver_id", "chat_id", "slot", "expires_at", "decided_at",
                  "update_id", "nonce")
        text = "|".join(repr(row[f]) if isinstance(row[f], float) else str(row[f]) for f in fields)
        return hmac.new(self._key, text.encode(), hashlib.sha256).hexdigest()

    @staticmethod
    def _dict(row):
        return dict(row) if row is not None else None

    # -- requests -----------------------------------------------------------------------------------------------------
    def create_request(self, key, video_path, caption, title, series, duration_s, slot, qc_ok):
        if not qc_ok:
            raise ApprovalError("the reel has not passed the quality control")
        self.check_video_path(video_path)
        if not Path(video_path).is_file():
            raise ApprovalError("the video file does not exist")
        self._check_slot(float(slot))
        video_sha, caption_sha = sha256_file(video_path), sha256_text(caption)
        with self._tx() as c:
            return self._insert(c, key, str(video_path), video_sha, caption, caption_sha, title, series, duration_s, float(slot))

    def check_video_path(self, video_path):
        """The video must resolve (symlinks and .. followed) to a place under one of the allowed directories.
        A Telegram review copy (shift-reel-review-copy.py) is only for watching: it is never a video to approve or publish."""
        if any(".review." in p.name for p in (Path(video_path), Path(video_path).resolve())):
            raise ApprovalError("this file is a Telegram review copy; use the original video")
        if self.allowed_dirs is None:
            return
        real = Path(video_path).resolve()
        if not any(real == d or d in real.parents for d in self.allowed_dirs):
            raise ApprovalError(f"the video is not under an allowed directory ({', '.join(str(d) for d in self.allowed_dirs)})")

    def _check_slot(self, slot):
        now = self.clock()
        if slot <= now:
            raise ApprovalError("the slot is in the past; propose a later one")
        if slot >= now + self.days * DAY:
            raise ApprovalError(f"the slot is after the approval would expire ({self.days} days); propose an earlier one")

    def _insert(self, c, key, video_path, video_sha, caption, caption_sha, title, series, duration_s, slot):
        now = self.clock()
        for row in c.execute("select id, status from requests where key = ? and status in (?,?,?,?,?)", (key,) + SUPERSEDABLE).fetchall():
            self._retire(c, row["id"], "superseded", "superseded", "Esta versión fue reemplazada por una nueva.")
        version = (c.execute("select coalesce(max(version), 0) from requests where key = ?", (key,)).fetchone()[0]) + 1
        nonce = secrets.token_hex(4)
        cur = c.execute(
            "insert into requests (key, version, video_path, video_sha, caption, caption_sha, title, series, duration_s, slot, status, "
            "nonce, created_at, expires_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (key, version, video_path, video_sha, caption, caption_sha, title, series, duration_s, slot, "pending", nonce, now,
             now + self.days * DAY))
        req = self._dict(c.execute("select * from requests where id = ?", (cur.lastrowid,)).fetchone())
        msg = self.render(req)
        c.execute("insert into outbox (request_id, kind, text, buttons, video_path, created_at) values (?,?,?,?,?,?)",
                  (req["id"], "request", msg["text"], json.dumps(msg["buttons"]), video_path, now))
        return req

    def _retire(self, c, request_id, status, kind, text):
        """Close a request: its buttons stop working and, if it had a message, the plugin edits it."""
        c.execute("update requests set status = ?, decided_at = ? where id = ?", (status, self.clock(), request_id))
        c.execute("update approvals set status = ? where request_id = ? and status in ('approved', 'consumed')", (status, request_id))
        c.execute("insert into outbox (request_id, kind, text, buttons, video_path, created_at) values (?,?,?,?,?,?)",
                  (request_id, kind, text, "[]", None, self.clock()))

    def get(self, request_id):
        with self._tx() as c:
            return self._dict(c.execute("select * from requests where id = ?", (request_id,)).fetchone())

    def request_for_approval(self, approval_id):
        """The request row an approval belongs to (what `due()` returns for it), or None."""
        with self._tx() as c:
            return self._dict(c.execute("select r.* from approvals a join requests r on r.id = a.request_id where a.id = ?",
                                        (approval_id,)).fetchone())

    def latest(self, key):
        with self._tx() as c:
            return self._dict(c.execute("select * from requests where key = ? order by id desc limit 1", (key,)).fetchone())

    def render(self, req):
        d = req["duration_s"] or 0
        text = (f"🎬 {req['title']}\nSerie: {req['series']}\nDuración: {int(d // 60)}:{int(d % 60):02d}\n"
                f"Publicación propuesta: {_slot_text(req['slot'])}\nVigencia de esta aprobación: {self.days} días\n\n"
                f"Caption completo:\n{req['caption']}")
        buttons = [{"text": label, "callback_data": f"rv:{a}:{req['id']}:{req['nonce']}"} for a, label in LABELS]
        return {"text": text, "buttons": buttons, "video_path": req["video_path"], "caption": req["caption"]}

    # -- delivery -----------------------------------------------------------------------------------------------------
    def pending_outbox(self):
        """What is due now: not sent and past its backoff. Each item says which of its parts (video, message) already went."""
        now = self.clock()
        with self._tx() as c:
            rows = c.execute("select o.*, r.message_id as request_message_id, r.video_sha as request_video_sha from outbox o left join requests r on r.id = o.request_id "
                             "where o.sent_at is null and o.next_try_at <= ? order by o.id", (now,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["buttons"] = json.loads(d["buttons"])
            d["video_sent"] = d["video_sent_at"] is not None
            out.append(d)
        return out

    def mark_sent(self, outbox_id, message_id=None):
        with self._tx() as c:
            c.execute("update outbox set sent_at = ?, message_id = ? where id = ?", (self.clock(), message_id, outbox_id))
            row = c.execute("select request_id, kind from outbox where id = ?", (outbox_id,)).fetchone()
            if row and row["kind"] in ("request", "reminder") and message_id is not None:
                c.execute("update requests set message_id = ? where id = ?", (message_id, row["request_id"]))

    def mark_video_sent(self, outbox_id):
        """The video part went out: a retry of the message part must not upload it again."""
        with self._tx() as c:
            c.execute("update outbox set video_sent_at = ? where id = ?", (self.clock(), outbox_id))

    def mark_edit_done(self, outbox_id):
        with self._tx() as c:
            c.execute("update outbox set edit_done = 1 where id = ?", (outbox_id,))

    def delivery_failed(self, outbox_id):
        """One failed try: wait 1, 5, 15 min (then 15). After MAX_TRIES an item that still has a video degrades to text only.
        Returns 'retry' or 'degraded'."""
        now = self.clock()
        with self._tx() as c:
            row = dict(c.execute("select * from outbox where id = ?", (outbox_id,)).fetchone())
            tries = row["attempts"] + 1
            if tries >= MAX_TRIES and row["video_path"] and row["video_sent_at"] is None:
                self._degrade(c, row, "no pude enviar el video a Telegram después de varios intentos")
                return "degraded"
            c.execute("update outbox set attempts = ?, next_try_at = ? where id = ?",
                      (tries, now + BACKOFF[min(tries, len(BACKOFF)) - 1], outbox_id))
            return "retry"

    def annotate(self, outbox_id, note):
        """Add a line to the text of an item that was not sent yet, once: a retry finds it there."""
        with self._tx() as c:
            text = c.execute("select text from outbox where id = ?", (outbox_id,)).fetchone()["text"]
            if note not in text:
                text = f"{text}\n\n{note}"
                c.execute("update outbox set text = ?, note = ? where id = ?", (text, note, outbox_id))
            return text

    def degrade(self, outbox_id, reason):
        """Send this item as text only (the video cannot go): the same buttons, the key, title, series, slot and the video's
        path on the server, plus a notice that delivery degraded."""
        with self._tx() as c:
            row = dict(c.execute("select * from outbox where id = ?", (outbox_id,)).fetchone())
            if row["video_path"] and row["video_sent_at"] is None:
                return self._degrade(c, row, reason)

    def _degrade(self, c, row, reason):
        req = c.execute("select * from requests where id = ?", (row["request_id"],)).fetchone()
        path = row["video_path"]
        row["text"] = row["text"].replace(f"\n\n{row['note']}", "") if row["note"] else row["text"]     # the copy it announced did not go
        where = f"\n\n⚠️ El video no se pudo enviar por Telegram ({reason}). Está en el servidor: {path}"
        if req is not None:
            where += f"\nClave: {req['key']}"
        c.execute("update outbox set text = ?, video_path = null, degraded = 1, attempts = 0, next_try_at = 0 where id = ?",
                  (row["text"] + where, row["id"]))
        self._degraded_text = row["text"] + where
        title = (req["title"] if req is not None else None) or "reel"
        c.execute("insert into outbox (request_id, kind, text, buttons, video_path, created_at) values (?,?,?,?,?,?)",
                  (row["request_id"], "notice", f"⚠️ La entrega de «{title}» se degradó a solo texto: {reason}. El video está en {path}.",
                   "[]", None, self.clock()))
        return row["text"] + where

    # -- decisions ----------------------------------------------------------------------------------------------------
    def handle_callback(self, data, user_id, chat_id, update_id):
        no = lambda answer, **kw: {"ok": False, "answer": answer, **kw}
        parts = (data or "").split(":")
        if len(parts) != 4 or parts[0] != "rv" or parts[1] not in ("a", "c", "r") or not parts[2].isdigit():
            return no("Botón no válido.")
        action, request_id, nonce = parts[1], int(parts[2]), parts[3]
        with self._tx() as c:
            if int(user_id) != self.approver_id or int(chat_id) != self.approver_id:
                return no("No estás autorizado para aprobar reels.")      # a stranger's update is never recorded
            if update_id is not None:
                if c.execute("select 1 from seen_updates where update_id = ?", (update_id,)).fetchone():
                    return no("Ese toque ya fue procesado.")
                c.execute("insert into seen_updates (update_id, at) values (?,?)", (update_id, self.clock()))
            req = c.execute("select * from requests where id = ?", (request_id,)).fetchone()
            if req is None or not hmac.compare_digest(str(req["nonce"]), nonce):
                return no("Botón no válido.")
            req = dict(req)
            if req["status"] != "pending":
                used = req["status"] in ("approved", "consumed", "published", "rejected", "awaiting_changes", "changes_received")
                return no("Esta solicitud ya fue usada." if used else "Esta solicitud ya no es válida (versión anterior o vencida).",
                          request_id=request_id)
            now = self.clock()
            if now >= req["expires_at"]:
                self._retire(c, request_id, "expired", "expired", "Esta solicitud venció sin respuesta. No se publicó nada.")
                return no("La solicitud venció. Pedí que se solicite de nuevo.", request_id=request_id)
            if action == "r":
                c.execute("update requests set status = 'rejected', decided_at = ? where id = ?", (now, request_id))
                return {"ok": True, "answer": "Rechazado. Guardé el material y su historial; no lo regenero.", "request_id": request_id,
                        "regenerate": False, "status": "rejected"}
            if action == "c":
                c.execute("update requests set status = 'awaiting_changes', decided_at = ? where id = ?", (now, request_id))
                return {"ok": True, "answer": "Dale, contame qué cambiar.", "request_id": request_id, "status": "awaiting_changes",
                        "ask": "¿Qué querés modificar? Respondé con el texto de los cambios."}
            # approve: the files must still be the ones the owner saw, and the slot must still be ahead.
            try:
                same = sha256_file(req["video_path"]) == req["video_sha"]
            except OSError:
                same = False
            if not same:
                self._retire(c, request_id, "superseded", "superseded", "El video cambió: esta versión ya no es válida.")
                return no("El video cambió desde que lo viste. Esperá la nueva versión.", request_id=request_id)
            if req["slot"] <= now:
                self._retire(c, request_id, "superseded", "superseded", "Pasó el horario propuesto; te mando uno nuevo.")
                new = self._insert(c, req["key"], req["video_path"], req["video_sha"], req["caption"], req["caption_sha"], req["title"],
                                   req["series"], req["duration_s"], float(self.next_slot(now)))
                return no("El horario ya pasó; te propuse uno nuevo.", request_id=request_id, new_request_id=new["id"])
            row = {"request_id": request_id, "key": req["key"], "video_sha": req["video_sha"], "caption_sha": req["caption_sha"],
                   "approver_id": self.approver_id, "chat_id": self.approver_id, "slot": req["slot"], "expires_at": req["expires_at"],
                   "decided_at": now, "update_id": update_id, "nonce": req["nonce"]}
            c.execute("insert into approvals (request_id, key, video_sha, caption_sha, approver_id, chat_id, slot, expires_at, decided_at, "
                      "update_id, nonce, status, seal) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (*row.values(), "approved", self._seal(row)))
            c.execute("update requests set status = 'approved', decided_at = ? where id = ?", (now, request_id))
            return {"ok": True, "answer": "Aprobado. Se publica esta versión exacta en el horario acordado.", "request_id": request_id,
                    "status": "approved"}

    def handle_text(self, user_id, chat_id, text, reply_to=None):
        """The owner's message after Solicitar cambios. It is taken only when it is a Telegram reply to a message of a request
        waiting for changes, or when exactly one request is waiting and it asked less than 24 h ago. Otherwise None."""
        if int(user_id) != self.approver_id or int(chat_id) != self.approver_id:
            return None
        now = self.clock()
        with self._tx() as c:
            waiting = [dict(r) for r in c.execute("select * from requests where status = 'awaiting_changes' and ? < expires_at order by id",
                                                  (now,)).fetchall()]
            req = None
            if reply_to is not None:
                for r in waiting:
                    if c.execute("select 1 from outbox where request_id = ? and message_id = ?", (r["id"], int(reply_to))).fetchone():
                        req = r
            elif len(waiting) == 1 and now - (waiting[0]["decided_at"] or 0) <= DAY:
                req = waiting[0]
            if req is None:
                return None
            c.execute("insert into changes (request_id, text, at) values (?,?,?)", (req["id"], text, now))
            c.execute("update requests set status = 'changes_received' where id = ?", (req["id"],))
            return {"request_id": req["id"], "change": text, "version": req["version"],
                    "context": {k: req[k] for k in ("key", "title", "series", "caption", "video_path", "slot", "version")}}

    def changes(self):
        """What the daily agent regenerates from: requests in changes_received with the owner's text. A new `request` for
        the key supersedes the old one and removes it from this list."""
        with self._tx() as c:
            rows = c.execute("select r.id, r.key, r.version, r.title, r.series, r.caption, r.video_path, r.slot, r.expires_at, "
                             "(select text from changes where request_id = r.id order by id desc limit 1) as text, "
                             "(select at from changes where request_id = r.id order by id desc limit 1) as changed_at "
                             "from requests r where r.status = 'changes_received' order by r.id").fetchall()
        return [{"request_id": r["id"], "key": r["key"], "version": r["version"], "text": r["text"], "title": r["title"],
                 "series": r["series"], "caption": r["caption"], "video_path": r["video_path"], "slot": r["slot"],
                 "expires_at": r["expires_at"], "changed_at": r["changed_at"]} for r in rows]

    # -- time ---------------------------------------------------------------------------------------------------------
    def tick(self):
        """Expire, remind once, and re-propose when an approved slot passed. Cheap and idempotent: no LLM, no process waiting."""
        now, done = self.clock(), {"expired": 0, "reminded": 0, "reproposed": 0}
        with self._tx() as c:
            c.execute("delete from seen_updates where at < ?", (now - 30 * DAY,))
            for r in c.execute("select * from requests where status in ('pending', 'awaiting_changes', 'changes_received')").fetchall():
                if now >= r["expires_at"]:
                    self._retire(c, r["id"], "expired", "expired", "Esta solicitud venció sin respuesta. No se publicó nada.")
                    done["expired"] += 1
                elif r["status"] == "pending" and r["reminded_at"] is None and now >= r["created_at"] + self.reminder_hours * HOUR:
                    msg = self.render(dict(r))
                    c.execute("update requests set reminded_at = ? where id = ?", (now, r["id"]))
                    c.execute("insert into outbox (request_id, kind, text, buttons, video_path, created_at) values (?,?,?,?,?,?)",
                              (r["id"], "reminder", "⏰ Recordatorio: sigue pendiente tu respuesta.\n\n" + msg["text"],
                               json.dumps(msg["buttons"]), None, now))
                    done["reminded"] += 1
            for a in c.execute("select a.id, a.request_id from approvals a where a.status in ('approved', 'consumed') and a.slot + ? <= ?",
                               (self.grace, now)).fetchall():
                req = dict(c.execute("select * from requests where id = ?", (a["request_id"],)).fetchone())
                c.execute("update approvals set status = 'slot_passed' where id = ?", (a["id"],))
                self._retire(c, req["id"], "slot_passed", "superseded", "Pasó el horario sin publicarse; te propongo uno nuevo.")
                self._insert(c, req["key"], req["video_path"], req["video_sha"], req["caption"], req["caption_sha"], req["title"],
                             req["series"], req["duration_s"], float(self.next_slot(now)))
                done["reproposed"] += 1
        return done

    def renew(self, key, slot):
        with self._tx() as c:
            req = c.execute("select * from requests where key = ? order by id desc limit 1", (key,)).fetchone()
            if req is None or req["status"] != "expired":
                raise ApprovalError("only an expired request can be asked again")
            self._check_slot(float(slot))
            self.check_video_path(req["video_path"])
            video_sha = sha256_file(req["video_path"])
            return self._insert(c, key, req["video_path"], video_sha, req["caption"], sha256_text(req["caption"]), req["title"],
                                req["series"], req["duration_s"], float(slot))

    # -- what the publisher asks --------------------------------------------------------------------------------------
    def valid_approval(self, key, video_path, caption, video_sha=None):
        """The approval the publisher may use right now, or ApprovalError saying why not. Re-hashes the files on disk."""
        now = self.clock()
        with self._tx() as c:
            row = c.execute("select * from approvals where key = ? and status = 'approved' order by id desc limit 1", (key,)).fetchone()
        if row is None:
            raise ApprovalError("no approval for this key")
        row = dict(row)
        if not hmac.compare_digest(row["seal"], self._seal(row)):
            raise ApprovalError("the approval record is not authentic")
        if now >= row["expires_at"]:
            raise Lapsed("the approval expired")
        if now < row["slot"]:
            raise NotYet("the approved slot has not arrived")
        if now >= row["slot"] + self.grace:
            raise Lapsed("the approved slot passed without publishing")
        try:
            same_video = (video_sha if video_sha is not None else sha256_file(video_path)) == row["video_sha"]
        except OSError:
            same_video = False
        if not same_video:
            raise ContentChanged("the video is not the approved one")
        if sha256_text(caption) != row["caption_sha"]:
            raise ContentChanged("the caption is not the approved one")
        return row

    def due(self):
        """Approved reels whose slot has arrived and whose grace window is still open: what the publisher may act on."""
        now = self.clock()
        with self._tx() as c:
            rows = c.execute(
                "select r.*, a.id as approval_id from approvals a join requests r on r.id = a.request_id "
                "where a.status = 'approved' and a.slot <= ? and ? < a.slot + ? order by a.slot", (now, now, self.grace)).fetchall()
        return [dict(r) for r in rows]

    def notice(self, request_id, text):
        """A plain message for the owner (no buttons), delivered by the same outbox."""
        with self._tx() as c:
            c.execute("insert into outbox (request_id, kind, text, buttons, video_path, created_at) values (?,?,?,?,?,?)",
                      (request_id, "notice", text, "[]", None, self.clock()))

    def approval_status(self, approval_id):
        """(status, window_open): the approval's status and whether now is inside its expiry and slot window."""
        now = self.clock()
        with self._tx() as c:
            row = c.execute("select status, slot, expires_at from approvals where id = ?", (approval_id,)).fetchone()
        if row is None:
            return "missing", False
        return row["status"], now < row["expires_at"] and row["slot"] <= now < row["slot"] + self.grace

    def commit(self, approval_id):
        """The last gate before media_publish: true only while the approval is still claimed by this run (not superseded,
        renewed, retired or lapsed) and now is inside its expiry and slot window. Idempotent for a crash right after it."""
        now = self.clock()
        with self._tx() as c:
            row = c.execute("select status, slot, expires_at, request_id from approvals where id = ?", (approval_id,)).fetchone()
            if row is None or row["status"] not in ("consumed", "published"):
                return False
            if not (now < row["expires_at"] and row["slot"] <= now < row["slot"] + self.grace):
                return False
            c.execute("update approvals set status = 'published' where id = ?", (approval_id,))
            c.execute("update requests set status = 'published' where id = ?", (row["request_id"],))
            return True

    def consume(self, approval_id):
        """Compare and set: true for exactly one caller."""
        with self._tx() as c:
            cur = c.execute("update approvals set status = 'consumed', consumed_at = ? where id = ? and status = 'approved'",
                            (self.clock(), approval_id))
            if cur.rowcount != 1:
                return False
            c.execute("update requests set status = 'consumed' where id = (select request_id from approvals where id = ?)", (approval_id,))
            return True


def _slot(text):
    when = datetime.fromisoformat(text)
    if when.tzinfo is None:
        raise ApprovalError("the slot needs a time zone, for example 2026-12-28T16:00:00-03:00")
    return when.timestamp()


def _identity():
    """The shared Community Manager resolver (shift-community-manager.py, next to this script)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("shift_community_manager", Path(__file__).resolve().parent / "shift-community-manager.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _store_from(environ, clock):
    who = _identity().resolve(environ)
    if who.id is None:
        raise ApprovalError(who.problem)
    data = Path(environ.get("SHIFT_DATA_DIR", "/opt/data/instagram-publish"))
    days = int(environ.get("SHIFT_REEL_APPROVAL_DAYS", "7"))
    return Store(data / "approvals.db", data / "approval.key", approver_id=who.id, clock=clock, days=days,
                 allowed_dirs=allowed_dirs_from(environ))


def main(argv, environ=None, clock=time.time):
    """`request` asks the owner to approve a reel, `renew` asks again after expiry, `tick` expires and reminds, `list` is the
    operator view. Sending the message is the Telegram plugin's job; nothing here talks to Telegram or Meta."""
    import argparse
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(prog="shift-reel-approval.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    rq = sub.add_parser("request")
    rq.add_argument("--key", required=True)
    rq.add_argument("--video", required=True)
    rq.add_argument("--caption-file", required=True)
    rq.add_argument("--title", required=True)
    rq.add_argument("--series", required=True)
    rq.add_argument("--duration", type=float, required=True)
    rq.add_argument("--slot", required=True)
    rq.add_argument("--qc-ok", action="store_true", help="the reel passed the quality control")
    rn = sub.add_parser("renew")
    rn.add_argument("--key", required=True)
    rn.add_argument("--slot", required=True)
    sub.add_parser("tick")
    sub.add_parser("changes", help="requests whose owner asked for changes, with his text, as JSON for the agent to regenerate")
    sub.add_parser("list")
    try:
        args = ap.parse_args(argv)
    except SystemExit as e:
        return int(e.code or 2)
    try:
        if args.cmd == "list":
            db = environ.get("SHIFT_REEL_APPROVAL_DB", "/opt/data/instagram-publish/approvals.db")
            with sqlite3.connect(db) as c:
                for r in c.execute("select id, key, version, status, slot, expires_at from requests order by id"):
                    print(*r)
            return 0
        store = _store_from(environ, clock)
        if args.cmd == "tick":
            print(json.dumps({"changed": store.tick()}, default=str))
            return 0
        if args.cmd == "changes":
            print(json.dumps(store.changes(), ensure_ascii=False, default=str))
            return 0
        if args.cmd == "request":
            if not args.qc_ok:
                raise ApprovalError("the reel has not passed the quality control (pass --qc-ok only after it did)")
            caption = Path(args.caption_file).read_text(encoding="utf-8")
            rid = store.create_request(args.key, args.video, caption, args.title, args.series, args.duration, _slot(args.slot), True)
        else:
            rid = store.renew(args.key, _slot(args.slot))
        req = store.get(rid) if not isinstance(rid, dict) else rid
        req = dict(req)
        print(json.dumps({"id": req["id"], "key": req["key"], "version": req["version"], "status": req["status"],
                          "expires_at": req["expires_at"]}))
        return 0
    except (ApprovalError, OSError, ValueError) as e:
        print(f"refused: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

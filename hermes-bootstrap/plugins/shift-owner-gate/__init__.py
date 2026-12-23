"""shift-owner-gate (SHI-387): protected tool calls need one tap of the owner, for that exact call, once.

`pre_tool_call` returns at once, so a pending request never holds the conversation: the call is refused with instructions to go on
with other work, a card with two buttons goes to the owner, and the answer comes back to the session as a new message.

Requests and grants live only in the memory of the gateway. A restart forgets them, which fails closed: the agent asks again.
"""
from __future__ import annotations

import asyncio
import difflib
import hashlib
import json
import logging
import os
import re
import secrets as _random
import threading
import time
from dataclasses import dataclass

from . import rules

logger = logging.getLogger(__name__)

PENDING_SECONDS = 7200   # same as approvals.timeout on the server
GRANT_SECONDS = 1800
MAX_PENDING = 5          # open cards per chat
MAX_ACTION_CHARS = 3000  # the owner must see all of what is approved; a Telegram message holds 4096
SEND_SECONDS = 10        # below the 30 s Hermes gives a hook

GO_ON = ("Do not retry it, reword it or reach the same result another way. Continue with every task that does not depend on it, "
         "and say in your answer what is waiting.")


@dataclass
class Request:
    id: str
    session: str
    chat: str
    tool: str
    args: dict
    finding: rules.Finding
    created: float
    status: str = "pending"  # pending | approved | denied | used
    decided: float = 0.0
    cwd: str = ""
    thread: str = ""


def fingerprint(session, tool, args, cwd, files):
    """What an approval covers: the call, the folder it runs in and the content of every script it runs."""
    return hashlib.sha256(json.dumps([session, tool, args, cwd, [f[:2] for f in files]], sort_keys=True, default=str).encode()).hexdigest()


def action_text(req):
    key = {"terminal": "command", "execute_code": "code"}.get(req.tool)
    shown = str(req.args.get(key, "")) if key else json.dumps(req.args, ensure_ascii=False, indent=1, default=str)
    shown += f"\n\nCarpeta: {req.cwd or 'desconocida'}"
    for path, digest, text in req.finding.files:
        shown += f"\n\nContenido de {path}:\n{text}" if text is not None else f"\n\nArchivo {path} (sha256 {digest[:12]})"
    return shown


_MASKS = ((re.compile(r"(--(?:private-key|password|token|secret|mnemonic)[= ])\S+"), r"\1***"), (re.compile(r"\b(mysql\b[^\n;|&]*?\s-p)\S+"), r"\1***"),
          (re.compile(r"\b0x[0-9a-fA-F]{64}\b"), "0x***"))


def mask(text, redact):
    for pattern, shown in _MASKS:
        text = pattern.sub(shown, text)
    return redact(text)


def hides_code(before, after):
    """True if the redaction removed something that is more than a value, so the owner would not see all that runs."""
    a, b = (re.findall(r"\w+|\W", t) for t in (before, after))
    changes = difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
    return any(re.search(r"[\s;|&`()<>]", "".join(a[i1:i2])) for op, i1, i2, _, _ in changes if op != "equal")


def card(req, redact):
    names = {"destructive": "borra o reescribe datos", "secrets": "accede a secretos", "infrastructure": "cambia infraestructura o despliegues",
             "privileges": "cambia permisos o la configuración de Hermes"}
    return (f"🔐 Mycelia pide permiso: {names[req.finding.category]}\n\nMotivo: {redact(req.finding.reason)}\nHerramienta: {req.tool}\n\n"
            f"{mask(action_text(req), redact)}\n\nVale para esta acción exacta y una sola vez. Mientras tanto sigue con lo demás.")


def is_owner(user, allowed):
    return bool(user) and str(user) in {u.strip() for u in allowed.split(",") if u.strip() and u.strip() != "*"}


class Gate:
    def __init__(self, send, clock=time.time):
        self._send, self._clock, self._lock, self._requests = send, clock, threading.Lock(), {}

    def pending(self):
        with self._lock:
            return [r for r in self._requests.values() if r.status == "pending"]

    def _drop_old(self):
        now = self._clock()
        for key, r in list(self._requests.items()):
            limit = GRANT_SECONDS if r.status in ("approved", "used") else PENDING_SECONDS
            if now - (r.decided or r.created) > limit:
                del self._requests[key]

    def decide(self, tool, args, *, session="", chat="", platform="", cron=False, cwd=None, thread=""):
        """None to let the call run, or the text the agent reads instead of a result."""
        finding = rules.check(tool, args, cwd)
        if finding is None:
            return None
        why = f"BLOCKED by a fixed rule ({finding.category}): {finding.reason}."
        if cron:
            return f"{why} A scheduled job has nobody to ask. {GO_ON}"
        if platform != "telegram" or not chat or not session:
            return f"{why} Only the owner can allow it, from Telegram, and this session has no Telegram chat. {GO_ON}"
        cwd = rules.folder(args, cwd) or ""
        key = fingerprint(session, tool, args, cwd, finding.files)
        with self._lock:
            self._drop_old()
            old = self._requests.get(key)
            if old is not None:
                if old.status == "approved":
                    old.status = "used"
                    return None
                if old.status == "denied":
                    return f"{why} The owner denied this action. {GO_ON}"
                if old.status == "pending":
                    return f"{why} The owner was already asked and has not answered. {GO_ON}"
            req = Request(_random.token_hex(8), session, str(chat), tool, dict(args), finding, self._clock(), cwd=cwd, thread=thread)
            if len(action_text(req)) > MAX_ACTION_CHARS:
                return f"{why} It is too long for the owner to review: split it so the protected step is a short command. {GO_ON}"
            if sum(r.status == "pending" and r.chat == req.chat for r in self._requests.values()) >= MAX_PENDING:
                return f"{why} The owner already has {MAX_PENDING} requests to answer. {GO_ON}"
            self._requests[key] = req
        try:
            sent = self._send(req)
        except Exception as exc:
            logger.warning("owner gate: card not sent: %s", type(exc).__name__)
            sent = False
        if not sent:
            with self._lock:
                if self._requests.get(key) is req and req.status == "pending":
                    del self._requests[key]
            return f"{why} The request could not be shown whole to the owner, so it was not sent; do not put secret values in the command. {GO_ON}"
        return (f"{why} The owner was asked on Telegram (request {req.id}). {GO_ON} "
                "A message will tell you the answer; if it is yes, repeat exactly the same call once.")

    def resolve(self, request_id, approve, chat):
        """(accepted, request or None). Only a pending request of that chat can be answered, once."""
        with self._lock:
            self._drop_old()
            req = next((r for r in self._requests.values() if r.id == request_id), None)
            if req is None or req.status != "pending" or req.chat != str(chat):
                return False, req
            req.status, req.decided = ("approved" if approve else "denied"), self._clock()
            return True, req


class Telegram:
    """The live bot, known once the gateway connects. Without it nothing can be asked, so nothing protected runs."""

    def __init__(self):
        self.app = self.loop = self.gate = self.inject = None

    def redact(self, text):
        from agent.redact import redact_sensitive_text
        return redact_sensitive_text(text, force=True)

    def send(self, req):
        if self.app is None or self.loop is None or self.loop.is_closed():
            return False
        from telegram import InlineKeyboardButton, InlineKeyboardMarkup
        text, action = card(req, self.redact), action_text(req)
        if len(text) > 4096 or hides_code(action, mask(action, self.redact)):
            return False
        keys = InlineKeyboardMarkup([[InlineKeyboardButton("✅ Permitir una vez", callback_data=f"og:y:{req.id}"),
                                      InlineKeyboardButton("❌ Rechazar", callback_data=f"og:n:{req.id}")]])
        thread = {"message_thread_id": int(req.thread)} if req.thread.isdigit() else {}
        future = asyncio.run_coroutine_threadsafe(
            self.app.bot.send_message(chat_id=int(req.chat), text=text, reply_markup=keys, disable_notification=False, **thread), self.loop)
        try:
            future.result(SEND_SECONDS)
        except BaseException:
            future.cancel()
            raise
        return True

    def connect(self, app, adapter):
        from telegram.ext import CallbackQueryHandler
        self.app, self.loop = app, asyncio.get_running_loop()
        app.add_handler(CallbackQueryHandler(self.tap, pattern=r"^og:[yn]:[0-9a-f]{16}$"))

    async def tap(self, update, context):
        query = update.callback_query
        if not is_owner(getattr(query.from_user, "id", ""), os.environ.get("TELEGRAM_ALLOWED_USERS", "")):
            await query.answer(text="No autorizado")
            return
        _, answer, request_id = query.data.split(":")
        ok, req = self.gate.resolve(request_id, answer == "y", getattr(query.message, "chat_id", ""))
        result = ("✅ Permitido una vez" if answer == "y" else "❌ Rechazado") if ok else "⌛ Este pedido ya no está vigente"
        await query.answer(text=result)
        try:
            await query.edit_message_text(text=f"{result}\n\n{getattr(query.message, 'text', '') or ''}"[:4096])
        except Exception as exc:
            logger.debug("owner gate: card not edited: %s", type(exc).__name__)
        if ok:
            logger.info("owner gate: request %s %s", req.id, req.status)
            told = ("The owner allowed request {0}. Repeat exactly the same call once, within 30 minutes." if answer == "y"
                    else "The owner denied request {0}. Do not try it again; go on without it.").format(req.id)
            if not self.inject(told, session_key=req.session):
                logger.warning("owner gate: the session was not told about request %s", req.id)


def session_folder(session, task_id):
    """The folder the next command runs in: Hermes keeps the last `cd` of each session."""
    from tools.terminal_tool import _get_env_config, get_session_cwd
    return get_session_cwd(session or task_id) or _get_env_config().get("cwd") or None


def register(ctx):
    link = Telegram()
    gate = Gate(send=link.send)
    link.gate, link.inject = gate, ctx.inject_message

    def pre_tool_call(tool_name="", args=None, task_id="", **_):
        from gateway.session_context import get_session_env
        from tools.approval_context import _is_cron_approval_context, get_current_session_key
        session = get_current_session_key(default="") or ""
        message = gate.decide(
            tool_name, args or {}, session=session, cwd=session_folder(session, task_id), chat=get_session_env("HERMES_SESSION_CHAT_ID", "") or "",
            platform=(get_session_env("HERMES_SESSION_PLATFORM", "") or "").lower(), cron=_is_cron_approval_context(),
            thread=str(get_session_env("HERMES_SESSION_THREAD_ID", "") or ""))
        return {"action": "block", "message": message} if message else None

    ctx.register_hook("pre_tool_call", pre_tool_call)
    ctx.register_telegram_handler(link.connect)

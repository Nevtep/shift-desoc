"""Telegram side of the reel approval (SHI-373). The decisions live in shift-reel-approval.py; this plugin only moves messages.

* Delivery: every minute it asks the store for what must be sent (a request with the video and the three buttons, the one
  reminder, expiry notices, publication confirmations), sends it to the approver and marks it sent only after Telegram accepted it.
* Decisions: a tap on a button whose data starts with `rv:` goes to the store with the id of the user and of the chat that
  Telegram reports. The store, not this plugin, decides whether it counts.
* Waiting is a row in a database and a one-minute timer. No LLM runs while a request waits, and a restart loses nothing.

It does not import the publisher and holds no Meta credential.
"""
from __future__ import annotations

import asyncio
import importlib.util
import logging
import os
import time
from pathlib import Path

logger = logging.getLogger(__name__)

CALLBACK_PATTERN = r"^rv:"
TICK_SECONDS = 60
DEFAULT_DIR = "/opt/data/instagram-publish"
TELEGRAM_VIDEO_LIMIT = 50 * 1024 * 1024


def _script_path(name="shift-reel-approval.py"):
    """Repo layout (tests) has the script two levels up; the installed copy lives under HERMES_HOME/plugins, so the
    bootstrap directory comes from SHIFT_BOOTSTRAP_DIR (default /opt/shift-hermes/bootstrap)."""
    near = Path(__file__).resolve().parents[2] / "scripts" / name
    if near.exists():
        return near
    return Path(os.environ.get("SHIFT_BOOTSTRAP_DIR", "/opt/shift-hermes/bootstrap")) / "scripts" / name


def _load(module, name):
    spec = importlib.util.spec_from_file_location(module, _script_path(name))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _approval_module():
    return _load("shift_reel_approval", "shift-reel-approval.py")


def _review_module():
    return _load("shift_reel_review_copy", "shift-reel-review-copy.py")


def Keyboard(rows):
    """InlineKeyboardMarkup built lazily so importing this file needs no Telegram library (tests replace it)."""
    from telegram import InlineKeyboardButton, InlineKeyboardMarkup
    return InlineKeyboardMarkup([[InlineKeyboardButton(b["text"], callback_data=b["callback_data"]) for b in row] for row in rows])


def _identity():
    """The shared Community Manager resolver. Repo layout (tests) has it two levels up; the installed copy lives under HERMES_HOME/plugins,
    so the bootstrap directory comes from SHIFT_BOOTSTRAP_DIR (default /opt/shift-hermes/bootstrap)."""
    near = Path(__file__).resolve().parents[2] / "scripts" / "shift-community-manager.py"
    path = near if near.exists() else Path(os.environ.get("SHIFT_BOOTSTRAP_DIR", "/opt/shift-hermes/bootstrap")) / "scripts" / "shift-community-manager.py"
    spec = importlib.util.spec_from_file_location("shift_community_manager", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def build_store(environ=None, clock=time.time):
    """The store for the Community Manager, or None. With no valid, non-conflicting id every decision is refused."""
    environ = os.environ if environ is None else environ
    try:
        who = _identity().resolve(environ)
    except (OSError, ImportError, AttributeError) as e:      # the resolver file is missing or broken: fail closed, never stop the boot
        logger.warning("%s: the Community Manager resolver could not be loaded (%s); the plugin is inactive", "reel-approval", type(e).__name__)
        return None
    if who.id is None:
        logger.warning("reel-approval: %s; the plugin is inactive", who.problem)
        return None
    data = Path(environ.get("SHIFT_DATA_DIR", DEFAULT_DIR))
    days = int(environ.get("SHIFT_REEL_APPROVAL_DAYS", "7"))
    mod = _approval_module()
    return mod.Store(data / "approvals.db", data / "approval.key", approver_id=who.id, clock=clock, days=days,
                     allowed_dirs=mod.allowed_dirs_from(environ))


async def on_callback(update, context, store):
    query = update.callback_query
    if query is None or not (query.data or "").startswith("rv:"):
        return
    if store is None:
        await query.answer(text="La aprobación de reels no está configurada.")
        return
    chat = query.message.chat_id if query.message is not None else 0
    # Approving hashes the whole video: off the event loop so the bot keeps answering while it reads.
    result = await asyncio.to_thread(store.handle_callback, query.data, user_id=query.from_user.id, chat_id=chat,
                                     update_id=update.update_id)
    await query.answer(text=result.get("answer"))
    # Any answer about a real request (decided, already used, stale) retires its keyboard; an unauthorised tap has no request.
    if result.get("request_id") is not None:
        try:
            await query.edit_message_reply_markup(reply_markup=None)
        except Exception:   # the message may be gone or already edited; the store already refuses the stale button
            logger.debug("could not remove the keyboard", exc_info=True)
    if result.get("ask"):
        store.notice(result["request_id"], result["ask"])   # through the outbox, so a Telegram failure does not lose it


async def on_text(update, context, store):
    """The owner's next message after Solicitar cambios. It is recorded and the message still reaches the agent."""
    if store is None or update.message is None or update.effective_user is None:
        return
    replied = getattr(getattr(update.message, "reply_to_message", None), "message_id", None)
    got = store.handle_text(update.effective_user.id, update.message.chat_id, update.message.text or "", reply_to=replied)
    if got:    # only a text that was captured for a waiting request is confirmed; the rest is a normal message for the agent
        store.notice(got["request_id"], "Anotado, preparo una nueva versión.")


async def _review_copy(item):
    """(copy, None) or (None, why not). Encoding takes a minute or more: off the event loop, so the bot keeps answering."""
    try:
        copies = _review_module()
    except Exception as e:      # a missing or broken module must not stop the request: it goes as text
        logger.warning("the review copy module could not be loaded (%s)", type(e).__name__)
        return None, "falta el módulo de copias"
    try:
        return await asyncio.to_thread(copies.ensure, item["video_path"], item["request_video_sha"]), None
    except copies.ReviewError as e:
        logger.warning("no review copy for reel approval message %s: %s", item["id"], e)
        return None, str(e)


def _mb(size):
    return f"{size / 1_000_000:.1f} MB"


async def deliver(bot, store):
    """Each outbox item is tried with backoff (the store keeps the counter); the video and the message are marked sent
    separately so a failed message never uploads the video again; an item whose video cannot go degrades to text."""
    chat = store.approver_id
    for item in store.pending_outbox():
        if item["kind"] in ("superseded", "expired") and item.get("request_message_id") and not item.get("edit_done"):
            try:
                await bot.edit_message_reply_markup(chat_id=chat, message_id=item["request_message_id"], reply_markup=None)
            except Exception:   # the message may be gone or already edited; the store refuses the stale button anyway
                logger.debug("could not remove the keyboard of a retired request", exc_info=True)
            store.mark_edit_done(item["id"])
        try:
            if item["video_path"] and not item["video_sent"]:
                try:
                    size = os.path.getsize(item["video_path"])
                except OSError:
                    size = None
                if size is None:
                    item = dict(item, text=item["text"] + "\n\n⚠️ no pude adjuntar el video; está guardado en el servidor.", buttons=[])
                elif size > TELEGRAM_VIDEO_LIMIT:
                    copy, problem = await _review_copy(item)
                    if copy is None:
                        text = store.degrade(item["id"], "pesa más que el límite de 50 MB de Telegram y no se pudo preparar la copia de "
                                                         f"revisión: {problem}")
                        item = dict(item, text=text)
                    else:
                        item = dict(item, text=store.annotate(item["id"], f"🎞️ El video adjunto es una copia de revisión comprimida "
                                    f"({_mb(copy['bytes'])}). Lo que aprobás y se publica es el original ({_mb(copy['source_bytes'])})."))
                        await _send_video(bot, store, chat, item, copy["path"])
                else:
                    await _send_video(bot, store, chat, item, item["video_path"])
            markup = Keyboard([item["buttons"]]) if item["buttons"] else None
            sent = await bot.send_message(chat, item["text"], reply_markup=markup)
            message_id = getattr(sent, "message_id", None)
        except Exception as exc:
            logger.warning("reel approval message %s not delivered: %s", item["id"], type(exc).__name__)
            store.delivery_failed(item["id"])
            continue
        store.mark_sent(item["id"], message_id)


async def _send_video(bot, store, chat, item, path):
    with open(path, "rb") as video:
        await bot.send_video(chat, video=video, caption=_short(item["text"]), supports_streaming=True)
    store.mark_video_sent(item["id"])


def _short(text):
    first = text.splitlines()[0] if text else ""
    return first[:1000]


async def tick_once(bot, store):
    store.tick()
    await deliver(bot, store)


async def run_loop(bot, store):
    while True:
        try:
            await tick_once(bot, store)
        except Exception:
            logger.exception("reel approval tick failed")
        await asyncio.sleep(TICK_SECONDS)


def _factory(native, adapter):
    """Called by the Telegram adapter when it connects. Handlers are scoped by pattern so core buttons keep working."""
    from telegram.ext import CallbackQueryHandler, MessageHandler, filters
    store = build_store()
    if store is None:      # build_store already logged why
        return

    async def callback(update, context):
        await on_callback(update, context, store)

    async def text(update, context):
        await on_text(update, context, store)

    native.add_handler(CallbackQueryHandler(callback, pattern=CALLBACK_PATTERN), group=-1)
    # Observes only (group -1 never stops the update): the agent still receives the message.
    native.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, text), group=-1)
    adapter._reel_approval_task = asyncio.get_running_loop().create_task(run_loop(native.bot, store))


def register(ctx):
    ctx.register_telegram_handler(_factory)

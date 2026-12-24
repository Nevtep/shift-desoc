"""Telegram side of Community Discovery (SHI-379). The decisions live in shift-community-discovery.py; this plugin only moves messages.

* Delivery: every minute it asks the registry for the recommendations and notices that are queued and sends them to the owner,
  marking each one sent only after Telegram accepted it.
* Decisions: a tap on a button whose data starts with `cd:` goes to the registry with the user and chat ids Telegram reports.
  The registry, not this plugin, decides whether it counts. Guardar and Descartar change the registry and nothing else.
* Reasons: the owner's reply to a confirmation is recorded as the optional reason of that decision.

It holds no Meta credential, follows nobody, writes nowhere outside registry.json and never touches `reel-approval`.
"""
from __future__ import annotations

import asyncio
import importlib.util
import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

CALLBACK_PATTERN = r"^cd:"
TICK_SECONDS = 60
DEFAULT_STATE_DIR = "/opt/data/social-state"


def _script_path():
    """Repo layout (tests) has the script two levels up; the installed copy lives under HERMES_HOME/plugins, so the bootstrap
    directory comes from SHIFT_BOOTSTRAP_DIR (default /opt/shift-hermes/bootstrap)."""
    near = Path(__file__).resolve().parents[2] / "scripts" / "shift-community-discovery.py"
    if near.exists():
        return near
    return Path(os.environ.get("SHIFT_BOOTSTRAP_DIR", "/opt/shift-hermes/bootstrap")) / "scripts" / "shift-community-discovery.py"


def _module():
    spec = importlib.util.spec_from_file_location("shift_community_discovery", _script_path())
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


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


def build_store(environ=None):
    """The registry for the Community Manager, or None. With no valid, non-conflicting id every decision is refused."""
    environ = os.environ if environ is None else environ
    try:
        who = _identity().resolve(environ)
    except (OSError, ImportError, AttributeError) as e:      # the resolver file is missing or broken: fail closed, never stop the boot
        logger.warning("%s: the Community Manager resolver could not be loaded (%s); the plugin is inactive", "community-discovery", type(e).__name__)
        return None
    if who.id is None:
        logger.warning("community-discovery: %s; the plugin is inactive", who.problem)
        return None
    base = Path(environ.get("SHIFT_SOCIAL_STATE_DIR", DEFAULT_STATE_DIR))
    return _module().Registry(base / "growth" / "registry.json", approver_id=who.id)


async def on_callback(update, context, store):
    query = update.callback_query
    if query is None or not (query.data or "").startswith("cd:"):
        return
    if store is None:
        await query.answer(text="Community Discovery no está configurado.")
        return
    chat = query.message.chat_id if query.message is not None else 0
    result = await asyncio.to_thread(store.handle_callback, query.data, user_id=query.from_user.id, chat_id=chat, update_id=update.update_id)
    await query.answer(text=result.get("answer"))
    # Any answer about a real recommendation (decided now or before) retires its keyboard; an unauthorised tap has none.
    if result.get("account_id") is not None:
        try:
            await query.edit_message_reply_markup(reply_markup=None)
        except Exception:   # the message may be gone or already edited; the registry already refuses a second decision
            logger.debug("could not remove the keyboard", exc_info=True)


async def on_text(update, context, store):
    """The owner's reply to a confirmation. It is recorded as the reason and the message still reaches the agent."""
    if store is None or update.message is None or update.effective_user is None:
        return
    replied = getattr(getattr(update.message, "reply_to_message", None), "message_id", None)
    got = await asyncio.to_thread(store.handle_text, update.effective_user.id, update.message.chat_id, update.message.text or "", reply_to=replied)
    if got:
        await asyncio.to_thread(store.notice, "Anotado el motivo. Lo uso para afinar las próximas recomendaciones.")


async def deliver(bot, store):
    """Each queued item is tried until Telegram accepts it; the registry keeps the attempt counter."""
    for item in store.pending_outbox():
        try:
            markup = Keyboard([item["buttons"]]) if item["buttons"] else None
            sent = await bot.send_message(store.approver_id, item["text"], reply_markup=markup)
            message_id = getattr(sent, "message_id", None)
        except Exception as exc:
            logger.warning("community discovery message %s not delivered: %s", item["id"], type(exc).__name__)
            store.delivery_failed(item["id"])
            continue
        store.mark_sent(item["id"], message_id)


async def run_loop(bot, store):
    while True:
        try:
            await deliver(bot, store)
        except Exception:
            logger.exception("community discovery tick failed")
        await asyncio.sleep(TICK_SECONDS)


def _factory(native, adapter):
    """Called by the Telegram adapter when it connects. Handlers are scoped by pattern so other buttons keep working."""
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
    adapter._community_discovery_task = asyncio.get_running_loop().create_task(run_loop(native.bot, store))


def register(ctx):
    ctx.register_telegram_handler(_factory)

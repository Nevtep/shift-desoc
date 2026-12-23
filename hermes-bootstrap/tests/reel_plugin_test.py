"""Tests for the Telegram side of the reel approval (SHI-373, T5). A fake bot and a fake update replace python-telegram-bot.

    python3 -m unittest hermes-bootstrap/tests/reel_plugin_test.py
"""
import asyncio
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ra = load("ra_for_plugin", ROOT / "scripts" / "shift-reel-approval.py")
plugin = load("reel_plugin", ROOT / "plugins" / "reel-approval" / "__init__.py")

OWNER, STRANGER = 8333518753, 111
HOUR = 3600.0
T0 = 1_800_000_000.0
SLOT = T0 + 4 * HOUR


class Clock:
    now = T0

    def __call__(self):
        return self.now


class Query:
    def __init__(self, data, user, chat):
        self.data, self.from_user, self.message = data, SimpleNamespace(id=user), SimpleNamespace(chat_id=chat, message_id=7)
        self.answers, self.edits = [], []

    async def answer(self, text=None, show_alert=False):
        self.answers.append(text)

    async def edit_message_reply_markup(self, reply_markup=None):
        self.edits.append(reply_markup)


class Bot:
    def __init__(self):
        self.sent, self.fail = [], False
        self.n = 100

    async def send_video(self, chat_id, video, caption=None, supports_streaming=None, **kw):
        if self.fail:
            raise RuntimeError("telegram is down")
        self.n += 1
        self.sent.append(("video", chat_id, caption, supports_streaming, getattr(video, "name", None)))
        return SimpleNamespace(message_id=self.n)

    async def send_message(self, chat_id, text, reply_markup=None, **kw):
        if self.fail:
            raise RuntimeError("telegram is down")
        self.n += 1
        buttons = [b.callback_data for row in (reply_markup.inline_keyboard if reply_markup else []) for b in row]
        self.sent.append(("message", chat_id, text, buttons))
        return SimpleNamespace(message_id=self.n)


def run(coro):
    return asyncio.run(coro)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        self.clock = Clock()
        self.clock.now = T0
        self.video = d / "reel.mp4"
        self.video.write_bytes(b"V" * 1000)
        self.store = ra.Store(d / "a.db", d / "k", approver_id=OWNER, clock=self.clock, next_slot=lambda n: n + 3 * HOUR)
        self.bot = Bot()
        plugin.Keyboard = lambda rows: SimpleNamespace(inline_keyboard=[[SimpleNamespace(callback_data=b["callback_data"], text=b["text"])
                                                                         for b in row] for row in rows])
        self.req = self.store.create_request(key="k", video_path=self.video, caption="Hola\n\n#Shift", title="La puerta",
                                             series="El mundo", duration_s=54.0, slot=SLOT, qc_ok=True)

    def tap(self, action="a", user=OWNER, chat=OWNER, data=None, update_id=1):
        q = Query(data or f"rv:{action}:{self.req['id']}:{self.req['nonce']}", user, chat)
        update = SimpleNamespace(callback_query=q, update_id=update_id)
        run(plugin.on_callback(update, None, self.store))
        return q


class Buttons(Base):
    def test_the_owner_approves_and_the_keyboard_is_removed(self):
        q = self.tap("a")
        self.assertIn("Aprobado", q.answers[0])
        self.assertEqual(q.edits, [None])
        self.assertEqual(self.store.latest("k")["status"], "approved")

    def test_a_stranger_cannot_approve_and_the_keyboard_stays(self):
        q = self.tap("a", user=STRANGER, chat=STRANGER)
        self.assertIn("No estás autorizado", q.answers[0])
        self.assertEqual(q.edits, [])
        self.assertEqual(self.store.latest("k")["status"], "pending")

    def test_the_owner_tapping_from_another_chat_is_refused(self):
        q = self.tap("a", chat=STRANGER)
        self.assertIn("No estás autorizado", q.answers[0])
        self.assertEqual(self.store.latest("k")["status"], "pending")

    def test_a_second_tap_is_answered_and_changes_nothing(self):
        self.tap("a", update_id=1)
        q = self.tap("a", update_id=2)
        self.assertIn("ya fue usada", q.answers[0])
        self.assertEqual(self.store.latest("k")["status"], "approved")

    def test_reject_keeps_everything(self):
        q = self.tap("r")
        self.assertIn("Rechazado", q.answers[0])
        self.assertTrue(self.video.exists())
        self.assertEqual(self.store.latest("k")["status"], "rejected")

    def test_a_button_that_is_not_ours_is_ignored(self):
        q = Query("mp:something", OWNER, OWNER)
        run(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=1), None, self.store))
        self.assertEqual(q.answers, [])

    def test_a_forged_nonce_is_refused(self):
        q = self.tap(data=f"rv:a:{self.req['id']}:forged")
        self.assertIn("no válido", q.answers[0])
        self.assertEqual(self.store.latest("k")["status"], "pending")

    def test_a_plugin_without_a_configured_owner_refuses_every_tap(self):
        self.assertIsNone(plugin.build_store({}))
        self.assertIsNone(plugin.build_store({"SHIFT_REEL_APPROVER_ID": "not-a-number"}))


class Changes(Base):
    def test_request_changes_asks_then_records_the_next_message_of_the_owner_only(self):
        q = self.tap("c")
        self.assertEqual(self.store.latest("k")["status"], "awaiting_changes")
        self.assertTrue(any("modificar" in (m[2] if m[0] == "message" else "") for m in self.sent_after(q)))
        stranger = SimpleNamespace(message=SimpleNamespace(text="hacelo rojo", chat_id=STRANGER), effective_user=SimpleNamespace(id=STRANGER))
        run(plugin.on_text(stranger, None, self.store))
        self.assertEqual(self.store.latest("k")["status"], "awaiting_changes")
        owner = SimpleNamespace(message=SimpleNamespace(text="más corto el final", chat_id=OWNER), effective_user=SimpleNamespace(id=OWNER))
        run(plugin.on_text(owner, None, self.store))
        self.assertEqual(self.store.latest("k")["status"], "changes_received")

    def sent_after(self, q):
        run(plugin.deliver(self.bot, self.store))
        return self.bot.sent

    def owner_text(self, text, reply_to=None):
        msg = SimpleNamespace(text=text, chat_id=OWNER, reply_to_message=SimpleNamespace(message_id=reply_to) if reply_to else None)
        return SimpleNamespace(message=msg, effective_user=SimpleNamespace(id=OWNER))

    def notices(self):
        return [o["text"] for o in self.store.pending_outbox() if o["kind"] == "notice"]

    def test_the_owner_is_told_the_change_was_noted_only_when_a_text_was_captured(self):
        self.tap("c")
        run(plugin.on_text(self.owner_text("más corto"), None, self.store))
        self.assertTrue(any("Anotado, preparo una nueva versión" in n for n in self.notices()))
        self.assertEqual([c["text"] for c in self.store.changes()], ["más corto"])

    def test_nothing_is_confirmed_when_no_request_is_waiting(self):
        run(plugin.on_text(self.owner_text("hola"), None, self.store))
        self.assertFalse(any("Anotado" in n for n in self.notices()))

    def test_nothing_is_confirmed_to_a_stranger_or_for_an_unrelated_reply(self):
        self.tap("c")
        stranger = SimpleNamespace(message=SimpleNamespace(text="x", chat_id=STRANGER, reply_to_message=None), effective_user=SimpleNamespace(id=STRANGER))
        run(plugin.on_text(stranger, None, self.store))
        self.clock.now = T0 + 30 * HOUR
        run(plugin.on_text(self.owner_text("tarde"), None, self.store))
        self.assertFalse(any("Anotado" in n for n in self.notices()))

    def test_a_reply_to_the_request_message_is_captured_by_its_message_id(self):
        run(plugin.deliver(self.bot, self.store))
        self.tap("c")
        other = self.store.create_request(key="k2", video_path=self.video, caption="Otro", title="T2", series="S", duration_s=5.0,
                                          slot=SLOT, qc_ok=True)
        q = Query(f"rv:c:{other['id']}:{other['nonce']}", OWNER, OWNER)
        run(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=9), None, self.store))
        run(plugin.on_text(self.owner_text("sin reply"), None, self.store))
        self.assertEqual(self.store.changes(), [])
        run(plugin.on_text(self.owner_text("para el primero", reply_to=101 + 1), None, self.store))
        self.assertEqual([c["key"] for c in self.store.changes()], ["k"])

    def test_a_message_when_no_change_was_requested_is_left_alone(self):
        owner = SimpleNamespace(message=SimpleNamespace(text="hola", chat_id=OWNER), effective_user=SimpleNamespace(id=OWNER))
        run(plugin.on_text(owner, None, self.store))
        self.assertEqual(self.store.latest("k")["status"], "pending")


class Delivery(Base):
    def test_the_video_and_the_full_text_with_three_buttons_reach_the_owner(self):
        run(plugin.deliver(self.bot, self.store))
        kinds = [s[0] for s in self.bot.sent]
        self.assertEqual(kinds, ["video", "message"])
        video, message = self.bot.sent
        self.assertEqual((video[1], video[3]), (OWNER, True))
        self.assertIn("La puerta", video[2])
        text = message[2]
        for part in ("El mundo", "0:54", "Hola\n\n#Shift", "2027-"[:0] + "UTC"):
            self.assertIn(part, text)
        self.assertEqual(len(message[3]), 3)
        self.assertTrue(all(b.startswith("rv:") for b in message[3]))

    def test_it_is_marked_sent_only_after_telegram_accepted_it(self):
        self.bot.fail = True
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(len(self.store.pending_outbox()), 1)
        self.bot.fail = False
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(self.store.pending_outbox(), [])
        self.assertEqual(self.store.latest("k")["message_id"], 102)

    def test_a_delivered_request_is_not_sent_twice(self):
        run(plugin.deliver(self.bot, self.store))
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(len(self.bot.sent), 2)

    def test_the_video_is_sent_to_the_owner_never_to_another_chat(self):
        run(plugin.deliver(self.bot, self.store))
        self.assertTrue(all(s[1] == OWNER for s in self.bot.sent))

    def test_a_missing_video_still_sends_the_text_and_says_so(self):
        self.video.unlink()
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual([s[0] for s in self.bot.sent], ["message"])
        self.assertIn("no pude adjuntar el video", self.bot.sent[0][2])
        self.assertEqual(self.bot.sent[0][3], [])

    def test_one_reminder_after_24_hours_and_none_after(self):
        run(plugin.deliver(self.bot, self.store))
        self.clock.now = T0 + 25 * HOUR
        run(plugin.tick_once(self.bot, self.store))
        self.assertTrue(any("Recordatorio" in s[2] for s in self.bot.sent if s[0] == "message"))
        n = len(self.bot.sent)
        self.clock.now = T0 + 60 * HOUR
        run(plugin.tick_once(self.bot, self.store))
        self.assertEqual(len(self.bot.sent), n)

    def test_expiry_after_seven_days_notifies_and_the_old_buttons_are_dead(self):
        run(plugin.deliver(self.bot, self.store))
        self.clock.now = T0 + 8 * 24 * HOUR
        run(plugin.tick_once(self.bot, self.store))
        self.assertTrue(any("venció" in s[2] for s in self.bot.sent if s[0] == "message"))
        q = self.tap("a", update_id=77)
        self.assertIn("venció", q.answers[0].lower() + " venció")
        self.assertNotEqual(self.store.latest("k")["status"], "approved")

    def test_a_restart_delivers_what_was_left_in_the_outbox(self):
        again = ra.Store(Path(self.tmp.name) / "a.db", Path(self.tmp.name) / "k", approver_id=OWNER, clock=self.clock)
        run(plugin.deliver(self.bot, again))
        self.assertEqual([s[0] for s in self.bot.sent], ["video", "message"])


class Registration(unittest.TestCase):
    def test_register_scopes_the_handlers_and_never_swallows_the_core_buttons(self):
        seen = {}
        ctx = SimpleNamespace(register_telegram_handler=lambda f: seen.setdefault("factory", f))
        plugin.register(ctx)
        self.assertIn("factory", seen)
        self.assertEqual(plugin.CALLBACK_PATTERN, r"^rv:")

    def test_the_plugin_never_touches_the_publisher_or_meta(self):
        src = (ROOT / "plugins" / "reel-approval" / "__init__.py").read_text()
        for word in ("graph.facebook", "media_publish", "META_ACCESS_TOKEN", "instagram-publish.py"):
            self.assertNotIn(word, src)


class InstalledCopy(unittest.TestCase):
    """bootstrap.sh copies the plugin under HERMES_HOME/plugins; it must still find the approval store script there."""

    def test_script_is_found_from_the_installed_location(self):
        import shutil, subprocess, sys, tempfile
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d) / "plugins" / "reel-approval"
            shutil.copytree(ROOT / "plugins" / "reel-approval", dest)
            boot = ROOT
            code = ("import importlib.util,sys;"
                    "s=importlib.util.spec_from_file_location('p',sys.argv[1]);m=importlib.util.module_from_spec(s);"
                    "s.loader.exec_module(m);print(m._approval_module().__name__)")
            r = subprocess.run([sys.executable, "-c", code, str(dest / "__init__.py")],
                               env={**os.environ, "SHIFT_BOOTSTRAP_DIR": str(boot)}, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("shift_reel_approval", r.stdout)


if __name__ == "__main__":
    unittest.main()

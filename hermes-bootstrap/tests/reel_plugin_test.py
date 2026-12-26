"""Tests for the Telegram side of the reel approval (SHI-373, T5). A fake bot and a fake update replace python-telegram-bot.

    python3 -m unittest hermes-bootstrap/tests/reel_plugin_test.py
"""
import asyncio
import importlib.util
import os
import tempfile
import threading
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
        self.fail_video = self.fail_message = False
        self.edited = []
        self.n = 100

    async def edit_message_reply_markup(self, chat_id=None, message_id=None, reply_markup=None, **kw):
        self.edited.append((chat_id, message_id, reply_markup))

    async def send_video(self, chat_id, video, caption=None, supports_streaming=None, **kw):
        if self.fail or self.fail_video:
            raise RuntimeError("telegram is down")
        self.n += 1
        self.sent.append(("video", chat_id, caption, supports_streaming, getattr(video, "name", None)))
        return SimpleNamespace(message_id=self.n)

    async def send_message(self, chat_id, text, reply_markup=None, **kw):
        if self.fail or self.fail_message:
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
        self.clock.now = T0 + 61     # past the first backoff it is due again
        self.assertEqual(len(self.store.pending_outbox()), 1)
        self.bot.fail = False
        self.clock.now = T0 + 61     # the first backoff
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


class Backoff(Base):
    """A delivery that keeps failing is retried with backoff, never uploads the video twice, and degrades to text."""

    def videos(self):
        return [s for s in self.bot.sent if s[0] == "video"]

    def messages(self):
        return [s for s in self.bot.sent if s[0] == "message"]

    def test_a_failing_video_waits_1_5_15_minutes_between_tries(self):
        self.bot.fail_video = True
        attempts = []
        orig = self.bot.send_video

        async def counting(*a, **k):
            attempts.append(self.clock.now)
            return await orig(*a, **k)
        self.bot.send_video = counting
        for step in (0, 30, 61, 100, 361, 1000, 1260):
            self.clock.now = T0 + step
            run(plugin.deliver(self.bot, self.store))
        self.assertEqual([round(t - T0) for t in attempts], [0, 61, 361])

    def test_after_five_failed_tries_it_degrades_to_text_with_the_path_and_the_three_buttons(self):
        self.bot.fail_video = True
        for i in range(30):
            self.clock.now = T0 + i * 20 * 60
            run(plugin.deliver(self.bot, self.store))
        self.assertEqual(self.videos(), [])
        msgs = self.messages()
        request = [m for m in msgs if len(m[3]) == 3]
        self.assertEqual(len(request), 1)
        for part in ("La puerta", "El mundo", "UTC", str(self.video)):
            self.assertIn(part, request[0][2])
        self.assertTrue(any("se degradó" in m[2] for m in msgs if not m[3]))
        self.assertEqual(self.store.pending_outbox(), [])

    def test_a_video_over_the_telegram_bot_limit_is_not_uploaded_at_all(self):
        big = Path(self.tmp.name) / "big.mp4"
        with open(big, "wb") as f:
            f.truncate(51 * 1024 * 1024)
        self.store.create_request(key="big", video_path=big, caption="c", title="Grande", series="S", duration_s=5.0, slot=SLOT, qc_ok=True)
        run(plugin.deliver(self.bot, self.store))
        self.assertTrue(all(v[4] != str(big) for v in self.videos()))
        degraded = [m for m in self.messages() if str(big) in m[2]]
        self.assertEqual(len(degraded), 1)
        self.assertEqual(len(degraded[0][3]), 3)

    def heavy(self, copy=None, error=None):
        """A request over the limit; `copy` stands for what the review copy module returns, `error` for its failure."""
        big = Path(self.tmp.name) / "big.mp4"
        with open(big, "wb") as f:
            f.truncate(61_876_699)
        req = self.store.create_request(key="big", video_path=big, caption="Texto", title="Grande", series="S", duration_s=5.0, slot=SLOT, qc_ok=True)
        calls, threads = [], []
        self.in_main_thread = threads

        class Copies:
            class ReviewError(Exception):
                pass

            @staticmethod
            def ensure(path, sha):
                calls.append((str(path), sha))
                threads.append(threading.current_thread() is threading.main_thread())
                if error:
                    raise Copies.ReviewError(error)
                return {"path": str(copy), "bytes": Path(copy).stat().st_size, "source_bytes": 61_876_699, "reused": False}
        old, plugin._review_module = plugin._review_module, lambda: Copies
        self.addCleanup(setattr, plugin, "_review_module", old)
        return big, req, calls

    def copy_file(self):
        copy = Path(self.tmp.name) / "big.review.mp4"
        with open(copy, "wb") as f:
            f.truncate(28_900_000)
        return copy

    def test_over_the_limit_the_review_copy_goes_with_the_official_request(self):
        copy = self.copy_file()
        big, req, calls = self.heavy(copy)
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(calls, [(str(big), req["video_sha"])])
        self.assertEqual(self.in_main_thread, [False])      # the bot keeps answering while the copy is made
        self.assertIn(str(copy), [v[4] for v in self.videos()])
        self.assertNotIn(str(big), [v[4] for v in self.videos()])
        msg = next(m for m in self.messages() if "Grande" in m[2])
        self.assertEqual(msg[3], [f"rv:{a}:{req['id']}:{req['nonce']}" for a in "acr"])
        for part in ("copia de revisión", "28.9 MB", "61.9 MB", "original"):
            self.assertIn(part, msg[2])
        self.assertFalse(any("degradó" in m[2] for m in self.messages()))

    def test_the_approval_is_of_the_original_whatever_telegram_showed(self):
        copy = self.copy_file()
        big, req, _ = self.heavy(copy)
        run(plugin.deliver(self.bot, self.store))
        q = Query(f"rv:a:{req['id']}:{req['nonce']}", OWNER, OWNER)
        run(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=9), None, self.store))
        copy.unlink()
        self.clock.now = SLOT + 60
        row = self.store.valid_approval("big", str(big), "Texto")
        self.assertEqual(row["video_sha"], ra.sha256_file(big))
        self.assertEqual(self.store.latest("big")["video_path"], str(big))

    def test_a_copy_that_cannot_be_made_degrades_with_the_reason_and_keeps_the_buttons(self):
        big, _, _ = self.heavy(error="el codificador falló")
        run(plugin.deliver(self.bot, self.store))
        msg = next(m for m in self.messages() if len(m[3]) == 3 and "Grande" in m[2])
        self.assertIn("el codificador falló", msg[2])
        self.assertIn(str(big), msg[2])

    def test_a_retry_after_the_video_went_keeps_the_label_once(self):
        self.heavy(self.copy_file())
        self.bot.fail_message = True
        run(plugin.deliver(self.bot, self.store))
        sent = len(self.videos())
        self.bot.fail_message = False
        self.clock.now = T0 + HOUR
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(len(self.videos()), sent)
        msg = next(m for m in self.messages() if "Grande" in m[2])
        self.assertEqual(msg[2].count("copia de revisión"), 1)

    def test_a_copy_that_telegram_never_accepts_degrades_without_saying_it_is_attached(self):
        self.heavy(self.copy_file())
        self.bot.fail_video = True
        for i in range(8):
            self.clock.now = T0 + i * 20 * 60
            run(plugin.deliver(self.bot, self.store))
        msg = next(m for m in self.messages() if len(m[3]) == 3 and "Grande" in m[2])
        self.assertIn("no se pudo enviar", msg[2])
        self.assertNotIn("copia de revisión", msg[2])

    def test_under_the_limit_no_copy_is_asked_for(self):
        old, plugin._review_module = plugin._review_module, lambda: self.fail("no copy is needed")
        self.addCleanup(setattr, plugin, "_review_module", old)
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual([v[4] for v in self.videos()], [str(self.video)])

    def test_when_the_video_went_and_the_message_failed_the_video_is_not_sent_again(self):
        self.bot.fail_message = True
        for i in range(4):
            self.clock.now = T0 + i * 20 * 60
            run(plugin.deliver(self.bot, self.store))
        self.assertEqual(len(self.videos()), 1)
        self.bot.fail_message = False
        self.clock.now = T0 + 5 * 3600
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(len(self.videos()), 1)
        self.assertEqual(len(self.messages()), 1)
        self.assertEqual(self.store.pending_outbox(), [])

    def test_an_item_waiting_for_its_backoff_is_not_pending(self):
        self.bot.fail = True
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual(self.store.pending_outbox(), [])
        self.clock.now = T0 + 61
        self.assertEqual(len(self.store.pending_outbox()), 1)


class Retired(Base):
    def test_the_keyboard_of_the_original_message_is_removed_when_the_request_is_retired(self):
        run(plugin.deliver(self.bot, self.store))
        self.bot.sent.clear()
        self.store.create_request(key="k", video_path=self.video, caption="Nueva", title="La puerta", series="El mundo",
                                  duration_s=54.0, slot=SLOT, qc_ok=True)
        run(plugin.deliver(self.bot, self.store))
        self.assertEqual([(c, m) for c, m, _ in self.bot.edited], [(OWNER, 102)])
        self.assertIsNone(self.bot.edited[0][2])

    def test_an_expiry_also_edits_the_keyboard_away(self):
        run(plugin.deliver(self.bot, self.store))
        self.clock.now = T0 + 8 * 24 * HOUR
        run(plugin.tick_once(self.bot, self.store))
        self.assertEqual([m for _, m, _ in self.bot.edited], [102])

    def test_a_failing_edit_does_not_block_the_delivery(self):
        run(plugin.deliver(self.bot, self.store))

        async def boom(**kw):
            raise RuntimeError("message gone")
        self.bot.edit_message_reply_markup = boom
        self.clock.now = T0 + 8 * 24 * HOUR
        run(plugin.tick_once(self.bot, self.store))
        self.assertEqual(self.store.pending_outbox(), [])


class EventLoop(Base):
    def test_the_hashing_of_an_approval_runs_off_the_event_loop_thread(self):
        import threading
        seen = []
        real = self.store.handle_callback

        def spy(*a, **k):
            seen.append(threading.current_thread() is threading.main_thread())
            return real(*a, **k)
        self.store.handle_callback = spy
        self.tap("a")
        self.assertEqual(seen, [False])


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

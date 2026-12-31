"""Tests for the Telegram approval of reels (SHI-373, T1). No network and no Telegram: the store is driven with a fake clock.

    python3 -m unittest hermes-bootstrap/tests/reel_approval_test.py
"""
import importlib.util
import os
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ra = load("ra", "shift-reel-approval.py")

OWNER, OTHER = 8333518753, 111
KEY = "reel:2026-12-28:instagram_reel:el-mundo-que-aceptamos"
T0 = 1_800_000_000.0
HOUR, DAY = 3600.0, 86400.0
SLOT = T0 + 2 * DAY


class Clock:
    def __init__(self, now=T0):
        self.now = now

    def __call__(self):
        return self.now


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = self.dir / "approvals.db"
        self.keyfile = self.dir / "approval.key"
        self.clock = Clock()
        self.video = self.dir / "reel.mp4"
        self.video.write_bytes(b"VIDEO-BYTES-" * 1000)
        self.store = self.open()

    def tearDown(self):
        self.tmp.cleanup()

    def open(self):
        return ra.Store(self.db, self.keyfile, approver_id=OWNER, clock=self.clock,
                        next_slot=lambda now: now + 3 * HOUR)

    def make(self, store=None, caption="Una historia de barrio.\n\n#Shift #DeSoc", key=KEY, qc_ok=True, slot=SLOT):
        return (store or self.store).create_request(
            key=key, video_path=self.video, caption=caption, title="La puerta del salón", series="El mundo que aceptamos",
            duration_s=54.8, slot=slot, qc_ok=qc_ok)

    def tap(self, action, req, user=OWNER, chat=OWNER, update_id=None, store=None, nonce=None):
        data = f"rv:{action}:{req['id']}:{nonce or req['nonce']}"
        return (store or self.store).handle_callback(data, user_id=user, chat_id=chat,
                                                     update_id=update_id if update_id is not None else self._uid())

    _n = 0

    def _uid(self):
        Base._n += 1
        return 10_000 + Base._n


class Request(Base):
    def test_requires_a_passing_qc(self):
        with self.assertRaises(ra.ApprovalError):
            self.make(qc_ok=False)

    def test_message_carries_everything_the_owner_needs(self):
        req = self.make()
        msg = self.store.render(req)
        for part in ("Una historia de barrio.", "#Shift #DeSoc", "La puerta del salón", "El mundo que aceptamos", "54"):
            self.assertIn(part, msg["text"])
        labels = [b["text"] for b in msg["buttons"]]
        self.assertEqual(labels, ["✅ Aprobar", "✏️ Solicitar cambios", "❌ Rechazar"])
        for b in msg["buttons"]:
            self.assertLess(len(b["callback_data"].encode()), 64)
            self.assertTrue(b["callback_data"].startswith("rv:"))
        self.assertEqual(msg["video_path"], str(self.video))

    def test_message_states_the_slot_and_the_expiry(self):
        req = self.make()
        text = self.store.render(req)["text"]
        self.assertIn("UTC", text)
        self.assertIn("7", text)

    def test_the_request_is_persisted_before_it_is_delivered(self):
        req = self.make()
        out = self.store.pending_outbox()
        self.assertEqual([o["request_id"] for o in out], [req["id"]])
        self.assertEqual(out[0]["kind"], "request")
        self.store.mark_sent(out[0]["id"], message_id=777)
        self.assertEqual(self.store.pending_outbox(), [])

    def test_an_undelivered_message_stays_in_the_outbox_after_a_restart(self):
        self.make()
        again = self.open()
        self.assertEqual(len(again.pending_outbox()), 1)


class Approve(Base):
    def test_the_owner_approves_the_exact_version(self):
        req = self.make()
        out = self.tap("a", req)
        self.assertTrue(out["ok"])
        self.clock.now = SLOT + 60
        ap = self.store.valid_approval(KEY, self.video, req["caption"])
        self.assertEqual(ap["approver_id"], OWNER)
        self.assertEqual(ap["video_sha"], req["video_sha"])
        self.assertEqual(ap["caption_sha"], req["caption_sha"])
        self.assertEqual(ap["slot"], SLOT)

    def test_another_user_cannot_approve(self):
        req = self.make()
        out = self.tap("a", req, user=OTHER, chat=OTHER)
        self.assertFalse(out["ok"])
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_the_owner_in_another_chat_cannot_approve(self):
        req = self.make()
        self.assertFalse(self.tap("a", req, chat=-100123)["ok"])

    def test_a_wrong_nonce_or_garbage_changes_nothing(self):
        req = self.make()
        self.assertFalse(self.tap("a", req, nonce="deadbeef")["ok"])
        for junk in ("rv:a", "rv:a:x:y", "rv:z:1:2", "rv:a:999:abcd", "xx", ""):
            self.assertFalse(self.store.handle_callback(junk, user_id=OWNER, chat_id=OWNER, update_id=self._uid())["ok"])
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_silence_is_never_approval(self):
        req = self.make()
        self.clock.now = T0 + 6 * DAY
        self.store.tick()
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_a_replayed_update_is_ignored(self):
        req = self.make()
        self.assertTrue(self.tap("a", req, update_id=42)["ok"])
        again = self.tap("a", req, update_id=42)
        self.assertFalse(again["ok"])
        self.assertEqual(self.count("approvals"), 1)

    def count(self, table):
        with sqlite3.connect(self.db) as c:
            return c.execute(f"select count(*) from {table}").fetchone()[0]


class NoDuplicates(Base):
    def test_a_second_tap_is_answered_as_used(self):
        req = self.make()
        self.assertTrue(self.tap("a", req)["ok"])
        second = self.tap("a", req)
        self.assertFalse(second["ok"])
        self.assertIn("ya", second["answer"].lower())
        self.assertEqual(self.count_rows(), 1)

    def count_rows(self):
        with sqlite3.connect(self.db) as c:
            return c.execute("select count(*) from approvals").fetchone()[0]

    def test_an_approval_can_be_consumed_only_once(self):
        req = self.make()
        self.tap("a", req)
        self.clock.now = SLOT + 60
        ap = self.store.valid_approval(KEY, self.video, req["caption"])
        self.assertTrue(self.store.consume(ap["id"]))
        self.assertFalse(self.store.consume(ap["id"]))
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_many_concurrent_taps_authorize_once(self):
        req = self.make()
        results = []

        def go():
            s = self.open()
            results.append(self.tap("a", req, store=s)["ok"])

        threads = [threading.Thread(target=go) for _ in range(12)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(results.count(True), 1)
        self.assertEqual(self.count_rows(), 1)

    def test_concurrent_consumers_publish_once(self):
        req = self.make()
        self.tap("a", req)
        self.clock.now = SLOT + 60
        ap = self.store.valid_approval(KEY, self.video, req["caption"])
        wins = []

        def go():
            wins.append(self.open().consume(ap["id"]))

        threads = [threading.Thread(target=go) for _ in range(12)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(wins.count(True), 1)


class RejectAndChanges(Base):
    def test_reject_is_terminal_and_keeps_the_material(self):
        req = self.make()
        out = self.tap("r", req)
        self.assertTrue(out["ok"])
        self.assertTrue(self.video.exists())
        self.assertEqual(self.store.get(req["id"])["status"], "rejected")
        self.assertFalse(self.tap("a", req)["ok"])
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])
        self.assertEqual(out.get("regenerate"), False)

    def test_request_changes_asks_and_keeps_the_context(self):
        req = self.make()
        out = self.tap("c", req)
        self.assertTrue(out["ok"])
        self.assertIn("modificar", out["ask"].lower())
        self.assertEqual(self.store.get(req["id"])["status"], "awaiting_changes")
        got = self.store.handle_text(user_id=OWNER, chat_id=OWNER, text="Cambiá el cierre, más corto")
        self.assertEqual(got["request_id"], req["id"])
        self.assertEqual(got["change"], "Cambiá el cierre, más corto")
        self.assertEqual(got["context"]["title"], "La puerta del salón")
        self.assertEqual(got["context"]["caption"], req["caption"])
        self.assertEqual(self.store.get(req["id"])["status"], "changes_received")

    def test_text_from_someone_else_is_not_taken_as_changes(self):
        req = self.make()
        self.tap("c", req)
        self.assertIsNone(self.store.handle_text(user_id=OTHER, chat_id=OTHER, text="hola"))
        self.assertIsNone(self.store.handle_text(user_id=OWNER, chat_id=-5, text="hola"))
        self.assertEqual(self.store.get(req["id"])["status"], "awaiting_changes")

    def test_text_with_no_open_question_is_ignored(self):
        self.make()
        self.assertIsNone(self.store.handle_text(user_id=OWNER, chat_id=OWNER, text="hola"))

    def test_a_new_version_supersedes_and_kills_the_old_buttons(self):
        old = self.make()
        self.tap("c", old)
        self.store.handle_text(user_id=OWNER, chat_id=OWNER, text="más corto")
        new = self.make(caption="Una historia de barrio, más corta.\n\n#Shift")
        self.assertEqual(self.store.get(old["id"])["status"], "superseded")
        self.assertGreater(new["version"], old["version"])
        self.assertFalse(self.tap("a", old)["ok"])
        self.assertTrue(self.tap("a", new)["ok"])

    def test_the_approver_text_does_not_authorize_anything(self):
        req = self.make()
        self.tap("c", req)
        self.store.handle_text(user_id=OWNER, chat_id=OWNER, text="aprobado, publicá")
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])


class ChangesHandoff(Base):
    """Solicitar cambios: the text is kept with the request version and the daily agent collects it with `changes`."""

    def ask(self, key=KEY, caption="Una historia\n\n#Shift"):
        req = self.make(key=key, caption=caption)
        self.tap("c", req)
        return req

    def test_the_text_is_kept_with_the_version_and_listed_by_changes(self):
        req = self.ask()
        self.store.handle_text(OWNER, OWNER, "Más corto el final")
        got = self.store.changes()
        self.assertEqual(len(got), 1)
        self.assertEqual((got[0]["key"], got[0]["version"], got[0]["text"]), (KEY, req["version"], "Más corto el final"))
        self.assertEqual(got[0]["request_id"], req["id"])

    def test_a_new_request_for_the_key_consumes_the_change(self):
        self.ask()
        self.store.handle_text(OWNER, OWNER, "Más corto")
        self.make(caption="Una historia más corta\n\n#Shift")
        self.assertEqual(self.store.changes(), [])

    def test_with_two_requests_waiting_only_a_reply_to_the_request_message_is_captured(self):
        a = self.ask(key="reel:a")
        b = self.ask(key="reel:b")
        self.store.mark_sent(self.store.pending_outbox()[0]["id"], message_id=501)
        self.assertIsNone(self.store.handle_text(OWNER, OWNER, "sin respuesta a nada"))
        self.assertEqual(self.store.changes(), [])
        self.assertEqual(self.store.handle_text(OWNER, OWNER, "para el a", reply_to=501)["request_id"], a["id"])
        self.assertEqual([c["key"] for c in self.store.changes()], ["reel:a"])
        self.assertEqual(self.store.get(b["id"])["status"], "awaiting_changes")

    def test_a_reply_to_some_other_message_is_not_captured(self):
        self.ask()
        self.assertIsNone(self.store.handle_text(OWNER, OWNER, "hola", reply_to=999))
        self.assertEqual(self.store.changes(), [])

    def test_a_single_waiting_request_takes_the_text_only_within_24_hours(self):
        self.ask()
        self.clock.now = T0 + 25 * HOUR
        self.assertIsNone(self.store.handle_text(OWNER, OWNER, "tarde"))
        self.assertEqual(self.store.get(self.store.latest(KEY)["id"])["status"], "awaiting_changes")

    def test_a_single_waiting_request_takes_the_text_inside_24_hours(self):
        self.ask()
        self.clock.now = T0 + 23 * HOUR
        self.assertIsNotNone(self.store.handle_text(OWNER, OWNER, "a tiempo"))

    def test_waiting_for_changes_and_received_changes_expire_like_a_pending_request(self):
        a = self.ask(key="reel:a")
        b = self.ask(key="reel:b")
        self.store.mark_sent(self.store.pending_outbox()[0]["id"], message_id=7)
        self.store.handle_text(OWNER, OWNER, "cambio", reply_to=7)
        self.clock.now = T0 + 7 * DAY + 1
        self.assertEqual(self.store.tick()["expired"], 2)
        self.assertEqual({self.store.get(a["id"])["status"], self.store.get(b["id"])["status"]}, {"expired"})
        self.assertEqual(self.store.changes(), [])

    def test_a_text_after_expiry_is_not_captured(self):
        self.ask()
        self.clock.now = T0 + 7 * DAY + 1
        self.assertIsNone(self.store.handle_text(OWNER, OWNER, "tarde"))

    def test_a_stranger_text_is_never_stored(self):
        self.ask()
        self.assertIsNone(self.store.handle_text(OTHER, OTHER, "hola"))
        self.assertEqual(self.store.changes(), [])


class Invalidation(Base):
    def test_a_caption_change_invalidates_an_earlier_approval(self):
        req = self.make()
        self.tap("a", req)
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"] + " (editado)")

    def test_creating_another_version_supersedes_a_pending_approval(self):
        req = self.make()
        self.tap("a", req)
        self.make(caption="Otro caption\n\n#Shift")
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_a_changed_video_invalidates_the_approval(self):
        req = self.make()
        self.tap("a", req)
        self.video.write_bytes(b"OTHER-VIDEO" * 500)
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_a_video_changed_before_the_tap_refuses_the_tap(self):
        req = self.make()
        self.video.write_bytes(b"OTHER-VIDEO" * 500)
        out = self.tap("a", req)
        self.assertFalse(out["ok"])
        self.assertEqual(self.store.get(req["id"])["status"], "superseded")

    def test_an_edited_row_without_the_seal_is_refused(self):
        req = self.make()
        with sqlite3.connect(self.db) as c:
            c.execute("insert into approvals (request_id, key, video_sha, caption_sha, approver_id, chat_id, slot, expires_at, "
                      "decided_at, update_id, nonce, status, seal) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (req["id"], KEY, req["video_sha"], req["caption_sha"], OWNER, OWNER, SLOT, T0 + 7 * DAY, T0, 1,
                       req["nonce"], "approved", "forged"))
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_a_sealed_row_edited_afterwards_is_refused(self):
        req = self.make()
        self.tap("a", req)
        with sqlite3.connect(self.db) as c:
            c.execute("update approvals set slot = slot + 999")
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_a_row_sealed_with_another_key_is_refused(self):
        req = self.make()
        self.tap("a", req)
        self.keyfile.write_bytes(b"a-different-key-entirely-0123456789")
        with self.assertRaises(ra.ApprovalError):
            self.open().valid_approval(KEY, self.video, req["caption"])


class Expiry(Base):
    def test_expires_after_seven_days_and_the_buttons_die(self):
        req = self.make()
        self.clock.now = T0 + 7 * DAY + 1
        self.store.tick()
        self.assertEqual(self.store.get(req["id"])["status"], "expired")
        out = self.tap("a", req)
        self.assertFalse(out["ok"])
        kinds = [o["kind"] for o in self.store.pending_outbox()]
        self.assertIn("expired", kinds)

    def test_a_tap_after_expiry_is_refused_even_if_the_ticker_did_not_run(self):
        req = self.make()
        self.clock.now = T0 + 7 * DAY + 5
        self.assertFalse(self.tap("a", req)["ok"])

    def test_validity_is_configurable(self):
        s = ra.Store(self.db, self.keyfile, approver_id=OWNER, clock=self.clock, days=2, next_slot=lambda n: n + HOUR)
        req = self.make(store=s, slot=T0 + 1 * DAY)
        self.clock.now = T0 + 2 * DAY + 1
        s.tick()
        self.assertEqual(s.get(req["id"])["status"], "expired")

    def test_one_reminder_after_24_hours_never_two(self):
        req = self.make()
        self.clock.now = T0 + 23 * HOUR
        self.store.tick()
        self.assertEqual([o["kind"] for o in self.store.pending_outbox()], ["request"])
        self.clock.now = T0 + 25 * HOUR
        self.store.tick()
        self.clock.now = T0 + 50 * HOUR
        self.store.tick()
        kinds = [o["kind"] for o in self.store.pending_outbox()]
        self.assertEqual(kinds.count("reminder"), 1)
        self.assertEqual(kinds.count("request"), 1)

    def test_no_reminder_after_a_decision(self):
        req = self.make()
        self.tap("r", req)
        self.clock.now = T0 + 30 * HOUR
        self.store.tick()
        self.assertNotIn("reminder", [o["kind"] for o in self.store.pending_outbox()])

    def test_the_reminder_keeps_the_same_buttons(self):
        req = self.make()
        self.clock.now = T0 + 25 * HOUR
        self.store.tick()
        rem = [o for o in self.store.pending_outbox() if o["kind"] == "reminder"][0]
        self.assertTrue(self.tap("a", req)["ok"])
        self.assertEqual([b["callback_data"] for b in rem["buttons"]], [b["callback_data"] for b in self.store.render(req)["buttons"]])

    def test_renew_asks_again_without_regenerating(self):
        req = self.make()
        self.clock.now = T0 + 8 * DAY
        self.store.tick()
        new = self.store.renew(KEY, slot=T0 + 9 * DAY)
        self.assertEqual(new["video_sha"], req["video_sha"])
        self.assertEqual(new["caption_sha"], req["caption_sha"])
        self.assertNotEqual(new["nonce"], req["nonce"])
        self.assertFalse(self.tap("a", req)["ok"])
        self.assertTrue(self.tap("a", new)["ok"])

    def test_renew_is_only_for_an_expired_request(self):
        self.make()
        with self.assertRaises(ra.ApprovalError):
            self.store.renew(KEY, slot=SLOT)


class Slot(Base):
    def test_a_passed_slot_proposes_a_new_one_instead_of_authorizing(self):
        req = self.make(slot=T0 + HOUR)
        self.clock.now = T0 + 2 * HOUR
        out = self.tap("a", req)
        self.assertFalse(out["ok"])
        new = self.store.latest(KEY)
        self.assertNotEqual(new["id"], req["id"])
        self.assertEqual(new["slot"], self.clock.now + 3 * HOUR)
        self.assertEqual(new["status"], "pending")
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_an_approval_is_not_usable_before_its_slot(self):
        req = self.make(slot=T0 + 4 * HOUR)
        self.tap("a", req)
        with self.assertRaises(ra.NotYet):
            self.store.valid_approval(KEY, self.video, req["caption"])

    def test_an_approval_is_usable_inside_the_grace_window(self):
        req = self.make(slot=T0 + 4 * HOUR)
        self.tap("a", req)
        self.clock.now = T0 + 4 * HOUR + 30 * 60
        self.assertEqual(self.store.valid_approval(KEY, self.video, req["caption"])["slot"], T0 + 4 * HOUR)
        self.clock.now = T0 + 4 * HOUR + 1.9 * HOUR
        self.assertIsNotNone(self.store.valid_approval(KEY, self.video, req["caption"]))

    def test_due_lists_only_approved_reels_whose_window_is_open(self):
        req = self.make(slot=T0 + 4 * HOUR)
        self.assertEqual(self.store.due(), [])
        self.tap("a", req)
        self.assertEqual(self.store.due(), [])
        self.clock.now = T0 + 4 * HOUR + 60
        due = self.store.due()
        self.assertEqual([d["key"] for d in due], [KEY])
        self.assertEqual(due[0]["caption"], req["caption"])
        self.clock.now = T0 + 7 * HOUR
        self.assertEqual(self.store.due(), [])

    def test_an_approval_whose_window_passed_without_publishing_proposes_a_new_slot(self):
        req = self.make(slot=T0 + 4 * HOUR)
        self.tap("a", req)
        self.clock.now = T0 + 7 * HOUR
        self.store.tick()
        with self.assertRaises(ra.ApprovalError):
            self.store.valid_approval(KEY, self.video, req["caption"])
        kinds = [o["kind"] for o in self.store.pending_outbox()]
        self.assertGreaterEqual(kinds.count("request"), 2)
        self.assertEqual(self.store.latest(KEY)["status"], "pending")

    def test_a_notice_reaches_the_outbox_without_buttons(self):
        req = self.make()
        self.store.notice(req["id"], "✅ Publicado")
        notes = [o for o in self.store.pending_outbox() if o["kind"] == "notice"]
        self.assertEqual(notes[0]["text"], "✅ Publicado")
        self.assertEqual(notes[0]["buttons"], [])


class SlotPolicy(Base):
    def test_a_slot_in_the_past_is_refused_with_a_clear_error(self):
        with self.assertRaises(ra.ApprovalError) as cm:
            self.make(slot=T0 - HOUR)
        self.assertIn("slot", str(cm.exception))

    def test_a_slot_after_the_approval_expiry_is_refused(self):
        with self.assertRaises(ra.ApprovalError) as cm:
            self.make(slot=T0 + 8 * DAY)
        self.assertIn("expir", str(cm.exception))

    def test_renew_checks_the_slot_the_same_way(self):
        req = self.make()
        self.clock.now = T0 + 8 * DAY
        self.store.tick()
        with self.assertRaises(ra.ApprovalError):
            self.store.renew(KEY, T0 + DAY)            # in the past
        with self.assertRaises(ra.ApprovalError):
            self.store.renew(KEY, T0 + 20 * DAY)       # after the new expiry
        self.assertEqual(self.store.renew(KEY, T0 + 9 * DAY)["status"], "pending")

    def test_the_cli_slot_helper_refuses_the_past_and_a_missing_zone(self):
        with self.assertRaises(ra.ApprovalError):
            ra._slot("2026-12-28T16:00:00")

    def test_the_production_policy_is_the_next_mon_wed_fri_at_16_cordoba_after_three_hours(self):
        from datetime import datetime
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("America/Argentina/Cordoba")
        cases = [("2026-12-23 09:00", "2026-12-23 16:00"),     # Wednesday morning: today 16:00 is after now+3h
                 ("2026-12-23 14:00", "2026-12-25 16:00"),     # Wednesday 14:00: 16:00 is inside 3 h, next is Friday
                 ("2026-12-23 13:00", "2026-12-25 16:00"),     # exactly 3 h before is not strictly after
                 ("2026-12-25 17:00", "2026-12-28 16:00"),     # Friday evening: Monday
                 ("2026-12-26 10:00", "2026-12-28 16:00"),     # Saturday: Monday
                 ("2026-12-28 12:59", "2026-12-28 16:00"),
                 ("2026-12-28 13:00", "2026-12-30 16:00"),
                 ("2026-12-30 20:00", "2027-01-01 16:00")]
        for now, want in cases:
            n = datetime.fromisoformat(now).replace(tzinfo=tz).timestamp()
            got = datetime.fromtimestamp(ra.next_slot_policy(n), tz)
            expected = datetime.fromisoformat(want).replace(tzinfo=tz)
            self.assertEqual(got, expected, (now, want))

    def test_a_store_built_for_production_uses_that_policy_by_default(self):
        s = ra.Store(self.dir / "d.db", self.dir / "d.key", approver_id=OWNER, clock=self.clock)
        self.assertIs(s.next_slot, ra.next_slot_policy)


class LowFindings(Base):
    def test_a_stranger_update_is_not_recorded_but_the_owner_update_is(self):
        req = self.make()
        self.tap("a", req, user=OTHER, chat=OTHER, update_id=4001)
        with sqlite3.connect(self.db) as c:
            self.assertEqual(c.execute("select count(*) from seen_updates").fetchone()[0], 0)
        self.tap("r", req, update_id=4002)
        with sqlite3.connect(self.db) as c:
            self.assertEqual([r[0] for r in c.execute("select update_id from seen_updates")], [4002])

    def test_a_stranger_cannot_burn_an_update_id_the_owner_will_use(self):
        req = self.make()
        self.tap("a", req, user=OTHER, chat=OTHER, update_id=4100)
        self.assertTrue(self.tap("a", req, update_id=4100)["ok"])

    def test_tick_prunes_seen_updates_older_than_30_days(self):
        req = self.make()
        self.tap("c", req, update_id=4200)
        self.clock.now = T0 + 29 * DAY
        self.store.tick()
        with sqlite3.connect(self.db) as c:
            self.assertEqual(c.execute("select count(*) from seen_updates").fetchone()[0], 1)
        self.clock.now = T0 + 31 * DAY
        self.store.tick()
        with sqlite3.connect(self.db) as c:
            self.assertEqual(c.execute("select count(*) from seen_updates").fetchone()[0], 0)

    def test_a_video_outside_the_allowed_directories_is_refused(self):
        inside = self.dir / "outputs"
        inside.mkdir()
        s = ra.Store(self.db, self.keyfile, approver_id=OWNER, clock=self.clock, allowed_dirs=[inside])
        with self.assertRaises(ra.ApprovalError) as cm:
            self.make(store=s)
        self.assertIn("allowed", str(cm.exception))
        ok = inside / "r.mp4"
        ok.write_bytes(b"x" * 100)
        req = s.create_request(key=KEY, video_path=ok, caption="c", title="t", series="s", duration_s=5.0, slot=SLOT, qc_ok=True)
        self.assertEqual(req["status"], "pending")

    def test_a_symlink_that_escapes_the_allowed_directory_is_refused(self):
        inside = self.dir / "outputs"
        inside.mkdir()
        link = inside / "link.mp4"
        link.symlink_to(self.video)
        s = ra.Store(self.db, self.keyfile, approver_id=OWNER, clock=self.clock, allowed_dirs=[inside])
        with self.assertRaises(ra.ApprovalError):
            s.create_request(key=KEY, video_path=link, caption="c", title="t", series="s", duration_s=5.0, slot=SLOT, qc_ok=True)

    def test_dot_dot_traversal_is_refused(self):
        inside = self.dir / "outputs"
        inside.mkdir()
        s = ra.Store(self.db, self.keyfile, approver_id=OWNER, clock=self.clock, allowed_dirs=[inside])
        with self.assertRaises(ra.ApprovalError):
            s.create_request(key=KEY, video_path=inside / ".." / "reel.mp4", caption="c", title="t", series="s", duration_s=5.0,
                             slot=SLOT, qc_ok=True)

    def test_the_default_allowed_directories_and_the_env_list(self):
        self.assertEqual([str(p) for p in ra.allowed_dirs_from({})], ["/opt/data/outputs", "/opt/data/instagram-publish"])
        got = ra.allowed_dirs_from({"SHIFT_REEL_ALLOWED_DIRS": f"{self.dir}:/srv/more"})
        self.assertIn(str(self.dir.resolve()), [str(p) for p in got])
        self.assertIn("/opt/data/outputs", [str(p) for p in got])


class SealKey(Base):
    def test_an_empty_key_file_is_refused_with_a_clear_error(self):
        self.keyfile.write_bytes(b"")
        with self.assertRaises(ra.ApprovalError) as cm:
            self.open()
        self.assertIn("approval key", str(cm.exception))

    def test_a_short_key_file_is_refused(self):
        self.keyfile.write_bytes(b"short")
        with self.assertRaises(ra.ApprovalError):
            self.open()

    def test_the_key_appears_complete_and_private_in_one_step(self):
        self.keyfile.unlink()
        real_open = os.open
        seen = []

        def spy(path, flags, mode=0o777, **kw):
            seen.append((str(path), flags, mode))
            return real_open(path, flags, mode, **kw)
        os.open = spy
        try:
            self.open()
        finally:
            os.open = real_open
        self.assertEqual(len(self.keyfile.read_bytes()), 32)
        self.assertEqual(self.keyfile.stat().st_mode & 0o777, 0o600)
        # nothing was ever created directly under the final name
        self.assertFalse([x for x in seen if x[0] == str(self.keyfile) and x[1] & os.O_CREAT])
        self.assertEqual([p.name for p in self.dir.iterdir() if p.name.startswith("approval.key")], ["approval.key"])

    def test_two_stores_starting_together_agree_on_one_key(self):
        self.keyfile.unlink()
        keys = []
        threads = [threading.Thread(target=lambda: keys.append(self.open()._key)) for _ in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(len(set(keys)), 1)
        self.assertEqual(len(keys[0]), 32)


class Restart(Base):
    def test_a_pending_request_survives_a_restart(self):
        req = self.make()
        again = self.open()
        self.clock.now = T0 + 1 * HOUR
        self.assertTrue(self.tap("a", req, store=again)["ok"])
        self.clock.now = SLOT + 60
        self.assertIsNotNone(self.open().valid_approval(KEY, self.video, req["caption"]))

    def test_the_reminder_state_survives_a_restart(self):
        self.make()
        self.clock.now = T0 + 25 * HOUR
        self.store.tick()
        again = self.open()
        again.tick()
        self.assertEqual([o["kind"] for o in again.pending_outbox()].count("reminder"), 1)

    def test_the_expiry_survives_a_restart(self):
        req = self.make()
        self.clock.now = T0 + 8 * DAY
        again = self.open()
        again.tick()
        self.assertEqual(again.get(req["id"])["status"], "expired")

    def test_the_wait_is_a_row_not_a_process(self):
        self.make()
        self.assertEqual([t for t in threading.enumerate() if t is not threading.main_thread() and t.name.startswith("rv-")], [])


class Secrets(Base):
    def test_the_key_file_is_private_and_not_in_the_database(self):
        req = self.make()
        self.tap("a", req)
        self.assertEqual(self.keyfile.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(self.keyfile.read_bytes(), self.db.read_bytes())

    def test_the_key_is_created_once_and_reused(self):
        first = self.keyfile.read_bytes() if self.keyfile.exists() else None
        self.make()
        a = self.keyfile.read_bytes()
        self.open()
        self.assertEqual(a, self.keyfile.read_bytes())


if __name__ == "__main__":
    unittest.main()

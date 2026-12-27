"""Tests for Community Discovery (SHI-379): registry, ranking, owner decisions, plugin. Fake sources, fake bot, no network.

    python3 -m unittest hermes-bootstrap/tests/community_discovery_test.py
"""
import ast
import asyncio
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "shift-community-discovery.py"
PLUGIN = ROOT / "plugins" / "community-discovery" / "__init__.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cd = load("cd_script", SCRIPT)
plugin = load("cd_plugin", PLUGIN)

OWNER, STRANGER = 8333518753, 111
T0 = 1_800_000_000.0


class Clock:
    now = T0

    def __call__(self):
        return self.now


def cand(n, **kw):
    base = dict(name=f"Cooperativa {n}", url=f"https://www.instagram.com/coop{n}/", description="Cooperativa de trabajo de 40 socios.",
                why="Reparte excedentes por horas trabajadas, igual que el reparto de valor de Shift.",
                collaboration="Guía conjunta sobre cómo registrar horas y repartir excedentes.",
                suggestion="Comentar su último post sobre el balance social y preguntar cómo lo votan.",
                source=f"https://example.org/coop{n}", topic="cooperativism", kind="cooperative", fit=0.5)
    base.update(kw)
    return base


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "growth" / "registry.json"
        self.clock = Clock()
        self.clock.now = T0
        self.reg = cd.Registry(self.path, approver_id=OWNER, clock=self.clock)

    def data(self):
        return json.loads(self.path.read_text())

    def propose(self, *cands):
        return self.reg.propose(list(cands))

    def outbox(self):
        return self.reg.pending_outbox()


class ProposeTest(Base):
    def test_valid_candidate_is_registered_and_queued_with_two_buttons(self):
        r = self.propose(cand(1))
        self.assertEqual(r["accepted"], 1)
        d = self.data()
        acc = d["accounts"]["instagram.com/coop1"]
        self.assertEqual(acc["status"], "recommended")
        self.assertEqual(acc["first_seen"], "2027-01-15")
        item = self.outbox()[0]
        self.assertEqual([b["text"] for b in item["buttons"]], ["Guardar", "Descartar"])
        self.assertEqual([b["callback_data"] for b in item["buttons"]], [f"cd:s:{acc['id']}", f"cd:d:{acc['id']}"])
        for b in item["buttons"]:
            self.assertLess(len(b["callback_data"].encode()), 64)

    def test_message_has_every_required_part(self):
        self.propose(cand(1, name="Red de Ecoaldeas del Sur"))
        t = self.outbox()[0]["text"]
        for part in ("Red de Ecoaldeas del Sur", "https://www.instagram.com/coop1/", "Cooperativa de trabajo", "Reparte excedentes",
                     "Guía conjunta", "Comentar su último post", "https://example.org/coop1"):
            self.assertIn(part, t)

    def test_registry_is_created_when_missing_and_keeps_skill_shape(self):
        self.propose(cand(1))
        d = self.data()
        for k in ("accounts", "topics", "ideas"):
            self.assertIn(k, d)
        acc = next(iter(d["accounts"].values()))
        for k in ("first_seen", "why", "source", "status"):
            self.assertIn(k, acc)

    def test_existing_entries_and_lists_are_preserved(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({"accounts": {"x.org/a": {"first_seen": "2026-12-01", "why": "w", "source": "https://s", "status": "contacted_by_owner"}},
                                         "topics": ["t1"], "ideas": ["i1"]}))
        self.propose(cand(1))
        d = self.data()
        self.assertEqual(d["accounts"]["x.org/a"]["status"], "contacted_by_owner")
        self.assertEqual(d["topics"][0], "t1")
        self.assertIn("cooperativism", d["topics"])
        self.assertEqual(d["ideas"], ["i1"])

    def test_invalid_candidates_are_reported_and_valid_ones_still_go(self):
        bad = [cand(2, url="http://example.org/x"), cand(3, url="https://user:pw@example.org/x"), cand(4, name=""), cand(5, kind="crypto-whale"),
               cand(6, fit=1.5), cand(7, description="x" * 700), cand(8, source="not a url"), cand(9, suggestion="")]
        r = self.propose(cand(1), *bad)
        self.assertEqual(r["accepted"], 1)
        self.assertEqual(len(r["rejected"]), 8)
        self.assertTrue(all(x["reason"] for x in r["rejected"]))
        self.assertEqual(len(self.data()["accounts"]), 1)

    def test_at_most_five_per_run_the_rest_are_not_written(self):
        r = self.propose(*[cand(i, fit=0.1 * i) for i in range(1, 8)])
        self.assertEqual(r["accepted"], 5)
        self.assertEqual(len(r["not_selected"]), 2)
        self.assertEqual(len(self.data()["accounts"]), 5)
        self.assertEqual(sorted(a["fit"] for a in self.data()["accounts"].values()), [0.3, 0.4, 0.5, 0.6, 0.7])

    def test_same_account_in_one_batch_counts_once(self):
        r = self.propose(cand(1), cand(1, url="https://instagram.com/coop1?utm_source=x#top"))
        self.assertEqual(r["accepted"], 1)
        self.assertEqual(len(self.data()["accounts"]), 1)

    def test_urls_with_a_trailing_newline_or_control_characters_are_refused(self):
        for u in ("https://example.org/a\n\nx", "https://example.org/a b", "https://exa mple.org"):
            self.assertIsNone(cd.normalize_url(u), u)

    def test_url_normalisation(self):
        for u in ("https://WWW.Example.org/Coop/", "https://example.org/Coop?x=1", "https://example.org/Coop#a"):
            self.assertEqual(cd.normalize_url(u), "example.org/Coop")

    def test_already_recommended_is_refused_without_a_new_fact(self):
        self.propose(cand(1))
        r = self.propose(cand(1))
        self.assertEqual(r["accepted"], 0)
        self.assertEqual(r["rejected"][0]["reason"], "already_recommended")
        self.assertEqual(len(self.outbox()), 1)

    def test_a_new_fact_resurfaces_it_marked_update(self):
        self.propose(cand(1))
        r = self.propose(cand(1, update_fact="Abrió un programa de vivienda cooperativa en 2027."))
        self.assertEqual(r["accepted"], 1)
        items = self.outbox()
        self.assertEqual(len(items), 2)
        self.assertIn("Actualización", items[1]["text"])
        self.assertIn("vivienda cooperativa", items[1]["text"])

    def test_discarded_account_needs_a_new_fact_to_return(self):
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        self.reg.handle_callback(f"cd:d:{aid}", user_id=OWNER, chat_id=OWNER)
        self.assertEqual(self.propose(cand(1))["rejected"][0]["reason"], "discarded_without_new_fact")
        r = self.propose(cand(1, update_fact="Cambió su gobernanza a votación abierta."))
        self.assertEqual(r["accepted"], 1)
        self.assertEqual(self.data()["accounts"]["instagram.com/coop1"]["status"], "recommended")

    def test_saved_account_with_a_new_fact_gets_a_note_without_buttons(self):
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        self.reg.handle_callback(f"cd:s:{aid}", user_id=OWNER, chat_id=OWNER)
        self.propose(cand(1, update_fact="Publicó su reglamento de reparto."))
        last = self.outbox()[-1]
        self.assertEqual(last["buttons"], [])
        self.assertEqual(self.data()["accounts"]["instagram.com/coop1"]["status"], "saved")

    def test_concurrent_writers_lose_nothing(self):
        errs = []

        def go(i):
            try:
                cd.Registry(self.path, approver_id=OWNER, clock=self.clock).propose([cand(i)])
            except Exception as e:  # pragma: no cover
                errs.append(e)
        ts = [threading.Thread(target=go, args=(i,)) for i in range(1, 11)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(errs, [])
        self.assertEqual(len(self.data()["accounts"]), 10)
        self.assertEqual(len({a["id"] for a in self.data()["accounts"].values()}), 10)


class DecisionTest(Base):
    def setUp(self):
        super().setUp()
        self.propose(cand(1, topic="Cooperativism", kind="cooperative"))
        self.aid = self.data()["accounts"]["instagram.com/coop1"]["id"]

    def acc(self):
        return self.data()["accounts"]["instagram.com/coop1"]

    def test_save_by_the_owner(self):
        r = self.reg.handle_callback(f"cd:s:{self.aid}", user_id=OWNER, chat_id=OWNER)
        self.assertEqual(self.acc()["status"], "saved")
        self.assertEqual(r["account_id"], self.aid)
        d = self.data()
        self.assertEqual(d["weights"]["topic"]["cooperativism"], 1)
        self.assertEqual(d["weights"]["kind"]["cooperative"], 1)
        self.assertEqual(d["decisions"][0]["action"], "saved")

    def test_discard_by_the_owner(self):
        self.reg.handle_callback(f"cd:d:{self.aid}", user_id=OWNER, chat_id=OWNER)
        self.assertEqual(self.acc()["status"], "discarded")
        self.assertEqual(self.data()["weights"]["topic"]["cooperativism"], -1)

    def test_a_stranger_or_another_chat_changes_nothing(self):
        before = self.path.read_text()
        for user, chat in ((STRANGER, OWNER), (OWNER, STRANGER), (STRANGER, STRANGER)):
            r = self.reg.handle_callback(f"cd:s:{self.aid}", user_id=user, chat_id=chat)
            self.assertIsNone(r.get("account_id"))
        self.assertEqual(self.path.read_text(), before)

    def test_second_tap_changes_nothing(self):
        self.reg.handle_callback(f"cd:s:{self.aid}", user_id=OWNER, chat_id=OWNER)
        r = self.reg.handle_callback(f"cd:d:{self.aid}", user_id=OWNER, chat_id=OWNER)
        self.assertIn("Ya", r["answer"])
        self.assertEqual(self.acc()["status"], "saved")
        self.assertEqual(self.data()["weights"]["topic"]["cooperativism"], 1)
        self.assertEqual(len(self.data()["decisions"]), 1)

    def test_garbage_and_unknown_data_are_refused_without_crashing(self):
        for data in ("cd:", "cd:x:1", "cd:s:abc", "cd:s:999", "cd:s:-1", "rv:1:2", "", "cd:s:1:2", "cd:s:" + "9" * 40,
                     "cd:s:1\n", "cd:s:\u0661", "cd:s:1 ", "CD:S:1", "cd:s:0001", "cd:s:01"):
            r = self.reg.handle_callback(data, user_id=OWNER, chat_id=OWNER)
            self.assertIsNone(r.get("account_id"), data)
        self.assertEqual(self.acc()["status"], "recommended")

    def test_a_decision_queues_a_confirmation_that_asks_for_an_optional_reason(self):
        self.reg.handle_callback(f"cd:d:{self.aid}", user_id=OWNER, chat_id=OWNER)
        notice = self.outbox()[-1]
        self.assertEqual(notice["kind"], "notice")
        self.assertIn("motivo", notice["text"].lower())
        self.assertEqual(notice["buttons"], [])

    def _notice_sent(self, message_id=555):
        n = self.outbox()[-1]
        self.reg.mark_sent(n["id"], message_id)
        return message_id

    def test_reason_is_recorded_once_from_a_reply_by_the_owner(self):
        self.reg.handle_callback(f"cd:d:{self.aid}", user_id=OWNER, chat_id=OWNER)
        mid = self._notice_sent()
        self.assertIsNone(self.reg.handle_text(STRANGER, STRANGER, "no me gusta", reply_to=mid))
        self.assertIsNone(self.reg.handle_text(OWNER, OWNER, "sin respuesta", reply_to=None))
        self.assertIsNone(self.reg.handle_text(OWNER, OWNER, "otra", reply_to=999))
        got = self.reg.handle_text(OWNER, OWNER, "Es solo marketing, sin necesidades reales", reply_to=mid)
        self.assertEqual(got["account_id"], self.aid)
        self.assertIsNone(self.reg.handle_text(OWNER, OWNER, "segundo intento", reply_to=mid))
        self.assertEqual(self.data()["decisions"][0]["reason"], "Es solo marketing, sin necesidades reales")
        self.assertEqual(self.data()["weights"]["topic"]["cooperativism"], -1)

    def test_reason_is_capped(self):
        self.reg.handle_callback(f"cd:s:{self.aid}", user_id=OWNER, chat_id=OWNER)
        mid = self._notice_sent()
        self.reg.handle_text(OWNER, OWNER, "x" * 900, reply_to=mid)
        self.assertEqual(len(self.data()["decisions"][0]["reason"]), 500)


class RankingTest(Base):
    def decide(self, key, action):
        aid = self.data()["accounts"][key]["id"]
        self.reg.handle_callback(f"cd:{action}:{aid}", user_id=OWNER, chat_id=OWNER)

    def test_without_decisions_the_order_is_by_fit(self):
        self.propose(*[cand(i, fit=0.1 * i, topic=f"t{i}") for i in range(1, 4)])
        self.assertEqual([i["account_name"] for i in self.outbox() if i["kind"] == "recommendation"],
                         ["Cooperativa 3", "Cooperativa 2", "Cooperativa 1"])

    def test_decisions_change_which_candidates_make_the_cut(self):
        self.propose(cand(1, topic="crypto-yield", kind="dao"), cand(2, topic="ecovillages", kind="ecovillage"))
        self.decide("instagram.com/coop1", "d")
        self.decide("instagram.com/coop2", "s")
        batch = [cand(10 + i, fit=0.7, topic="crypto-yield", kind="dao") for i in range(5)] + \
                [cand(20 + i, fit=0.5, topic="ecovillages", kind="ecovillage") for i in range(5)]
        r = self.propose(*batch)
        chosen = {a["topic"] for k, a in self.data()["accounts"].items() if a["status"] == "recommended"}
        self.assertEqual(chosen, {"ecovillages"})
        self.assertEqual(r["accepted"], 5)

    def test_weights_are_clamped(self):
        for i in range(1, 8):
            self.propose(cand(i, topic="same", kind="dao"))
            self.decide(f"instagram.com/coop{i}", "d")
        self.assertEqual(self.data()["weights"]["topic"]["same"], -4)

    def test_weights_report_explains_itself(self):
        self.propose(cand(1))
        self.decide("instagram.com/coop1", "s")
        rep = self.reg.weights_report()
        self.assertEqual(rep["topic"]["cooperativism"], 1)
        self.assertEqual(rep["decisions"], 1)


class SafetyTest(unittest.TestCase):
    def imports(self, path):
        tree = ast.parse(path.read_text())
        found = set()
        for n in ast.walk(tree):
            if isinstance(n, ast.Import):
                found.update(a.name.split(".")[0] for a in n.names)
            elif isinstance(n, ast.ImportFrom) and n.module:
                found.add(n.module.split(".")[0])
        return found

    def test_the_script_has_no_network_or_process_imports(self):
        bad = {"socket", "http", "urllib", "requests", "httpx", "ssl", "subprocess", "ftplib", "smtplib", "telegram", "aiohttp"}
        self.assertEqual(self.imports(SCRIPT) & bad, set())

    def test_the_plugin_imports_telegram_only_lazily_and_no_publisher_or_meta(self):
        top = {n.module.split(".")[0] if isinstance(n, ast.ImportFrom) and n.module else a.name.split(".")[0]
               for n in ast.parse(PLUGIN.read_text()).body if isinstance(n, (ast.Import, ast.ImportFrom)) for a in (getattr(n, "names", None) or [None])[:1]}
        self.assertNotIn("telegram", top)
        text = PLUGIN.read_text()
        for word in ("META_ACCESS_TOKEN", "graph.facebook", "shift-instagram", "send_follow", "follow_user"):
            self.assertNotIn(word, text)

    def test_the_callback_prefix_does_not_collide_with_reel_approval(self):
        self.assertEqual(plugin.CALLBACK_PATTERN, r"^cd:")
        self.assertNotIn("rv:", plugin.CALLBACK_PATTERN)

    def test_reel_approval_is_untouched_by_the_plugin_directory(self):
        self.assertTrue((ROOT / "plugins" / "reel-approval" / "__init__.py").exists())
        self.assertNotEqual(PLUGIN.parent.name, "reel-approval")


class Query:
    def __init__(self, data, user, chat):
        self.data, self.from_user, self.message = data, SimpleNamespace(id=user), SimpleNamespace(chat_id=chat, message_id=7)
        self.answers, self.edits = [], []

    async def answer(self, text=None, show_alert=False):
        self.answers.append(text)

    async def edit_message_reply_markup(self, reply_markup=None):
        self.edits.append(reply_markup)


class Bot:
    def __init__(self, fail=False):
        self.sent, self.fail = [], fail

    async def send_message(self, chat, text, reply_markup=None):
        if self.fail:
            raise RuntimeError("telegram down")
        self.sent.append((chat, text, reply_markup))
        return SimpleNamespace(message_id=100 + len(self.sent))


class PluginTest(Base):
    def setUp(self):
        super().setUp()
        self._kb = plugin.Keyboard
        plugin.Keyboard = lambda rows: rows
        self.addCleanup(lambda: setattr(plugin, "Keyboard", self._kb))

    def run_async(self, coro):
        loop = asyncio.new_event_loop()
        try:
            return loop.run_until_complete(coro)
        finally:
            loop.close()

    def test_delivery_sends_to_the_owner_with_buttons_and_marks_sent(self):
        self.propose(cand(1))
        bot = Bot()
        self.run_async(plugin.deliver(bot, self.reg))
        chat, text, markup = bot.sent[0]
        self.assertEqual(chat, OWNER)
        self.assertEqual([b["text"] for b in markup[0]], ["Guardar", "Descartar"])
        self.assertEqual(self.outbox(), [])

    def test_a_failed_send_stays_queued_and_counts_the_attempt(self):
        self.propose(cand(1))
        self.run_async(plugin.deliver(Bot(fail=True), self.reg))
        items = self.outbox()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["attempts"], 1)

    def test_callback_decides_and_retires_the_keyboard(self):
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        q = Query(f"cd:s:{aid}", OWNER, OWNER)
        self.run_async(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=1), None, self.reg))
        self.assertEqual(q.edits, [None])
        self.assertEqual(self.data()["accounts"]["instagram.com/coop1"]["status"], "saved")

    def test_callback_ignores_other_prefixes(self):
        q = Query("rv:1:a", OWNER, OWNER)
        self.run_async(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=1), None, self.reg))
        self.assertEqual(q.answers, [])

    def test_without_a_store_every_tap_is_refused(self):
        q = Query("cd:s:1", OWNER, OWNER)
        self.run_async(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=1), None, None))
        self.assertIn("no está configurado", q.answers[0])

    def test_build_store_needs_a_numeric_owner_id(self):
        self.assertIsNone(plugin.build_store({"SHIFT_REEL_APPROVER_ID": ""}))
        self.assertIsNone(plugin.build_store({"SHIFT_REEL_APPROVER_ID": "abc"}))
        s = plugin.build_store({"SHIFT_REEL_APPROVER_ID": str(OWNER), "SHIFT_SOCIAL_STATE_DIR": self.tmp.name})
        self.assertEqual(s.path, Path(self.tmp.name) / "growth" / "registry.json")


class LegacyAndLimitsTest(Base):
    """Registry entries written by the skill before this store existed, and the limits Telegram imposes."""

    def legacy(self, accounts):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps({"accounts": accounts, "topics": [], "ideas": []}))

    def test_a_legacy_account_does_not_break_other_decisions(self):
        self.legacy({"@oldhandle": {"first_seen": "2026-12-01", "why": "w", "source": "https://s.org", "status": "contacted_by_owner"}, "k": 5})
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        self.assertEqual(self.reg.handle_callback(f"cd:s:{aid}", user_id=OWNER, chat_id=OWNER)["account_id"], aid)
        self.assertEqual(self.data()["accounts"]["instagram.com/coop1"]["status"], "saved")
        self.assertEqual(len(self.reg.known()), 2)          # the non-object entry is skipped, not a crash

    def test_a_legacy_key_in_the_skills_raw_form_blocks_a_repeat(self):
        self.legacy({"https://www.example.org/Old/": {"first_seen": "2026-12-01", "why": "w", "source": "https://s.org", "status": "discarded"}})
        r = self.propose(cand(1, url="https://example.org/Old"))
        self.assertEqual(r["accepted"], 0)
        self.assertEqual(r["rejected"][0]["reason"], "discarded_without_new_fact")
        self.assertEqual(self.reg.propose([cand(2, url="https://example.org/Old?x=1", update_fact="Nuevo programa.")])["accepted"], 1)
        self.assertEqual(len(self.data()["accounts"]), 1)    # updated in place, not duplicated

    def test_a_legacy_account_without_status_or_id_can_come_back_with_a_new_fact(self):
        self.legacy({"example.org/old": {"first_seen": "2026-12-01", "why": "w", "source": "https://s.org"}})
        self.assertEqual(self.propose(cand(1, url="https://example.org/old"))["rejected"][0]["reason"], "already_recommended")
        self.assertEqual(self.propose(cand(1, url="https://example.org/old", update_fact="Cambió de estatutos."))["accepted"], 1)
        acc = self.data()["accounts"]["example.org/old"]
        self.assertIn("id", acc)
        self.assertEqual(self.outbox()[-1]["buttons"][0]["callback_data"], f"cd:s:{acc['id']}")

    def test_over_long_url_or_source_is_rejected_so_no_card_can_exceed_telegram(self):
        r = self.propose(cand(1, url="https://example.org/" + "a" * 400), cand(2, source="https://example.org/" + "b" * 400))
        self.assertEqual(r["accepted"], 0)
        self.assertEqual({x["reason"] for x in r["rejected"]}, {"url_or_source_too_long"})

    def test_the_largest_accepted_card_fits_in_a_telegram_message(self):
        big = {k: "x" * v for k, v in cd.FIELD_MAX.items()}
        self.propose(cand(1, url="https://example.org/" + "a" * 270, source="https://example.org/" + "b" * 270,
                          **{k: v for k, v in big.items() if k != "update_fact"}, update_fact=None))
        self.assertLess(max(len(i["text"]) for i in self.outbox()), 4096)

    def test_a_bool_fit_is_refused(self):
        self.assertEqual(self.propose(cand(1, fit=True))["rejected"][0]["reason"], "fit_must_be_between_0_and_1")

    def test_a_corrupt_or_non_object_registry_is_refused_and_left_untouched(self):
        for raw in ("[1, 2]", '{"accounts": []}'):
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(raw)
            with self.assertRaises(ValueError):
                self.propose(cand(1))
            self.assertEqual(self.path.read_text(), raw)

    def test_an_item_that_can_never_be_delivered_stops_and_does_not_block_the_others(self):
        self.propose(cand(1), cand(2))
        first = self.outbox()[0]["id"]
        for _ in range(cd.MAX_ATTEMPTS):
            self.reg.delivery_failed(first)
        self.assertEqual([i["id"] for i in self.outbox()], [first + 1])

    def test_a_sent_item_is_not_delivered_twice(self):
        self.propose(cand(1))
        self.reg.mark_sent(self.outbox()[0]["id"], 5)
        self.assertEqual(self.outbox(), [])


class PluginGuardsTest(Base):
    def setUp(self):
        super().setUp()
        self._kb = plugin.Keyboard
        plugin.Keyboard = lambda rows: rows
        self.addCleanup(lambda: setattr(plugin, "Keyboard", self._kb))

    def run_async(self, coro):
        loop = asyncio.new_event_loop()
        try:
            return loop.run_until_complete(coro)
        finally:
            loop.close()

    def test_a_tap_by_someone_else_through_the_plugin_decides_nothing(self):
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        q = Query(f"cd:s:{aid}", STRANGER, STRANGER)
        self.run_async(plugin.on_callback(SimpleNamespace(callback_query=q, update_id=1), None, self.reg))
        self.assertEqual(self.data()["accounts"]["instagram.com/coop1"]["status"], "recommended")
        self.assertEqual(q.edits, [])

    def test_the_reason_is_taken_only_from_a_reply_to_the_notice(self):
        self.propose(cand(1))
        aid = self.data()["accounts"]["instagram.com/coop1"]["id"]
        self.reg.handle_callback(f"cd:d:{aid}", user_id=OWNER, chat_id=OWNER)
        notice = self.outbox()[-1]
        self.reg.mark_sent(notice["id"], 77)
        msg = lambda text, reply: SimpleNamespace(text=text, chat_id=OWNER, reply_to_message=SimpleNamespace(message_id=reply) if reply else None)
        for reply in (None, 1, 78):
            self.run_async(plugin.on_text(SimpleNamespace(message=msg("no", reply), effective_user=SimpleNamespace(id=OWNER)), None, self.reg))
        self.assertIsNone(self.data()["decisions"][0]["reason"])
        self.run_async(plugin.on_text(SimpleNamespace(message=msg("sin necesidades reales", 77), effective_user=SimpleNamespace(id=OWNER)), None, self.reg))
        self.assertEqual(self.data()["decisions"][0]["reason"], "sin necesidades reales")


class CliTest(unittest.TestCase):
    def run_cli(self, tmp, *args, stdin=None):
        env = dict(os.environ, SHIFT_SOCIAL_STATE_DIR=tmp, SHIFT_REEL_APPROVER_ID=str(OWNER))
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env=env, input=stdin)

    def test_propose_known_and_weights(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "c.json"
            f.write_text(json.dumps([cand(1), cand(2, url="http://bad")]))
            p = self.run_cli(tmp, "propose", "--file", str(f))
            self.assertEqual(p.returncode, 0, p.stderr)
            out = json.loads(p.stdout)
            self.assertEqual((out["accepted"], len(out["rejected"])), (1, 1))
            k = json.loads(self.run_cli(tmp, "known").stdout)
            self.assertEqual(k[0]["url"], "https://www.instagram.com/coop1/")
            self.assertEqual(k[0]["status"], "recommended")
            w = json.loads(self.run_cli(tmp, "weights").stdout)
            self.assertIn("topic", w)

    def test_bad_input_exits_nonzero_and_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "c.json"
            f.write_text("not json")
            p = self.run_cli(tmp, "propose", "--file", str(f))
            self.assertEqual(p.returncode, 1)
            self.assertFalse((Path(tmp) / "growth" / "registry.json").exists())


class SkillContractTest(unittest.TestCase):
    def test_the_skill_names_the_script_and_keeps_the_rules(self):
        t = (ROOT / "content-skills" / "shift-social-growth" / "SKILL.md").read_text()
        self.assertIn("shift-community-discovery.py", t)
        self.assertIn("propose", t)
        self.assertIn("saved", t)
        self.assertIn("never", t.lower())
        self.assertIn("Guardar", t)

    def test_the_skill_carries_the_research_quality_criteria(self):
        t = (ROOT / "content-skills" / "shift-social-growth" / "SKILL.md").read_text()
        for needle in ("## Research quality", "404", "official site", "last evidence", "confirmed", "uncertain",
                       "inactive", "contact", "user community", "strategic ally", "technology ally",
                       "research reference", "outreach", "indirect", "Related communities", "first learning",
                       "no weekly quota", "What we can learn from this community", "verified fact", "hypothesis",
                       "institutional activity", "technological activity", "historical background", "open questions"):
            self.assertIn(needle, t, needle)


if __name__ == "__main__":
    unittest.main()

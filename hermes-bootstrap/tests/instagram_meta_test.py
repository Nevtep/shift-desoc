"""Tests for the read-only Instagram adapter (SHI-372). A fake HTTP layer stands in for Meta: no network, no real token.

    python3 -m unittest hermes-bootstrap/tests/instagram_meta_test.py
"""
import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ig = load("ig", "shift-instagram-meta.py")
an = load("an", "shift-social-analytics.py")

TOKEN = "EAAB-SECRET-TOKEN-1234567890"
FIVE = ["instagram_basic", "instagram_content_publish", "instagram_manage_insights", "instagram_manage_comments",
        "instagram_manage_messages"]


class Fake:
    """Records every request and answers from a table keyed by path; a value that is an Exception is raised as an HTTP error."""

    def __init__(self, table):
        self.table, self.calls = table, []

    def __call__(self, method, url, params, headers):
        path = url.split("graph.facebook.com/", 1)[1].split("/", 1)[1] if "graph.facebook.com/" in url else url
        self.calls.append((method, path, dict(params), dict(headers)))
        answer = self.table.get(path)
        if callable(answer):
            answer = answer(params)
        if answer is None:
            return 404, {"error": {"message": f"no route {path}", "code": 100}}
        if isinstance(answer, tuple):
            return answer
        return 200, answer


def debug(scopes=FIVE, valid=True, expires=0, data_expires=1900000000, targets=("178414",), kind="SYSTEM_USER"):
    return {"data": {"app_id": "111", "type": kind, "application": "Mycelia for Shift", "is_valid": valid, "expires_at": expires,
                     "data_access_expires_at": data_expires, "scopes": list(scopes), "user_id": "999",
                     "granular_scopes": [{"scope": "instagram_basic", "target_ids": list(targets)}]}}


def meta(table, secret=True):
    fake = Fake(table)
    return ig.Meta(TOKEN, app_id="111" if secret else None, app_secret="shh" if secret else None, transport=fake), fake


class Safety(unittest.TestCase):
    def test_the_adapter_cannot_write(self):
        m, fake = meta({})
        with self.assertRaises(ig.MetaError):
            m.request("POST", "123/media", {})
        src = (SCRIPTS / "shift-instagram-meta.py").read_text()
        for word in ("media_publish", "/comments", "/messages", "replies"):
            self.assertNotIn(word, src, word)
        self.assertEqual(fake.calls, [])

    def test_it_refuses_to_run_without_the_token_and_says_which_variable(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("META_")}
        with tempfile.TemporaryDirectory() as d:
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                rc = ig.main(["check"], environ=dict(env, HERMES_HOME=d), transport=Fake({}))
        self.assertEqual(rc, 2)
        self.assertIn("META_ACCESS_TOKEN", err.getvalue())

    def test_the_token_goes_in_a_header_never_in_the_url_and_never_in_output(self):
        m, fake = meta({"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc"}})
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            ig.main(["check"], environ={"META_ACCESS_TOKEN": TOKEN, "META_APP_ID": "111", "META_APP_SECRET": "shh"},
                    transport=fake)
        self.assertNotIn(TOKEN, out.getvalue() + err.getvalue())
        self.assertNotIn("shh", out.getvalue() + err.getvalue())
        for _m, path, params, headers in fake.calls:
            # debug_token is the one documented call that takes the token as `input_token`; no other call may carry it
            if path != "debug_token":
                self.assertNotIn(TOKEN, json.dumps(params), path)
            self.assertNotIn("shh", json.dumps(params))
            self.assertTrue(headers["Authorization"].startswith("Bearer "))
        self.assertTrue(all(c[0] == "GET" for c in fake.calls))

    def test_an_error_message_from_meta_is_redacted(self):
        m, _ = meta({"x": (400, {"error": {"message": f"Invalid token {TOKEN}", "code": 190}})})
        with self.assertRaises(ig.MetaError) as cm:
            m.get("x")
        self.assertNotIn(TOKEN, str(cm.exception))
        self.assertEqual(cm.exception.code, 190)


class AppCredentials(unittest.TestCase):
    """The app credentials must be complete, well formed and those of the app that issued the token."""

    SECRET = "APP-SECRET-SENTINEL"

    def run_main(self, app, table=None):
        fake = Fake(table if table is not None else
                    {"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc"}})
        out, err = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = ig.main(["check"], environ={"META_ACCESS_TOKEN": TOKEN, "HERMES_HOME": d, **app}, transport=fake)
        return rc, out.getvalue() + err.getvalue(), fake

    def test_the_right_pair_passes_and_reports_the_app_of_the_token(self):
        rc, text, fake = self.run_main({"META_APP_ID": "111", "META_APP_SECRET": self.SECRET})
        self.assertEqual(rc, 0, text)
        self.assertEqual(json.loads(text)["app_id"], "111")
        self.assertEqual(fake.calls[0][3]["Authorization"], f"Bearer 111|{self.SECRET}")

    def test_a_token_of_another_app_is_named_and_fails(self):
        rc, text, _ = self.run_main({"META_APP_ID": "222", "META_APP_SECRET": self.SECRET})
        self.assertEqual(rc, 1)
        self.assertIn("the token was issued by app 111, not by META_APP_ID", text)

    def test_an_answer_that_does_not_name_the_app_does_not_pass(self):
        body = debug()
        del body["data"]["app_id"]
        rc, text, _ = self.run_main({"META_APP_ID": "111", "META_APP_SECRET": self.SECRET},
                                    {"debug_token": body, "178414": {"id": "178414", "username": "shiftdesoc"}})
        self.assertEqual(rc, 1)
        self.assertIn("Meta did not say which app issued the token", text)

    def test_a_value_that_cannot_be_a_header_is_refused_and_not_echoed(self):
        for name in ("META_ACCESS_TOKEN", "META_APP_SECRET"):
            for bad in ("SENTINEL\rX", "SENTINEL\nX", "SENTINEL X", "SENTINEL\u00e9"):
                rc, text, fake = self.run_main({"META_APP_ID": "111", "META_APP_SECRET": self.SECRET, name: bad})
                self.assertEqual(rc, 2, text)
                self.assertIn(f"{name} has a space, a line break or a character", text)
                self.assertNotIn("SENTINEL", text.replace(self.SECRET, ""))
                self.assertEqual(fake.calls, [])

    def test_half_a_pair_is_refused_without_calling_meta(self):
        for app, missing in (({"META_APP_ID": "111"}, "META_APP_SECRET"), ({"META_APP_SECRET": self.SECRET}, "META_APP_ID")):
            rc, text, fake = self.run_main(app)
            self.assertEqual(rc, 2, text)
            self.assertIn(f"{missing} is not set", text)
            self.assertEqual(fake.calls, [])
            self.assertNotIn(self.SECRET, text)

    def test_an_app_id_that_is_not_a_number_is_refused_and_not_echoed(self):
        rc, text, fake = self.run_main({"META_APP_ID": self.SECRET, "META_APP_SECRET": "111"})   # swapped by mistake
        self.assertEqual(rc, 2)
        self.assertIn("META_APP_ID must be the numeric App ID", text)
        self.assertNotIn(self.SECRET, text)
        self.assertEqual(fake.calls, [])

    def test_a_wrong_secret_error_never_prints_the_secret(self):
        table = {"debug_token": (400, {"error": {"message": f"Error validating 111|{self.SECRET} for {TOKEN}", "code": 190}})}
        rc, text, _ = self.run_main({"META_APP_ID": "111", "META_APP_SECRET": self.SECRET}, table)
        self.assertEqual(rc, 1)
        self.assertNotIn(self.SECRET, text)
        self.assertNotIn(TOKEN, text)


class Check(unittest.TestCase):
    def run_check(self, table, secret=True):
        m, fake = meta(table, secret)
        return ig.check(m), fake

    def test_a_good_token_reports_identity_scopes_expiry_and_the_account(self):
        r, _ = self.run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc"}})
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["type"], "SYSTEM_USER")
        self.assertEqual(r["application"], "Mycelia for Shift")
        self.assertEqual(r["missing_scopes"], [])
        self.assertEqual(r["expires"], "does not expire")
        self.assertEqual(r["account"], {"id": "178414", "username": "shiftdesoc"})
        self.assertIn("data_access_expires_at", r)

    def test_a_missing_scope_is_named_and_fails(self):
        r, _ = self.run_check({"debug_token": debug(scopes=FIVE[:3]), "178414": {"id": "178414", "username": "shiftdesoc"}})
        self.assertFalse(r["ok"])
        self.assertEqual(r["missing_scopes"], ["instagram_manage_comments", "instagram_manage_messages"])

    def test_an_invalid_or_expired_token_fails(self):
        r, _ = self.run_check({"debug_token": debug(valid=False, expires=1600000000)})
        self.assertFalse(r["ok"])
        self.assertIn("not valid", " ".join(r["problems"]))

    def test_an_expiry_date_is_reported_with_the_days_left(self):
        soon = int(__import__("time").time()) + 5 * 86400 + 3600
        r, _ = self.run_check({"debug_token": debug(expires=soon), "178414": {"id": "178414", "username": "shiftdesoc"}})
        self.assertEqual(r["days_left"], 5)

    def test_without_the_app_secret_the_token_inspects_itself_and_the_report_says_so(self):
        r, fake = self.run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc"}}, secret=False)
        self.assertEqual(r["debug_with"], "token itself")
        self.assertTrue(r["ok"])

    def test_no_account_reached_is_a_problem(self):
        r, _ = self.run_check({"debug_token": {"data": dict(debug()["data"], granular_scopes=[])}})
        self.assertFalse(r["ok"])
        self.assertIn("account", " ".join(r["problems"]))


class Insights(unittest.TestCase):
    def test_a_returned_zero_is_zero_and_a_metric_not_returned_is_null(self):
        data = {"data": [{"name": "reach", "values": [{"value": 0}]}, {"name": "likes", "values": [{"value": 7}]}]}
        m, _ = meta({"M1/insights": data})
        metrics, unavailable = ig.media_insights(m, "M1", "REELS")
        self.assertEqual(metrics["reach"], 0)
        self.assertIsNone(metrics["views"])
        self.assertEqual(metrics["likes"], 7)
        self.assertIn("views", unavailable)

    def test_total_value_shape_and_milliseconds_to_seconds(self):
        data = {"data": [{"name": "views", "total_value": {"value": 120}},
                         {"name": "ig_reels_avg_watch_time", "total_value": {"value": 4500}}]}
        m, _ = meta({"M1/insights": data})
        metrics, _ = ig.media_insights(m, "M1", "REELS")
        self.assertEqual(metrics["views"], 120)
        self.assertEqual(metrics["avg_watch_sec"], 4.5)

    def test_one_refused_metric_does_not_lose_the_others(self):
        def answer(params):
            names = params["metric"].split(",")
            if len(names) > 1:
                return 400, {"error": {"message": "metric not supported for this media", "code": 100}}
            if names[0] == "saved":
                return 400, {"error": {"message": "(#100) saved is not available", "code": 100}}
            return {"data": [{"name": names[0], "values": [{"value": 3}]}]}
        m, _ = meta({"M1/insights": answer})
        metrics, unavailable = ig.media_insights(m, "M1", "REELS")
        self.assertEqual(metrics["reach"], 3)
        self.assertIsNone(metrics["saves"])
        self.assertIn("saves", unavailable)

    def test_a_feed_post_asks_for_feed_metrics_not_reel_metrics(self):
        seen = []
        m, _ = meta({"M2/insights": lambda p: (seen.append(p["metric"]), {"data": [{"name": "reach", "values": [{"value": 1}]}]})[1]})
        ig.media_insights(m, "M2", "FEED")
        self.assertNotIn("ig_reels_avg_watch_time", seen[0])


class Media(unittest.TestCase):
    def test_media_listing_keeps_a_missing_feed_flag_as_null(self):
        data = {"data": [{"id": "M1", "permalink": "https://www.instagram.com/reel/AAA/", "media_product_type": "REELS",
                          "timestamp": "2026-12-22T22:00:00+0000", "caption": "hola"},
                         {"id": "M2", "permalink": "https://www.instagram.com/p/BBB/", "media_product_type": "FEED",
                          "timestamp": "2026-12-21T22:00:00+0000", "is_shared_to_feed": False}]}
        m, fake = meta({"178414/media": data})
        items = ig.list_media(m, "178414", limit=10)
        self.assertIsNone(items[0]["is_shared_to_feed"])
        self.assertFalse(items[1]["is_shared_to_feed"])
        self.assertEqual(fake.calls[0][2]["limit"], 10)


def fresh_store():
    s = an.new_store()
    an.add_post(s, {"id": "p1", "format": "reel", "series": "S1", "published_at": "2026-12-21T22:00:00+00:00",
                    "url": "https://www.instagram.com/reel/AAA/"})
    an.add_post(s, {"id": "p2", "format": "carousel", "series": "S2", "published_at": "2026-12-21T22:00:00+00:00",
                    "url": "https://www.instagram.com/p/NOPE/"})
    return s


class Track(unittest.TestCase):
    TABLE = {
        "178414/media": {"data": [{"id": "M1", "permalink": "https://www.instagram.com/reel/AAA/", "media_product_type": "REELS",
                                   "timestamp": "2026-12-21T22:00:00+0000"}]},
        "M1/insights": {"data": [{"name": "reach", "values": [{"value": 0}]}, {"name": "views", "values": [{"value": 12}]}]},
    }

    def test_only_due_windows_of_matched_posts_are_measured_and_the_rest_is_reported(self):
        s = fresh_store()
        m, _ = meta(dict(self.TABLE))
        report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(report["recorded"], [("p1", "24h")])
        self.assertEqual(report["unmatched"], [("p2", "24h")])
        snap = s["posts"]["p1"]["snapshots"]["24h"]
        self.assertEqual(snap["metrics"]["reach"], 0)
        self.assertIsNone(snap["metrics"]["likes"])
        self.assertEqual(snap["source"], "insights")
        self.assertIn("likes", snap["unavailable"])
        self.assertEqual(s["posts"]["p2"]["snapshots"], {})

    def test_a_taken_window_is_never_overwritten(self):
        s = fresh_store()
        an.record_snapshot(s, "p1", "24h", {"reach": 99}, source="manual", taken_at="2026-12-22T22:05:00+00:00")
        m, _ = meta(dict(self.TABLE))
        ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(s["posts"]["p1"]["snapshots"]["24h"]["metrics"]["reach"], 99)

    def test_nothing_is_requested_when_nothing_is_due(self):
        s = fresh_store()
        m, fake = meta(dict(self.TABLE))
        report = ig.track(m, s, "178414", "2026-12-21T23:00:00+00:00")
        self.assertEqual(report["recorded"], [])
        self.assertEqual(fake.calls, [])

    def test_a_failed_request_records_nothing(self):
        s = fresh_store()
        m, _ = meta({"178414/media": (500, {"error": {"message": "boom", "code": 2}})})
        report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(report["recorded"], [])
        self.assertTrue(report["errors"])
        self.assertEqual(s["posts"]["p1"]["snapshots"], {})

    def test_the_thirty_day_window_exists(self):
        s = fresh_store()
        self.assertIn(("p1", "30d"), an.due_snapshots(s, "2027-01-21T23:00:00+00:00"))
        self.assertNotIn(("p1", "30d"), an.due_snapshots(s, "2027-01-10T23:00:00+00:00"))
        an.record_snapshot(s, "p1", "7d", {"reach": 5})
        an.record_snapshot(s, "p1", "30d", {"reach": 9})
        self.assertEqual(an._best_snapshot(s["posts"]["p1"])["reach"], 9)

    def test_the_store_keeps_the_unavailable_list_and_still_rejects_unknown_metrics(self):
        s = fresh_store()
        self.assertTrue(an.try_snapshot(s, "p1", "24h", {"reach": 1}, unavailable=["views"]))
        self.assertEqual(s["posts"]["p1"]["snapshots"]["24h"]["unavailable"], ["views"])
        self.assertFalse(an.try_snapshot(s, "p1", "72h", {"bogus": 1}))


class AuditFindings(unittest.TestCase):
    def test_a_transient_error_never_becomes_a_snapshot(self):
        for status, code in ((429, 4), (500, 2), (0, None), (401, 190), (400, 17)):
            s = fresh_store()
            table = dict(Track.TABLE)
            table["M1/insights"] = (status, {"error": {"message": "slow down", "code": code}})
            m, _ = meta(table)
            report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
            self.assertEqual(report["recorded"], [], (status, code))
            self.assertEqual(s["posts"]["p1"]["snapshots"], {}, (status, code))
            self.assertTrue(report["errors"], (status, code))
            self.assertIn(("p1", "24h"), an.due_snapshots(s, "2026-12-22T23:00:00+00:00"), "the window stays due")

    def test_a_metric_refusal_is_still_recorded_as_unavailable(self):
        def answer(params):
            if "," in params["metric"] or params["metric"] == "saved":
                return 400, {"error": {"message": "metric not supported", "code": 100}}
            return {"data": [{"name": params["metric"], "values": [{"value": 1}]}]}
        s = fresh_store()
        table = dict(Track.TABLE)
        table["M1/insights"] = answer
        m, _ = meta(table)
        report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(report["recorded"], [("p1", "24h")])
        self.assertIn("saves", s["posts"]["p1"]["snapshots"]["24h"]["unavailable"])

    def test_an_error_midway_through_the_single_metric_fallback_aborts_too(self):
        def answer(params):
            if "," in params["metric"]:
                return 400, {"error": {"message": "metric not supported", "code": 100}}
            if params["metric"] == "likes":
                return 429, {"error": {"message": "rate limit", "code": 4}}
            return {"data": [{"name": params["metric"], "values": [{"value": 1}]}]}
        m, _ = meta({"M1/insights": answer})
        with self.assertRaises(ig.MetaError):
            ig.media_insights(m, "M1", "REELS")

    def test_a_redirect_is_not_followed_so_the_header_cannot_leave_graph(self):
        import urllib.request
        handler = ig.NoRedirect()
        req = urllib.request.Request("https://graph.facebook.com/x", headers={"Authorization": "Bearer t"})
        self.assertIsNone(handler.redirect_request(req, None, 302, "Found", {}, "https://evil.example/y"))

    def test_the_url_encoded_token_is_redacted_too(self):
        tok = "EAAGsecretTOKEN123+/="
        m = ig.Meta(tok)
        out = m._redact("bad request ?input_token=EAAGsecretTOKEN123%2B%2F%3D and x")
        self.assertNotIn("EAAGsecretTOKEN123", out)
        self.assertNotIn("EAAGsecretTOKEN123%2B", out)

    def test_an_export_prefix_in_the_env_file_is_accepted(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / ".env").write_text('# c\r\nexport META_ACCESS_TOKEN="abc"\r\nMETA_APP_ID=1\r\n')
            env = ig._env_file(d)
        self.assertEqual(env["META_ACCESS_TOKEN"], "abc")
        self.assertEqual(env["META_APP_ID"], "1")

    def test_the_app_credentials_are_read_from_their_own_file_and_win_over_env(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / ".env").write_text("META_ACCESS_TOKEN=abc\nMETA_APP_ID=1\n")
            (Path(d) / ".meta-app.env").write_text("META_APP_ID=2\nMETA_APP_SECRET=s\nMETA_ACCESS_TOKEN=ignored\n")
            env = ig._settings({"HERMES_HOME": d})
        self.assertEqual((env["META_ACCESS_TOKEN"], env["META_APP_ID"], env["META_APP_SECRET"]), ("abc", "2", "s"))

    def test_without_the_app_file_the_token_file_still_works(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / ".env").write_text("META_ACCESS_TOKEN=abc\n")
            env = ig._settings({"HERMES_HOME": d})
        self.assertEqual(env["META_ACCESS_TOKEN"], "abc")
        self.assertNotIn("META_APP_SECRET", env)

    def test_scopes_come_from_granular_scopes_when_the_scopes_field_is_absent(self):
        body = debug()
        del body["data"]["scopes"]
        body["data"]["granular_scopes"] = [{"scope": s, "target_ids": ["178414"]} for s in FIVE]
        m, _ = meta({"debug_token": body, "178414": {"id": "178414", "username": "shiftdesoc"}})
        r = ig.check(m)
        self.assertEqual(r["missing_scopes"], [])
        self.assertTrue(r["ok"], r)

    def test_the_30d_window_is_in_the_skill_the_cron_reads(self):
        text = (wt_root() / "content-skills" / "shift-social-analytics" / "SKILL.md").read_text()
        self.assertIn("30 d", text)
        self.assertNotIn("24 h, 72 h and 7 days after", text)

    def test_the_install_steps_use_the_existing_secrets_mechanism_only(self):
        doc = (wt_root().parent / "docs" / "instagram-meta.md").read_text()
        self.assertIn("put-secrets.sh", doc)
        self.assertNotIn(">> /opt/data/.env", doc)


def wt_root():
    return Path(__file__).resolve().parent.parent


class NothingReturned(unittest.TestCase):
    def refused_everything(self):
        err = {"error": {"message": "(#100) Media posted before business account conversion", "code": 100, "error_subcode": 2108006}}
        table = dict(Track.TABLE)
        table["M1/insights"] = (400, err)
        return table

    def test_a_window_where_meta_returned_no_metric_at_all_is_not_recorded(self):
        s = fresh_store()
        m, _ = meta(self.refused_everything())
        report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(report["recorded"], [])
        self.assertTrue(report["errors"])
        self.assertEqual(s["posts"]["p1"]["snapshots"], {})
        self.assertIn(("p1", "24h"), an.due_snapshots(s, "2026-12-22T23:00:00+00:00"))

    def test_main_track_exits_1_when_nothing_could_be_recorded_for_a_due_post(self):
        with tempfile.TemporaryDirectory() as d:
            store = Path(d) / "store.json"
            an.save_store(fresh_store(), str(store))
            env = {"META_ACCESS_TOKEN": TOKEN, "SHIFT_ANALYTICS_STORE": str(store), "HERMES_HOME": d, "SHIFT_ANALYTICS_TEST_CLOCK": "1"}
            table = self.refused_everything()
            table["debug_token"] = debug()
            table["178414"] = {"id": "178414", "username": "shiftdesoc"}
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                rc = ig.main(["track", "--now", "2026-12-22T23:00:00+00:00"], environ=env, transport=Fake(table))
            self.assertEqual(rc, 1)

    def test_one_returned_metric_is_enough_to_record_and_the_rest_stay_null(self):
        def answer(params):
            if params["metric"] == "views":
                return {"data": [{"name": "views", "values": [{"value": 4}]}]}
            return 400, {"error": {"message": "metric not supported", "code": 100}}
        s = fresh_store()
        table = dict(Track.TABLE)
        table["M1/insights"] = answer
        m, _ = meta(table)
        report = ig.track(m, s, "178414", "2026-12-22T23:00:00+00:00")
        self.assertEqual(report["recorded"], [("p1", "24h")])
        self.assertEqual(s["posts"]["p1"]["snapshots"]["24h"]["metrics"]["views"], 4)
        self.assertIsNone(s["posts"]["p1"]["snapshots"]["24h"]["metrics"]["reach"])

    def test_the_refusal_rule_has_no_dead_clause(self):
        self.assertFalse(hasattr(ig, "TRANSIENT_CODES"))


def run_main(cmd_args, table, store_dir, token_data=None, store=None, extra_env=None):
    env = {"META_ACCESS_TOKEN": TOKEN, "HERMES_HOME": store_dir, "SHIFT_ANALYTICS_STORE": str(Path(store_dir) / "store.json"),
           "SHIFT_ANALYTICS_TEST_CLOCK": "1", **(extra_env or {})}
    an.save_store(store if store is not None else fresh_store(), env["SHIFT_ANALYTICS_STORE"])
    fake = Fake(table)
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        rc = ig.main(cmd_args, environ=env, transport=fake)
    return rc, out.getvalue(), err.getvalue(), fake


def good_table(**over):
    table = {"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc"},
             "178414/media": Track.TABLE["178414/media"], "M1/insights": Track.TABLE["M1/insights"]}
    table.update(over)
    return table


class Identity(unittest.TestCase):
    def test_the_account_must_be_shiftdesoc(self):
        r, _ = Check().run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "someone_else"}})
        self.assertFalse(r["ok"])
        self.assertIsNone(r["account"])
        self.assertIn("shiftdesoc", " ".join(r["problems"]))

    def test_two_reachable_accounts_are_ambiguous_and_neither_is_picked(self):
        table = {"debug_token": debug(targets=("111", "178414")), "111": {"id": "111", "username": "other"},
                 "178414": {"id": "178414", "username": "shiftdesoc"}}
        r, fake = Check().run_check(table)
        self.assertFalse(r["ok"])
        self.assertIsNone(r["account"])
        self.assertIn("ambiguous", " ".join(r["problems"]))
        self.assertEqual([c for c in fake.calls if c[1] in ("111", "178414")], [], "no account read when ambiguous")

    def test_the_same_account_listed_twice_is_not_ambiguous(self):
        table = {"debug_token": debug(targets=("178414", "178414")), "178414": {"id": "178414", "username": "shiftdesoc"}}
        r, _ = Check().run_check(table)
        self.assertTrue(r["ok"], r)

    def test_the_id_returned_must_be_the_id_asked(self):
        r, _ = Check().run_check({"debug_token": debug(), "178414": {"id": "999", "username": "shiftdesoc"}})
        self.assertFalse(r["ok"])
        self.assertIsNone(r["account"])

    def test_the_username_comparison_ignores_case_but_not_extra_characters(self):
        r, _ = Check().run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "ShiftDesoc"}})
        self.assertTrue(r["ok"], r)
        r, _ = Check().run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "shiftdesoc2"}})
        self.assertFalse(r["ok"])


ASSIGNED = "me/assigned_instagram_accounts"
ACCOUNT = {"id": "178414", "username": "shiftdesoc"}


def omitted(**kw):
    """What Meta answers when a scope covers every shared asset: the granular entry carries no `target_ids`."""
    body = debug(**kw)
    body["data"]["granular_scopes"] = [{"scope": s} for s in body["data"]["scopes"]]
    return body


def assigned(*ids, **extra):
    return {"data": [{"id": i} for i in ids], **extra}


class OmittedTargets(unittest.TestCase):
    """The real answer for the Shift token (2026-12-22): scopes granted, no `target_ids`."""

    def run_check(self, listing, **table):
        return Check().run_check({"debug_token": omitted(), ASSIGNED: listing, "178414": ACCOUNT, **table})

    def assert_no_account(self, r, word):
        self.assertFalse(r["ok"], r)
        self.assertIsNone(r["account"])
        self.assertIn(word, " ".join(r["problems"]))

    def test_the_single_assigned_account_is_found_and_validated(self):
        r, fake = self.run_check(assigned("178414", paging={"cursors": {"before": "x", "after": "y"}}))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["account"], ACCOUNT)
        self.assertEqual((r["account_source"], r["reachable_accounts"]), ("assigned_instagram_accounts", 1))
        call = [c for c in fake.calls if c[1] == ASSIGNED][0]
        self.assertEqual(call[0], "GET")
        self.assertEqual(call[3]["Authorization"], f"Bearer {TOKEN}", "asked with the token itself, not with the app token")

    def test_when_meta_names_the_account_the_assigned_list_is_not_asked(self):
        r, fake = Check().run_check({"debug_token": debug(), ASSIGNED: assigned("111"), "178414": ACCOUNT})
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["account_source"], "granular_scopes")
        self.assertNotIn(ASSIGNED, [c[1] for c in fake.calls])

    def test_a_null_target_list_counts_as_omitted(self):
        body = omitted()
        for g in body["data"]["granular_scopes"]:
            g["target_ids"] = None
        r, _ = self.run_check(assigned("178414"), debug_token=body)
        self.assertTrue(r["ok"], r)

    def test_an_explicitly_empty_target_list_is_no_account_and_is_not_worked_around(self):
        r, fake = self.run_check(assigned("178414"), debug_token=debug(targets=()))
        self.assert_no_account(r, "no Instagram account")
        self.assertNotIn(ASSIGNED, [c[1] for c in fake.calls])

    def test_no_assigned_account_fails(self):
        r, _ = self.run_check(assigned())
        self.assert_no_account(r, "no Instagram account")

    def test_two_assigned_accounts_are_ambiguous_and_neither_is_picked(self):
        r, fake = self.run_check(assigned("178414", "111"))
        self.assert_no_account(r, "ambiguous")
        self.assertNotIn("178414", [c[1] for c in fake.calls])

    def test_the_wrong_assigned_account_fails(self):
        r, _ = self.run_check(assigned("178414"), **{"178414": {"id": "178414", "username": "someone_else"}})
        self.assert_no_account(r, "wrong account")

    def test_an_assigned_account_that_does_not_exist_fails(self):
        r, _ = self.run_check(assigned("178414"), **{"178414": (400, {"error": {"message": "Object does not exist", "code": 100}})})
        self.assert_no_account(r, "could not be read")

    def test_the_id_read_back_must_be_the_assigned_one(self):
        r, _ = self.run_check(assigned("178414"), **{"178414": {"id": "999", "username": "shiftdesoc"}})
        self.assert_no_account(r, "not the one the token reaches")

    def test_a_list_with_more_pages_is_not_trusted_as_a_single_account(self):
        r, _ = self.run_check(assigned("178414", paging={"next": "https://graph.facebook.com/next"}))
        self.assert_no_account(r, "incomplete")

    def test_odd_paging_values_never_cause_a_traceback(self):
        r, _ = self.run_check(assigned("178414", paging=None))
        self.assertTrue(r["ok"], r)
        for odd in ("x", ["x"]):
            r, _ = self.run_check(assigned("178414", paging=odd))
            self.assert_no_account(r, "assigned accounts")

    def test_ids_listed_only_under_another_scope_do_not_count(self):
        body = omitted()
        body["data"]["granular_scopes"] = [{"scope": "instagram_basic"}, {"scope": "instagram_manage_insights", "target_ids": ["111"]}]
        r, _ = self.run_check(assigned("178414"), debug_token=body)
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["account_source"], "assigned_instagram_accounts")

    def test_two_basic_entries_are_joined_so_two_accounts_stay_ambiguous(self):
        body = omitted()
        body["data"]["granular_scopes"] = [{"scope": "instagram_basic", "target_ids": [t]} for t in ("178414", "111")]
        r, _ = self.run_check(assigned("178414"), debug_token=body)
        self.assert_no_account(r, "ambiguous")

    def test_the_same_id_as_text_and_as_number_is_one_account(self):
        r, _ = Check().run_check({"debug_token": debug(targets=("178414", 178414)), "178414": ACCOUNT})
        self.assertTrue(r["ok"], r)

    def test_a_malformed_list_fails_without_a_traceback(self):
        for bad in ({}, {"data": None}, {"data": [{}]}, {"data": [{"username": "shiftdesoc"}]}, {"data": ["178414"]}, {"data": {"id": "178414"}}):
            r, _ = self.run_check(bad)
            self.assert_no_account(r, "assigned accounts")

    def test_an_error_reading_the_list_fails_and_is_redacted(self):
        r, _ = self.run_check((500, {"error": {"message": f"boom {TOKEN}", "code": 2}}))
        self.assert_no_account(r, "assigned accounts could not be read")
        self.assertIsNone(r["reachable_accounts"], "unknown, not zero")
        self.assertNotIn(TOKEN, json.dumps(r))

    def test_the_list_is_only_asked_for_a_valid_token_with_the_basic_scope(self):
        for body in (omitted(valid=False), omitted(scopes=FIVE[1:])):
            r, fake = self.run_check(assigned("178414"), debug_token=body)
            self.assertFalse(r["ok"])
            self.assertNotIn(ASSIGNED, [c[1] for c in fake.calls])

    def test_the_other_checks_still_apply(self):
        for body, word in ((omitted(expires=1600000000), "token has expired"), (omitted(data_expires=1600000000), "data access"),
                           (omitted(scopes=FIVE[:3]), "missing scopes")):
            r, _ = self.run_check(assigned("178414"), debug_token=body)
            self.assertFalse(r["ok"])
            self.assertIn(word, " ".join(r["problems"]))

    def test_every_operation_runs_or_is_refused_with_the_assigned_list(self):
        ops = OperationsRespectCheck()
        for args in (["media"], ["insights", "M1"], ["track", "--now", "2026-12-22T23:00:00+00:00"]):
            rc, out, err, _ = ops.run_cmd(args, good_table(**{"debug_token": omitted(), ASSIGNED: assigned("178414")}))
            self.assertEqual(rc, 0, (args, out, err))
            for listing, word in ((assigned(), "no Instagram account"), (assigned("178414", "111"), "ambiguous")):
                ops.assert_refused(args, good_table(**{"debug_token": omitted(), ASSIGNED: listing}), word)


class OperationsRespectCheck(unittest.TestCase):
    def run_cmd(self, args, table):
        with tempfile.TemporaryDirectory() as d:
            return run_main(args, table, d)

    def assert_refused(self, args, table, word):
        rc, out, err, fake = self.run_cmd(args, table)
        self.assertEqual(rc, 1, (out, err))
        self.assertIn(word, err)
        paths = [c[1] for c in fake.calls]
        self.assertNotIn("178414/media", paths)
        self.assertFalse([p for p in paths if p.endswith("/insights")])

    def test_each_operation_runs_when_check_passes(self):
        for args in (["media"], ["insights", "M1"], ["track", "--now", "2026-12-22T23:00:00+00:00"]):
            rc, out, err, _ = self.run_cmd(args, good_table())
            self.assertEqual(rc, 0, (args, out, err))

    def test_an_invalid_token_stops_every_operation(self):
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, good_table(debug_token=debug(valid=False)), "not valid")

    def test_an_expired_token_stops_every_operation(self):
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, good_table(debug_token=debug(expires=1600000000)), "expired")

    def test_expired_data_access_stops_every_operation(self):
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, good_table(debug_token=debug(data_expires=1600000000)), "data access")

    def test_the_wrong_account_stops_every_operation(self):
        wrong = {"178414": {"id": "178414", "username": "someone_else"}}
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, good_table(**wrong), "shiftdesoc")

    def test_an_ambiguous_token_stops_every_operation(self):
        two = {"debug_token": debug(targets=("111", "178414"))}
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, good_table(**two), "ambiguous")

    def test_insights_and_track_need_the_insights_scope_but_media_does_not(self):
        no_ins = good_table(debug_token=debug(scopes=["instagram_basic"]))
        self.assert_refused(["insights", "M1"], no_ins, "instagram_manage_insights")
        self.assert_refused(["track"], no_ins, "instagram_manage_insights")
        rc, _, err, _ = self.run_cmd(["media"], no_ins)
        self.assertEqual(rc, 0, err)

    def test_every_operation_needs_the_basic_scope(self):
        no_basic = good_table(debug_token=debug(scopes=["instagram_manage_insights"]))
        for args in (["media"], ["insights", "M1"], ["track"]):
            self.assert_refused(args, no_basic, "instagram_basic")

    def test_a_refused_track_leaves_the_store_untouched(self):
        with tempfile.TemporaryDirectory() as d:
            before = None
            rc, _, _, _ = run_main(["track", "--now", "2026-12-22T23:00:00+00:00"], good_table(debug_token=debug(valid=False)), d)
            after = an.load_store(str(Path(d) / "store.json"))
            self.assertEqual(rc, 1)
            self.assertEqual(after["posts"]["p1"]["snapshots"], {})

    def test_check_itself_still_requires_all_five_scopes(self):
        r, _ = Check().run_check({"debug_token": debug(scopes=["instagram_basic"]), "178414": {"id": "178414", "username": "shiftdesoc"}})
        self.assertFalse(r["ok"])

    def test_the_account_used_is_the_validated_one_and_the_source_never_indexes_targets(self):
        src = (SCRIPTS / "shift-instagram-meta.py").read_text()
        self.assertNotIn("targets[0]", src)


# --- SHI-384: the measurement run reads Instagram only from the adapter -------------------------------------------------

def caption_store(**over):
    s = an.new_store()
    post = {"id": "e1:instagram", "format": "carousel", "series": "Cripto sin miedo", "topic": "Lección 2: la frase de recuperación",
            "caption_start": "Cripto sin miedo, lección 2.", "published_at": "2026-12-22T12:23:35Z"}
    post.update(over)
    an.add_post(s, post)
    an.add_post(s, {"id": "e1:x", "format": "x_image", "series": "Cripto sin miedo", "published_at": "2026-12-22T12:23:35Z"})
    return s


def media_row(mid, caption, ts, link=None):
    return {"id": mid, "permalink": link or f"https://www.instagram.com/p/{mid}/", "media_product_type": "FEED", "timestamp": ts,
            "caption": caption}


def caption_table(rows):
    return {"178414/media": {"data": rows},
            "M9/insights": {"data": [{"name": "reach", "values": [{"value": 40}]}, {"name": "views", "values": [{"value": 90}]}]}}


REAL = media_row("M9", "Cripto sin miedo, lección 2. Al crear una billetera...", "2026-12-22T12:24:22+0000")
OTHER_DAY = media_row("M8", "Paso a paso, capítulo 3 de la cooperativa", "2026-12-21T12:22:51+0000")


class MatchWithoutPermalink(unittest.TestCase):
    NOW = "2026-12-23T13:00:00+00:00"

    def run_track(self, s, rows, now=None):
        m, fake = meta(caption_table(rows))
        return ig.track(m, s, "178414", now or self.NOW), fake

    def test_a_post_without_url_is_matched_by_the_start_of_the_caption_and_gets_permalink_and_real_time(self):
        s = caption_store()
        report, _ = self.run_track(s, [OTHER_DAY, REAL])
        self.assertEqual(report["recorded"], [("e1:instagram", "24h")])
        self.assertEqual(report["unmatched"], [])
        post = s["posts"]["e1:instagram"]
        self.assertEqual(post["url"], "https://www.instagram.com/p/M9/")
        self.assertEqual(an.parse(post["published_at"]), an.parse("2026-12-22T12:24:22+00:00"))
        self.assertEqual(post["snapshots"]["24h"]["metrics"]["reach"], 40)

    def test_two_media_that_match_stay_unmatched_and_nothing_is_stored(self):
        s = caption_store()
        twin = media_row("M10", "Cripto sin miedo, lección 2. Otra", "2026-12-22T12:30:00+0000")
        report, fake = self.run_track(s, [REAL, twin])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertEqual(report["recorded"], [])
        self.assertIsNone(s["posts"]["e1:instagram"]["url"])
        self.assertEqual(s["posts"]["e1:instagram"]["published_at"], "2026-12-22T12:23:35Z")
        self.assertFalse([c for c in fake.calls if "insights" in c[1]])

    def test_a_caption_match_outside_six_hours_is_not_a_match(self):
        s = caption_store()
        far = media_row("M9", "Cripto sin miedo, lección 2. Al crear", "2026-12-22T19:00:00+0000")
        report, _ = self.run_track(s, [far])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertIsNone(s["posts"]["e1:instagram"]["url"])

    def test_no_caption_match_stays_unmatched(self):
        s = caption_store()
        report, _ = self.run_track(s, [OTHER_DAY])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])

    def test_case_accents_and_punctuation_do_not_break_the_match_but_only_forty_characters_count(self):
        s = caption_store(caption_start="CRIPTO sin miedo — Lección 2")
        report, _ = self.run_track(s, [REAL])
        self.assertEqual(report["recorded"], [("e1:instagram", "24h")])
        long_start = "Cripto sin miedo, lección 2. Al crear una billetera y algo que el caption no dice"
        s2 = caption_store(caption_start=long_start)
        report2, _ = self.run_track(s2, [media_row("M9", long_start[:60] + " distinto", "2026-12-22T12:24:22+0000")])
        self.assertEqual(report2["recorded"], [("e1:instagram", "24h")])

    def test_without_caption_start_a_post_is_never_matched_even_when_the_series_would_fit(self):
        s = caption_store(caption_start=None)
        report, _ = self.run_track(s, [REAL])
        self.assertEqual(report["recorded"], [])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertEqual(report["reasons"]["e1:instagram"], "sin caption_start")
        self.assertIsNone(s["posts"]["e1:instagram"]["url"])
        self.assertEqual(s["posts"]["e1:instagram"]["published_at"], "2026-12-22T12:23:35Z")

    def test_audit_scenario_post_without_media_does_not_take_the_media_of_another_post_of_the_series(self):
        s = caption_store(caption_start=None)
        an.add_post(s, {"id": "b:instagram", "format": "carousel", "series": "Cripto sin miedo", "caption_start": "Cripto sin miedo, lección 3.",
                        "published_at": "2026-12-22T14:00:00Z"})
        m_b = media_row("M_B", "Cripto sin miedo, lección 3. Otra cosa", "2026-12-22T14:00:40+0000")
        m, _ = meta({"178414/media": {"data": [m_b]}, "M_B/insights": caption_table([])["M9/insights"]})
        report = ig.track(m, s, "178414", "2026-12-23T15:00:00+00:00")
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertEqual(report["recorded"], [("b:instagram", "24h")])
        a, b = s["posts"]["e1:instagram"], s["posts"]["b:instagram"]
        self.assertIsNone(a["url"])
        self.assertEqual(a["published_at"], "2026-12-22T12:23:35Z")
        self.assertEqual(a["snapshots"], {})
        self.assertEqual(b["url"], "https://www.instagram.com/p/M_B/")

    def test_one_media_that_is_the_candidate_of_two_posts_binds_to_neither(self):
        s = caption_store()
        an.add_post(s, {"id": "dup:instagram", "format": "carousel", "series": "Cripto sin miedo", "caption_start": "Cripto sin miedo, lección 2",
                        "published_at": "2026-12-22T12:30:00Z"})
        report, fake = self.run_track(s, [REAL])
        self.assertEqual(report["recorded"], [])
        self.assertEqual(sorted(p for p, _ in report["unmatched"]), ["dup:instagram", "e1:instagram"])
        self.assertIsNone(s["posts"]["e1:instagram"]["url"])
        self.assertIsNone(s["posts"]["dup:instagram"]["url"])
        self.assertFalse([c for c in fake.calls if "insights" in c[1]])

    def test_a_post_with_two_candidate_media_binds_none_and_leaves_the_other_post_free(self):
        s = caption_store()
        an.add_post(s, {"id": "o:instagram", "format": "carousel", "series": "Cripto sin miedo", "caption_start": "Cripto sin miedo, lección 3",
                        "published_at": "2026-12-22T12:40:00Z"})
        twin = media_row("M10", "Cripto sin miedo, lección 2. Otra", "2026-12-22T12:30:00+0000")
        other = media_row("M11", "Cripto sin miedo, lección 3. Hola", "2026-12-22T12:41:00+0000")
        m, _ = meta({"178414/media": {"data": [REAL, twin, other]}, "M11/insights": caption_table([])["M9/insights"]})
        report = ig.track(m, s, "178414", "2026-12-23T13:00:00+00:00")
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertEqual(report["recorded"], [("o:instagram", "24h")])

    def test_format_must_agree_with_the_media(self):
        feed_reel = media_row("M9", "Cripto sin miedo, lección 2. Al crear", "2026-12-22T12:24:22+0000")
        feed_reel["media_product_type"] = "REELS"
        report, _ = self.run_track(caption_store(), [feed_reel])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertIn("formato", report["reasons"]["e1:instagram"])
        reel_post = caption_store(format="reel")
        report, _ = self.run_track(reel_post, [REAL])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        video = dict(REAL, media_type="VIDEO")
        report, _ = self.run_track(caption_store(), [video])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        for kind in ("CAROUSEL_ALBUM", "IMAGE"):
            report, _ = self.run_track(caption_store(), [dict(REAL, media_type=kind)])
            self.assertEqual(report["recorded"], [("e1:instagram", "24h")], kind)
        reel_ok = dict(REAL, media_product_type="REELS", media_type="VIDEO")
        report, _ = self.run_track(caption_store(format="reel"), [reel_ok])
        self.assertEqual(report["recorded"], [("e1:instagram", "24h")])

    def test_unknown_format_skips_the_format_check(self):
        s = caption_store(format=None)
        report, _ = self.run_track(s, [dict(REAL, media_product_type="REELS")])
        self.assertEqual(report["recorded"], [("e1:instagram", "24h")])

    def test_a_caption_start_shorter_than_twelve_characters_is_ignored_with_a_reason(self):
        s = caption_store(caption_start="Cripto sin!")
        report, _ = self.run_track(s, [REAL])
        self.assertEqual(report["recorded"], [])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertIn("demasiado corto", report["reasons"]["e1:instagram"])

    def test_the_original_published_at_is_kept_once_as_scheduled_at(self):
        s = caption_store()
        self.run_track(s, [REAL])
        post = s["posts"]["e1:instagram"]
        self.assertEqual(post["scheduled_at"], "2026-12-22T12:23:35Z")
        self.assertNotEqual(post["published_at"], "2026-12-22T12:23:35Z")
        s2 = caption_store()
        s2["posts"]["e1:instagram"]["scheduled_at"] = "2026-12-22T12:00:00Z"
        self.run_track(s2, [REAL])
        self.assertEqual(s2["posts"]["e1:instagram"]["scheduled_at"], "2026-12-22T12:00:00Z")

    def test_a_post_with_an_url_is_never_matched_by_caption(self):
        s = caption_store(url="https://www.instagram.com/p/OTHER/")
        report, _ = self.run_track(s, [REAL])
        self.assertEqual(report["unmatched"], [("e1:instagram", "24h")])
        self.assertEqual(s["posts"]["e1:instagram"]["url"], "https://www.instagram.com/p/OTHER/")

    def test_x_windows_are_never_read_from_instagram(self):
        s = caption_store()
        report, _ = self.run_track(s, [REAL])
        self.assertNotIn(("e1:x", "24h"), report["recorded"] + report["unmatched"])
        self.assertEqual(s["posts"]["e1:x"]["snapshots"], {})
        self.assertIsNone(s["posts"]["e1:x"]["url"])

    def test_if_the_real_time_moves_the_window_past_now_nothing_is_read_yet(self):
        s = caption_store()
        report, fake = self.run_track(s, [REAL], now="2026-12-23T12:24:00+00:00")
        self.assertEqual(report["recorded"], [])
        self.assertEqual(report["unmatched"], [])
        self.assertEqual(report["not_yet"], [("e1:instagram", "24h")])
        self.assertFalse([c for c in fake.calls if "insights" in c[1]])

    def test_the_store_field_is_optional_and_kept(self):
        s = caption_store()
        self.assertEqual(s["posts"]["e1:instagram"]["caption_start"], "Cripto sin miedo, lección 2.")
        self.assertIsNone(s["posts"]["e1:x"]["caption_start"])

    def test_a_permalink_claimed_with_a_query_string_is_not_bound_again(self):
        for suffix in ("?utm=1", "?igsh=abc", "#frag"):
            s = caption_store()
            an.add_post(s, {"id": "c:instagram", "format": "carousel", "series": "Otra", "published_at": "2026-12-22T12:24:00Z",
                            "url": f"https://www.instagram.com/p/M9/{suffix}"})
            report, _ = self.run_track(s, [REAL], now="2026-12-23T13:00:00+00:00")
            self.assertIsNone(s["posts"]["e1:instagram"].get("url"), suffix)

    def test_a_post_stored_with_a_query_string_url_is_still_read(self):
        s = caption_store(url="https://www.instagram.com/p/M9/?utm=1")
        report, _ = self.run_track(s, [REAL], now="2026-12-23T13:00:00+00:00")
        self.assertIn(("e1:instagram", "24h"), report["recorded"])


class LateReads(unittest.TestCase):
    def test_taken_at_is_the_real_read_time_and_an_on_time_read_is_not_late(self):
        s = caption_store()
        now = "2026-12-23T13:00:00+00:00"
        m, _ = meta(caption_table([REAL]))
        ig.track(m, s, "178414", now)
        snap = s["posts"]["e1:instagram"]["snapshots"]["24h"]
        self.assertEqual(snap["taken_at"], now)
        self.assertFalse(snap["late"])
        self.assertEqual(an.parse(snap["window_ends_at"]), an.parse("2026-12-23T12:24:22+00:00"))

    def test_a_read_days_after_the_window_is_marked_late(self):
        s = caption_store()
        m, _ = meta(caption_table([REAL]))
        ig.track(m, s, "178414", "2026-12-26T10:00:00+00:00")
        snap = s["posts"]["e1:instagram"]["snapshots"]["24h"]
        self.assertTrue(snap["late"])
        self.assertEqual(snap["taken_at"], "2026-12-26T10:00:00+00:00")

    def test_main_uses_the_real_clock_for_taken_at(self):
        with tempfile.TemporaryDirectory() as d:
            env = {"META_ACCESS_TOKEN": TOKEN, "HERMES_HOME": d, "SHIFT_ANALYTICS_STORE": str(Path(d) / "store.json")}
            an.save_store(caption_store(published_at="2026-12-01T12:00:00Z"), env["SHIFT_ANALYTICS_STORE"])
            table = good_table(**{"178414/media": {"data": [dict(REAL, timestamp="2026-12-01T12:00:30+0000")]}, "M9/insights": caption_table([])["M9/insights"]})
            with contextlib.redirect_stdout(io.StringIO()):
                rc = ig.main(["track"], environ=env, transport=Fake(table))
            self.assertEqual(rc, 0)
            snap = an.load_store(env["SHIFT_ANALYTICS_STORE"])["posts"]["e1:instagram"]["snapshots"]["24h"]
            self.assertTrue(snap["late"])
            self.assertGreater(an.parse(snap["taken_at"]), an.parse("2026-12-23T00:00:00+00:00"))

    def test_the_adapter_source_still_has_no_write_vocabulary(self):
        src = (SCRIPTS / "shift-instagram-meta.py").read_text()
        for word in ("media_publish", "/comments", "/messages", "replies"):
            self.assertNotIn(word, src)


class LinkCommand(unittest.TestCase):
    KEY = "e1:instagram"

    def link(self, args, rows=None, store=None):
        table = good_table(**{"178414/media": {"data": [REAL, OTHER_DAY] if rows is None else rows}})
        with tempfile.TemporaryDirectory() as d:
            st = store if store is not None else caption_store(caption_start=None)
            rc, out, err, fake = run_main(["link"] + args, table, d, store=st)
            return rc, out, err, fake, an.load_store(str(Path(d) / "store.json"))

    def test_link_stores_the_permalink_and_the_real_time_and_keeps_the_original_time(self):
        rc, out, err, fake, s = self.link(["--post", self.KEY, "--media-id", "M9"])
        self.assertEqual(rc, 0, err)
        post = s["posts"][self.KEY]
        self.assertEqual(post["url"], "https://www.instagram.com/p/M9/")
        self.assertEqual(an.parse(post["published_at"]), an.parse("2026-12-22T12:24:22+00:00"))
        self.assertEqual(post["scheduled_at"], "2026-12-22T12:23:35Z")
        self.assertEqual({c[0] for c in fake.calls}, {"GET"})

    def test_link_refuses_a_media_id_that_is_not_in_the_list_returned_by_meta(self):
        rc, _, err, _, s = self.link(["--post", self.KEY, "--media-id", "NOPE"])
        self.assertEqual(rc, 1)
        self.assertIn("NOPE", err)
        self.assertIsNone(s["posts"][self.KEY]["url"])

    def test_link_refuses_an_unknown_post_and_a_media_already_bound_to_another_post(self):
        rc, _, err, _, _ = self.link(["--post", "zzz", "--media-id", "M9"])
        self.assertEqual(rc, 1)
        s = caption_store(caption_start=None)
        an.add_post(s, {"id": "o:instagram", "format": "carousel", "series": "S", "published_at": "2026-12-22T12:24:00Z",
                        "url": "https://www.instagram.com/p/M9/"})
        rc, _, err, _, s2 = self.link(["--post", self.KEY, "--media-id", "M9"], store=s)
        self.assertEqual(rc, 1)
        self.assertIsNone(s2["posts"][self.KEY]["url"])

    def test_link_needs_both_arguments_and_never_touches_an_x_post(self):
        self.assertEqual(self.link(["--post", self.KEY])[0], 2)
        self.assertEqual(self.link(["--media-id", "M9"])[0], 2)
        rc, _, _, _, s = self.link(["--post", "e1:x", "--media-id", "M9"])
        self.assertEqual(rc, 1)
        self.assertIsNone(s["posts"]["e1:x"]["url"])

    def test_link_refuses_to_rebind_a_post_that_already_has_a_different_url(self):
        s = caption_store(caption_start=None, url="https://www.instagram.com/p/OLD/")
        rc, _, err, _, s2 = self.link(["--post", self.KEY, "--media-id", "M9"], store=s)
        self.assertEqual(rc, 1)
        self.assertIn("el post ya está vinculado a https://www.instagram.com/p/OLD/; no se reasigna", err)
        self.assertEqual(s2["posts"][self.KEY]["url"], "https://www.instagram.com/p/OLD/")

    def test_link_refuses_a_post_that_already_has_a_snapshot(self):
        s = caption_store(caption_start=None)
        s["posts"][self.KEY]["snapshots"]["24h"] = {"taken_at": "2026-12-23T13:00:00Z", "metrics": {}}
        rc, _, err, _, s2 = self.link(["--post", self.KEY, "--media-id", "M9"], store=s)
        self.assertEqual(rc, 1)
        self.assertIn("snapshot", err)
        self.assertIsNone(s2["posts"][self.KEY]["url"])

    def test_an_identical_link_rerun_is_idempotent_even_with_a_snapshot_and_a_tracking_suffix(self):
        s = caption_store(caption_start=None, url="https://www.instagram.com/p/M9/?igsh=abc")
        s["posts"][self.KEY]["snapshots"]["24h"] = {"taken_at": "2026-12-23T13:00:00Z", "metrics": {}}
        rc, _, err, _, s2 = self.link(["--post", self.KEY, "--media-id", "M9"], store=s)
        self.assertEqual(rc, 0, err)

    def test_link_refuses_a_known_format_mismatch_both_ways(self):
        reel = dict(REAL, media_product_type="REELS")
        rc, _, err, _, s = self.link(["--post", self.KEY, "--media-id", "M9"], rows=[reel])
        self.assertEqual(rc, 1)
        self.assertIn("formato", err)
        self.assertIsNone(s["posts"][self.KEY]["url"])
        st = caption_store(caption_start=None, format="reel")
        rc, _, err, _, s = self.link(["--post", self.KEY, "--media-id", "M9"], store=st)
        self.assertEqual(rc, 1)
        self.assertIn("formato", err)
        self.assertIsNone(s["posts"][self.KEY]["url"])

    def test_link_duplicate_check_ignores_query_fragment_scheme_host_case_and_slash(self):
        s = caption_store(caption_start=None)
        an.add_post(s, {"id": "o:instagram", "format": "carousel", "series": "S", "published_at": "2026-12-22T12:24:00Z",
                        "url": "http://WWW.Instagram.com/p/M9/?utm=1#x"})
        rc, _, err, _, s2 = self.link(["--post", self.KEY, "--media-id", "M9"], store=s)
        self.assertEqual(rc, 1)
        self.assertIn("o:instagram", err)
        self.assertIsNone(s2["posts"][self.KEY]["url"])


class TestClock(unittest.TestCase):
    def test_track_now_is_refused_without_the_test_clock_variable(self):
        with tempfile.TemporaryDirectory() as d:
            rc, out, err, fake = run_main(["track", "--now", "2026-12-22T23:00:00+00:00"], good_table(), d, extra_env={"SHIFT_ANALYTICS_TEST_CLOCK": ""})
            self.assertEqual(rc, 2)
            self.assertIn("SHIFT_ANALYTICS_TEST_CLOCK", err)
            self.assertEqual(fake.calls, [])

    def test_track_now_works_with_the_test_clock_variable(self):
        with tempfile.TemporaryDirectory() as d:
            rc, _, err, _ = run_main(["track", "--now", "2026-12-22T23:00:00+00:00"], good_table(), d)
            self.assertEqual(rc, 0, err)


class DailyCadence(unittest.TestCase):
    def test_a_daily_cron_at_10_reads_every_window_within_the_grace(self):
        for hour in range(24):
            published = an.parse("2026-12-21T00:00:00+00:00") + timedelta(hours=hour, minutes=17)
            end = published + an.WINDOWS["24h"]
            read = end.replace(hour=10, minute=0, second=0, microsecond=0)
            if read < end:
                read += timedelta(days=1)
            s = an.new_store()
            an.add_post(s, {"id": "p", "format": "reel", "series": "S", "published_at": published.isoformat()})
            an.record_snapshot(s, "p", "24h", {"reach": 1}, taken_at=read.isoformat())
            self.assertLessEqual(read - end, timedelta(hours=24))
            self.assertFalse(s["posts"]["p"]["snapshots"]["24h"]["late"], (hour, read - end))

    def test_a_read_forty_hours_after_the_window_is_late(self):
        s = an.new_store()
        an.add_post(s, {"id": "p", "format": "reel", "series": "S", "published_at": "2026-12-21T12:00:00+00:00"})
        an.record_snapshot(s, "p", "24h", {"reach": 1}, taken_at="2026-12-24T04:00:00+00:00")
        self.assertTrue(s["posts"]["p"]["snapshots"]["24h"]["late"])
        self.assertEqual(an.LATE_GRACE, timedelta(hours=30))


class CronAndSkill(unittest.TestCase):
    def skill(self):
        return (wt_root() / "content-skills" / "shift-social-analytics" / "SKILL.md").read_text()

    def prompt(self):
        return (wt_root() / "cron" / "shift-daily-measurements.prompt.md").read_text()

    def test_the_skill_no_longer_says_there_is_no_token_and_names_the_adapter_flow(self):
        text = self.skill()
        self.assertNotIn("No Instagram Graph API token exists", text)
        for part in ("shift-instagram-meta.py check", "shift-instagram-meta.py track", "shift-social-analytics.py due",
                     "no hay acceso a estadísticas de X", "lectura tardía"):
            self.assertIn(part, text, part)

    def test_skill_and_docs_say_the_new_rules(self):
        docs = (wt_root().parent / "docs" / "instagram-meta.md").read_text()
        for text in (self.skill(), docs):
            for part in ("30 h", "link --post", "sin caption_start", "scheduled_at"):
                self.assertIn(part, text, part)
        self.assertNotIn("or the series name", docs)
        self.assertNotIn("más de 6", self.skill())

    def test_the_skill_registers_posts_only_once_publication_is_confirmed(self):
        text = self.skill()
        self.assertNotIn("at the moment you publish it", text)
        for part in ("only once its publication is confirmed", "scheduled"):
            self.assertIn(part, text, part)
        self.assertNotIn("at the moment you publish", self.prompt())

    def test_the_cron_prompt_is_versioned_and_runs_check_then_track_then_due(self):
        text = self.prompt()
        a, b, c = (text.index(x) for x in ("shift-instagram-meta.py check", "shift-instagram-meta.py track", "shift-social-analytics.py due"))
        self.assertTrue(a < b < c)
        for part in ("no hay acceso a estadísticas de X", "lectura tardía", "NO ejecutes `track`"):
            self.assertIn(part, text, part)
        self.assertNotIn("EAA", text)


if __name__ == "__main__":
    unittest.main()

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
        r, fake = self.run_check({"debug_token": debug(), "178414": {"id": "178414", "username": "x"}}, secret=False)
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

    def test_the_install_steps_guard_a_missing_trailing_newline(self):
        doc = (wt_root().parent / "docs" / "instagram-meta.md").read_text()
        self.assertIn("tail -c1", doc)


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
            env = {"META_ACCESS_TOKEN": TOKEN, "SHIFT_ANALYTICS_STORE": str(store), "HERMES_HOME": d}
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


if __name__ == "__main__":
    unittest.main()

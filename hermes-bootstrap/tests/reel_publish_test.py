"""Tests for the reel publisher (SHI-373, T2 to T4 and T6). Stateful stand-ins replace Meta (Graph) and the private bucket: no network, no real token.

    python3 -m unittest hermes-bootstrap/tests/reel_publish_test.py
"""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import re
import sqlite3
import subprocess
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


ig = load("ig", "shift-instagram-meta.py")
ra = load("ra", "shift-reel-approval.py")
ip = load("ip", "shift-instagram-publish.py")
an = load("an", "shift-social-analytics.py")

TOKEN = "EAAB-SECRET-TOKEN-1234567890"
APP_SECRET = "APP-SECRET-SENTINEL"
SESSION, SIGNATURE = "SESSIONTOKENSENTINEL", "5167a7ure5e771ne1"
OWNER = 8333518753
ACCOUNT = "178414"
KEY = "reel:2026-12-28:instagram_reel:el-mundo-que-aceptamos"
CAPTION = "Una historia de barrio.\n\n#Shift #DeSoc"
T0 = 1_800_000_000.0
HOUR, DAY = 3600.0, 86400.0
SLOT = T0 + 2 * DAY
FIVE = ["instagram_basic", "instagram_content_publish", "instagram_manage_insights", "instagram_manage_comments",
        "instagram_manage_messages"]


class Crash(BaseException):
    """The process dies here. BaseException so no `except Exception` in the code under test can swallow it."""


class Clock:
    def __init__(self, now=SLOT + 60):
        self.now = now

    def __call__(self):
        return self.now


class FakeMeta:
    """Graph with state: containers, the bucket Meta downloads from, published media. `crash` and `script` inject faults."""

    def __init__(self, scopes=FIVE, username="shiftdesoc", quota=(2, 50)):
        self.calls, self.containers, self.media, self.bucket = [], {}, [], {}
        self.scopes, self.username, self.quota = scopes, username, quota
        self.crash = set()      # {(step, "before"|"after")}
        self.script = {}        # step -> list of one-shot answers: (status, body) or "lose" (do it, then lose the answer)
        self.statuses = ["FINISHED"]
        self.status_text = ""   # the `status` field: Meta puts the error code there
        self.phases = None      # video_status of every poll, when Meta sends it
        self.shared = False
        self.config_issue = None
        self.caption_seen = None

    def count(self, step):
        return sum(1 for c in self.calls if c["step"] == step)

    def _step(self, method, host, path, params):
        if method == "POST" and path.endswith("/media_publish"):
            return "publish"
        if method == "POST" and path.endswith("/media"):
            return "container"
        if method == "GET" and path.endswith("/content_publishing_limit"):
            return "quota"
        if method == "GET" and "status_code" in str(params.get("fields", "")):
            return "poll"
        if method == "GET" and path.endswith("/media"):
            return "recent"
        if method == "GET" and path in {m["id"] for m in self.media}:
            return "readback"
        return "other"

    def __call__(self, method, url, params, headers):
        rest = url.split("://", 1)[1]
        host, _, tail = rest.partition("/")
        version, _, path = tail.partition("/")
        step = self._step(method, host, path, params)
        self.calls.append({"method": method, "host": host, "version": version, "path": path, "params": dict(params), "step": step,
                           "headers": dict(headers)})
        return self.fault(step, lambda: self._do(step, method, host, path, params))

    def fault(self, step, do):
        if (step, "before") in self.crash:
            raise Crash(step)
        queue = self.script.get(step)
        scripted = queue.pop(0) if queue else None
        if isinstance(scripted, tuple):
            return scripted
        answer = do()
        if scripted == "lose":
            return 0, {"error": {"message": "network error: timed out"}}
        if (step, "after") in self.crash:
            raise Crash(step)
        return answer

    def _do(self, step, method, host, path, params):
        if path == "debug_token":
            return 200, {"data": {"app_id": "111", "type": "SYSTEM_USER", "application": "Mycelia for Shift", "is_valid": True,
                                  "expires_at": 0, "data_access_expires_at": 0, "scopes": list(self.scopes), "user_id": "999",
                                  "granular_scopes": [{"scope": "instagram_basic", "target_ids": [ACCOUNT]}]}}
        if path == ACCOUNT:
            return 200, {"id": ACCOUNT, "username": self.username}
        if step == "quota":
            return 200, {"data": [{"quota_usage": self.quota[0], "config": {"quota_total": self.quota[1], "quota_duration": 86400}}]}
        if step == "container":
            cid = f"cont{len(self.containers) + 1}"
            name = str(params.get("video_url", "")).split("?")[0].rsplit("/", 1)[-1]      # Meta downloads it now
            self.containers[cid] = {"params": dict(params), "file": self.bucket.get(name), "polls": 0, "published": None}
            return 200, {"id": cid}
        if step == "poll":
            cid = path
            c = self.containers[cid]
            if c["published"]:
                return 200, {"id": cid, "status_code": "PUBLISHED"}
            c["polls"] += 1
            script = self.statuses
            status = script[min(c["polls"] - 1, len(script) - 1)] if c["file"] else "ERROR"
            out = {"id": cid, "status_code": status, "status": self.status_text}
            if self.phases:
                out["video_status"] = self.phases
            return 200, out
        if step == "publish":
            cid = params.get("creation_id")
            c = self.containers.get(cid)
            if c is None or c["published"] or not c["file"]:
                return 400, {"error": {"message": "container not ready", "code": 9007}}
            mid = f"media{len(self.media) + 1}"
            c["published"] = mid
            item = {"id": mid, "permalink": f"https://www.instagram.com/reel/{mid}/", "media_product_type": "REELS",
                    "timestamp": "2026-12-28T22:00:05+0000", "caption": c["params"].get("caption"),
                    "is_shared_to_feed": self.shared}
            self.media.append(item)
            out = {"id": mid}
            if self.config_issue:
                out["config_issue"] = self.config_issue
            return 200, out
        if step == "recent":
            return 200, {"data": [{k: v for k, v in m.items() if k != "is_shared_to_feed"} for m in reversed(self.media)]}
        if step == "readback":
            return 200, next(m for m in self.media if m["id"] == path)
        return 404, {"error": {"message": f"no route {path}", "code": 100}}


class FakeHost:
    """The private bucket. Its faults use the same `crash` and `script` of FakeMeta, under the steps `host` and `delete`."""

    def __init__(self, meta):
        self.meta, self.signed, self.deleted, self.error = meta, [], [], None

    def put(self, name, data, sha):
        self.meta.calls.append({"step": "host", "method": "PUT", "host": "s3", "name": name, "sha": sha})
        if self.error:
            raise self.error

        def do():
            self.meta.bucket[name] = data
        self.meta.fault("host", do)

    def url(self, name):
        u = f"https://b.s3.us-east-1.amazonaws.com/reels/{name}?X-Amz-Credential=ASIAEXAMPLEEXAMPLE12%2Fus&X-Amz-Security-Token={SESSION}&X-Amz-Signature={SIGNATURE}"
        self.signed.append(u)
        return u

    def delete(self, name):
        self.deleted.append(name)
        self.meta.fault("delete", lambda: self.meta.bucket.pop(name, None))


GOOD_FACTS = {"container": "mov,mp4,m4a,3gp,3g2,mj2", "video_codec": "h264", "audio_codec": "aac", "width": 1080, "height": 1920,
              "fps": 30.0, "duration_s": 54.8, "size_bytes": 45_600_000, "pix_fmt": "yuv420p", "sample_rate": 48000,
              "channels": 2, "moov_first": True, "progressive": True}


class Env:
    def __init__(self, test, enabled=True, facts=None):
        self.tmp = tempfile.TemporaryDirectory()
        test.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        self.dir = d
        self.clock = Clock()
        self.video = d / "reel.mp4"
        self.video.write_bytes(b"VIDEO-" * 4000)
        self.store = ra.Store(d / "approvals.db", d / "approval.key", approver_id=OWNER, clock=self.clock,
                              next_slot=lambda now: now + 3 * HOUR)
        self.meta = FakeMeta()
        self.host = FakeHost(self.meta)
        self.sleeps = []
        self.facts = dict(GOOD_FACTS, **(facts or {}))
        self.analytics = d / "analytics.json"
        self.enabled = enabled
        self.pub = self.make_pub()

    def make_pub(self, meta=None):
        return ip.Publisher(token=TOKEN, app_id="111", app_secret=APP_SECRET, transport=meta or self.meta, host=self.host, store=self.store,
                            ledger_path=self.dir / "ledger.jsonl", analytics_path=self.analytics, clock=self.clock,
                            sleep=self.sleeps.append, inspect=lambda path: dict(self.facts), enabled=self.enabled)

    def approve(self, caption=CAPTION, slot=SLOT, key=KEY):
        """The owner taps before the slot; the clock then moves to just after it, where the publisher runs."""
        arrived = self.clock.now
        self.clock.now = slot - 3 * HOUR
        req = self.store.create_request(key=key, video_path=self.video, caption=caption, title="La puerta del salón",
                                        series="El mundo que aceptamos", duration_s=54.8, slot=slot, qc_ok=True)
        out = self.store.handle_callback(f"rv:a:{req['id']}:{req['nonce']}", user_id=OWNER, chat_id=OWNER, update_id=900 + req["id"])
        assert out["ok"], out
        self.clock.now = arrived
        return req

    def row(self, key=KEY):
        rows = [r for r in self.store.due() if r["key"] == key]
        return rows[0] if rows else None

    def ledger(self):
        p = self.dir / "ledger.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    def ledger_ok(self):
        return [json.loads(x) for x in (self.dir / "ledger.jsonl").read_text().splitlines() if x.startswith("{") and x.endswith("}")]

    def events(self, ev=None, step=None):
        return [e for e in self.ledger() if (ev is None or e["ev"] == ev) and (step is None or e.get("step") == step)]


class Base(unittest.TestCase):
    def setUp(self):
        self.e = Env(self)


class Gate(Base):
    def test_disabled_by_default_makes_no_request_and_says_so(self):
        e = Env(self, enabled=None)
        e.approve()
        out = e.make_pub().advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertIn("META_PUBLISH_ENABLED", out["detail"])
        self.assertEqual(e.meta.calls, [])

    def test_the_default_of_the_environment_is_disabled(self):
        self.assertFalse(ip.enabled_from({}))
        self.assertFalse(ip.enabled_from({"META_PUBLISH_ENABLED": "false"}))
        self.assertFalse(ip.enabled_from({"META_PUBLISH_ENABLED": "1"}))
        self.assertTrue(ip.enabled_from({"META_PUBLISH_ENABLED": "true"}))

    def test_no_approval_means_no_row_and_no_request(self):
        self.assertIsNone(self.e.row())
        self.assertEqual(self.e.meta.calls, [])

    def test_before_the_slot_it_waits_and_asks_nothing(self):
        e = self.e
        e.approve()
        e.clock.now = SLOT - 600
        self.assertIsNone(e.row())
        row = dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0)
        out = e.pub.advance(row)
        self.assertEqual(out["state"], "wait")
        self.assertEqual(e.meta.calls, [])

    def test_a_changed_video_after_the_approval_is_refused(self):
        e = self.e
        e.approve()
        row = e.row()
        e.video.write_bytes(b"DIFFERENT" * 100)
        out = e.pub.advance(row)
        self.assertEqual(out["state"], "refused")
        self.assertEqual(e.meta.count("container"), 0)

    def test_a_changed_caption_after_the_approval_is_refused(self):
        e = self.e
        e.approve()
        row = dict(e.row(), caption=CAPTION + " (editado)")
        self.assertEqual(e.pub.advance(row)["state"], "refused")
        self.assertEqual(e.meta.count("container"), 0)

    def test_the_wrong_account_never_gets_a_write(self):
        e = self.e
        e.meta.username = "other"
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "refused")
        self.assertTrue(all(c["method"] == "GET" for c in e.meta.calls))

    def test_a_token_without_the_publish_scope_never_gets_a_write(self):
        e = self.e
        e.meta.scopes = ["instagram_basic", "instagram_manage_insights"]
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertIn("instagram_content_publish", out["detail"])
        self.assertTrue(all(c["method"] == "GET" for c in e.meta.calls))

    def test_an_exhausted_quota_stops_before_any_container(self):
        e = self.e
        e.meta.quota = (50, 50)
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "needs_human")
        self.assertIn("quota", out["detail"])
        self.assertEqual(e.meta.count("container"), 0)

    def test_the_quota_is_read_from_meta_not_hard_coded(self):
        e = self.e
        e.meta.quota = (60, 100)
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "published")
        before = e.events("result", "quota")[0]
        self.assertEqual((before["usage"], before["total"]), (60, 100))


class Preflight(Base):
    def run_pf(self, facts=None, caption=CAPTION, quota=(2, 50)):
        e = Env(self, facts=facts)
        e.meta.quota = quota
        return e.pub.preflight(e.video, caption)

    def test_a_good_reel_passes(self):
        self.assertEqual(self.run_pf(), [])

    def test_each_problem_is_named(self):
        cases = [({"container": "avi"}, "container"), ({"video_codec": "vp9"}, "video codec"), ({"audio_codec": "mp3"}, "audio codec"),
                 ({"width": 2160}, "width"), ({"fps": 15.0}, "frame rate"), ({"fps": 120.0}, "frame rate"),
                 ({"duration_s": 2.0}, "duration"), ({"duration_s": 1000.0}, "duration"), ({"size_bytes": 400_000_000}, "size"),
                 ({"pix_fmt": "yuv444p"}, "chroma"), ({"sample_rate": 96000}, "sample rate"), ({"channels": 6}, "channels"),
                 ({"moov_first": False}, "moov"), ({"progressive": False}, "progressive")]
        for facts, word in cases:
            problems = self.run_pf(facts)
            self.assertTrue(any(word in p for p in problems), (facts, problems))

    def test_caption_limits(self):
        self.assertTrue(any("2200" in p for p in self.run_pf(caption="x" * 2201)))
        self.assertTrue(any("hashtags" in p for p in self.run_pf(caption=" ".join(f"#t{i}" for i in range(31)))))
        self.assertTrue(any("mentions" in p for p in self.run_pf(caption=" ".join(f"@u{i}" for i in range(21)))))
        self.assertTrue(any("empty" in p for p in self.run_pf(caption="  ")))

    def test_the_quota_problem_is_named(self):
        self.assertTrue(any("quota" in p for p in self.run_pf(quota=(50, 50))))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg is not installed")
    def test_the_real_inspection_of_a_real_file(self):
        with tempfile.TemporaryDirectory() as d:
            good, slow = Path(d) / "good.mp4", Path(d) / "slow.mp4"
            base = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=540x960:rate=30:duration=3.5",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3.5", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest"]
            subprocess.run(base + ["-movflags", "+faststart", str(good)], check=True, timeout=120)
            subprocess.run(base + [str(slow)], check=True, timeout=120)
            facts = ip.inspect_file(good)
            self.assertEqual((facts["video_codec"], facts["audio_codec"], facts["width"]), ("h264", "aac", 540))
            self.assertTrue(facts["moov_first"])
            self.assertAlmostEqual(facts["fps"], 30.0, places=1)
            self.assertFalse(ip.inspect_file(slow)["moov_first"])

    def test_the_box_reader_tells_moov_first_from_moov_last(self):
        def box(kind, size=16):
            return size.to_bytes(4, "big") + kind + b"\0" * (size - 8)
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d) / "a.mp4", Path(d) / "b.mp4"
            a.write_bytes(box(b"ftyp") + box(b"moov") + box(b"mdat"))
            b.write_bytes(box(b"ftyp") + box(b"mdat") + box(b"moov"))
            self.assertTrue(ip.moov_first(a))
            self.assertFalse(ip.moov_first(b))


class Publish(Base):
    def test_the_whole_flow_in_order_with_the_exact_parameters(self):
        e = self.e
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "published")
        self.assertEqual(out["media_id"], "media1")
        steps = [c["step"] for c in e.meta.calls if c["step"] != "other"]
        self.assertEqual(steps, ["quota", "host", "container", "poll", "publish", "readback"])
        post = next(c for c in e.meta.calls if c["step"] == "container")
        for k, v in {"media_type": "REELS", "video_url": e.host.signed[0], "share_to_feed": False, "is_ai_generated": True,
                     "caption": CAPTION}.items():
            self.assertEqual(post["params"][k], v, k)
        self.assertEqual(post["version"], "v27.0")
        self.assertEqual(post["path"], f"{ACCOUNT}/media")
        self.assertNotIn("upload_type", post["params"])
        self.assertEqual(e.meta.containers["cont1"]["file"], e.video.read_bytes())
        self.assertEqual(next(c for c in e.meta.calls if c["step"] == "host")["sha"], ra.sha256_file(e.video))
        pub = next(c for c in e.meta.calls if c["step"] == "publish")
        self.assertEqual(pub["params"], {"creation_id": "cont1"})
        self.assertEqual(e.meta.count("publish"), 1)

    def test_only_graph_is_called_and_the_token_stays_in_headers(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        for c in (c for c in e.meta.calls if c["step"] != "host"):
            self.assertEqual(c["host"], "graph.facebook.com")
            if c["path"] != "debug_token":   # the one documented call that takes the token as `input_token`
                self.assertNotIn(TOKEN, json.dumps(c["params"]))
            self.assertNotIn(APP_SECRET, json.dumps(c["params"]))
            self.assertIn(c["headers"]["Authorization"].split(" ", 1)[1], (TOKEN, f"111|{APP_SECRET}"))

    def test_an_intent_is_written_before_every_external_step(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        events = e.ledger()
        for step in ("host", "container", "publish"):
            idx = [i for i, ev in enumerate(events) if ev.get("step") == step]
            self.assertEqual([events[i]["ev"] for i in idx][:2], ["intent", "result"], step)

    def test_the_approval_is_consumed_and_the_reel_is_marked_done(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        self.assertEqual(e.store.due(), [])
        with self.assertRaises(ra.ApprovalError):
            e.store.valid_approval(KEY, e.video, CAPTION)

    def test_the_owner_gets_the_confirmation_with_link_status_and_distribution(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        notes = [o for o in e.store.pending_outbox() if o["kind"] == "notice"]
        self.assertEqual(len(notes), 1)
        text = notes[0]["text"]
        for part in ("https://www.instagram.com/reel/media1/", "publicado", "media1", "is_shared_to_feed=false"):
            self.assertIn(part, text)

    def test_a_feed_flag_that_differs_from_the_request_is_reported(self):
        e = self.e
        e.meta.shared = True
        e.approve()
        e.pub.advance(e.row())
        text = [o for o in e.store.pending_outbox() if o["kind"] == "notice"][0]["text"]
        self.assertIn("is_shared_to_feed=true", text)
        self.assertIn("⚠️", text)

    def test_a_missing_feed_flag_is_reported_as_unknown_not_as_false(self):
        e = self.e
        e.meta.shared = None
        e.approve()
        e.pub.advance(e.row())
        text = [o for o in e.store.pending_outbox() if o["kind"] == "notice"][0]["text"]
        self.assertIn("no devolvió", text)
        self.assertNotIn("is_shared_to_feed=false", text)

    def test_the_media_id_is_registered_for_the_metrics(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        store = an.load_store(str(e.analytics))
        post = store["posts"]["media1"]
        self.assertEqual((post["format"], post["series"], post["url"]), ("reel", "El mundo que aceptamos", "https://www.instagram.com/reel/media1/"))

    def test_a_config_issue_is_a_partial_success_reported_and_never_retried(self):
        e = self.e
        e.meta.config_issue = "CAPTION_NOT_ATTACHED"
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)
        text = [o for o in e.store.pending_outbox() if o["kind"] == "notice"][0]["text"]
        self.assertIn("CAPTION_NOT_ATTACHED", text)

    def test_polling_waits_between_checks_and_gives_up_after_a_few(self):
        e = self.e
        e.meta.statuses = ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"]
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "published")
        self.assertEqual(e.sleeps, [60.0, 60.0])
        e2 = Env(self)
        e2.meta.statuses = ["IN_PROGRESS"]
        e2.approve()
        out = e2.pub.advance(e2.row())
        self.assertEqual(out["state"], "wait")
        self.assertEqual(e2.meta.count("poll"), 5)
        self.assertEqual(e2.meta.count("publish"), 0)


class Toctou(Base):
    """The bytes that are hashed, compared with the approval and uploaded are one read of the file."""

    def test_a_file_swapped_during_the_upload_cannot_change_what_was_sent_and_the_ledger_records_what_was_sent(self):
        e = self.e
        req = e.approve()
        original = e.video.read_bytes()
        approved = ra.sha256_file(e.video)
        put = e.host.put

        def swapping(name, data, sha):
            e.video.write_bytes(b"SWAPPED" * 4000)
            put(name, data, sha)
        e.host.put = swapping
        out = e.pub.advance(e.row())
        self.assertEqual(e.meta.containers["cont1"]["file"], original)
        self.assertEqual(e.events("result", "host")[0]["sent_sha"], approved)
        self.assertEqual(out["state"], "published")

    def test_a_file_swapped_before_the_bytes_are_read_is_refused_and_nothing_is_sent(self):
        e = self.e
        e.approve()
        row = e.row()
        e.video.write_bytes(b"SWAPPED" * 4000)
        out = e.pub.advance(row)
        self.assertEqual(out["state"], "refused")
        self.assertEqual(e.meta.count("container"), 0)
        self.assertEqual(e.meta.count("host"), 0)

    def test_a_video_over_the_size_cap_is_refused_before_anything_is_sent(self):
        e = self.e
        e.approve()
        old = ip.MAX_VIDEO_BYTES
        ip.MAX_VIDEO_BYTES = 1000
        self.addCleanup(setattr, ip, "MAX_VIDEO_BYTES", old)
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertIn("size", out["detail"])
        self.assertEqual(e.meta.calls, [])


class NoDuplicates(Base):
    def test_a_second_advance_after_publishing_does_nothing(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        n = len(e.meta.calls)
        out = e.pub.advance(dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
        self.assertEqual(out["state"], "done")
        self.assertEqual(len(e.meta.calls), n)
        self.assertEqual(e.meta.count("publish"), 1)

    def test_the_same_key_with_other_content_is_refused_and_publishes_nothing(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        e.video.write_bytes(b"OTHER" * 4000)
        e.approve(caption="Otro texto\n\n#Shift")
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_concurrent_advances_publish_once(self):
        e = self.e
        e.approve()
        row = e.row()
        results = []
        pubs = [e.make_pub() for _ in range(8)]
        threads = [threading.Thread(target=lambda p=p: results.append(p.advance(row)["state"])) for p in pubs]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(results.count("published"), 1)

    def test_a_two_hundred_taps_storm_still_publishes_once(self):
        e = self.e
        req = e.approve()
        for i in range(200):
            e.store.handle_callback(f"rv:a:{req['id']}:{req['nonce']}", user_id=OWNER, chat_id=OWNER, update_id=5000 + i)
        e.pub.advance(e.row())
        e.pub.advance(e.row() or dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
        self.assertEqual(e.meta.count("publish"), 1)


class Crashes(Base):
    """The process dies at each point. After a restart (a new Publisher, a new transport sharing Meta's state) the reel ends
    up published exactly once, and media_publish was sent at most once unless Meta said the container was not published."""

    def drive(self, e, row, tries=6):
        for _ in range(tries):
            out = e.make_pub().advance(row)
            if out["state"] in ("published", "done", "failed", "needs_human", "refused", "lapsed"):
                return out
        return out

    def crash_then_resume(self, step, when):
        e = Env(self)
        e.approve()
        row = e.row()
        e.meta.crash = {(step, when)}
        with self.assertRaises(Crash):
            e.make_pub().advance(row)
        e.meta.crash = set()
        out = self.drive(e, row)
        return e, out

    def test_every_crash_point_ends_in_exactly_one_publication(self):
        for step in ("quota", "host", "container", "poll", "delete", "publish", "readback"):
            for when in ("before", "after"):
                e, out = self.crash_then_resume(step, when)
                if (step, when) == ("publish", "before"):
                    self.assertEqual((out["state"], len(e.meta.media)), ("needs_human", 0))
                    continue
                self.assertIn(out["state"], ("published", "done"), (step, when, out))
                self.assertEqual(len(e.meta.media), 1, (step, when))
                # A crash before the publish call leaves a call that never reached Meta, so one more is expected there; in
                # every other case Meta saw media_publish at most once.
                self.assertLessEqual(e.meta.count("publish"), 1, (step, when))
                self.assertEqual(sum(1 for c in e.meta.containers.values() if c["published"]), 1, (step, when))

    def test_a_finished_container_is_never_created_again(self):
        e, _ = self.crash_then_resume("poll", "before")
        self.assertEqual(e.meta.count("container"), 1)
        e, _ = self.crash_then_resume("poll", "after")
        self.assertEqual((e.meta.count("container"), e.meta.count("host")), (1, 1))

    def test_a_crash_after_the_publish_request_is_reconciled_from_the_container_not_retried(self):
        e, out = self.crash_then_resume("publish", "after")
        self.assertEqual(out["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(out["media_id"], "media1")

    def test_a_crash_before_the_publish_request_completed_is_never_sent_again(self):
        e, out = self.crash_then_resume("publish", "before")
        self.assertEqual(out["state"], "needs_human")
        self.assertEqual(e.meta.count("publish"), 1)   # the one attempt; whether it reached Meta is unknown, so no second one
        self.assertEqual(len(e.meta.media), 0)

    def test_a_lost_answer_after_meta_published_is_not_retried(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = ["lose"]
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(len(e.meta.media), 1)

    def test_a_server_error_when_meta_did_not_publish_is_never_retried_and_needs_a_human(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = [(500, {"error": {"message": "boom", "code": 2}})]
        first = e.pub.advance(e.row())
        self.assertEqual(first["state"], "needs_human")
        self.assertIn("by hand", first["detail"])
        self.assertEqual(len(e.meta.media), 0)
        again = e.pub.advance(dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
        self.assertEqual(again["state"], "needs_human")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_it_never_sends_more_than_once_however_often_it_runs(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = [(500, {"error": {"message": "boom"}})] * 3
        row = e.row()
        states = [e.pub.advance(row)["state"] for _ in range(4)]
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(states[-1], "needs_human")

    def test_the_window_polls_the_container_and_the_recent_media_for_ninety_seconds_every_ten(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = [(500, {"error": {"message": "boom"}})]
        e.pub.advance(e.row())
        tail = [s for s in e.sleeps if s == 10]
        self.assertEqual(len(tail), 9)
        self.assertGreaterEqual(e.meta.count("recent"), 9)

    def test_a_media_that_appears_late_after_a_server_error_is_found_not_republished(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = [(500, {"error": {"message": "boom"}})]
        slept = []

        def sleep(n):
            slept.append(n)
            if len(slept) == 3 and not e.meta.media:   # Meta finishes the publication asynchronously
                e.meta._do("publish", "POST", "graph.facebook.com", f"{ACCOUNT}/media_publish", {"creation_id": "cont1"})
        pub = e.make_pub()
        pub.sleep = sleep
        out = pub.advance(e.row())
        self.assertEqual(out["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(len(e.meta.media), 1)

    def test_an_unreadable_container_status_and_media_list_after_an_ambiguous_publish_stops_for_a_human(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = ["lose"]
        e.meta.script["poll"] = [(200, {"status_code": "FINISHED"})] + [(500, {"error": {"message": "down"}})] * 20
        e.meta.script["recent"] = [(500, {"error": {"message": "down"}})] * 20
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "needs_human")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_new_version_of_a_key_whose_publication_is_undecided_stays_blocked(self):
        e = Env(self)
        e.approve()
        e.meta.script["publish"] = [(500, {"error": {"message": "boom"}})]
        e.pub.advance(e.row())
        e.video.write_bytes(b"NEW" * 4000)
        e.approve(caption="Otro texto\n\n#Shift")
        out = e.make_pub().advance(e.row())
        self.assertEqual(out["state"], "needs_human")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_readback_failure_keeps_the_publication_and_completes_later_without_publishing_again(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})]
        row = e.row()
        first = e.pub.advance(row)
        self.assertEqual(first["state"], "published")
        self.assertFalse(first.get("verified"))
        again = e.pub.advance(dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
        self.assertEqual(again["state"], "published")
        self.assertTrue(again["verified"])
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(len([o for o in e.store.pending_outbox() if o["kind"] == "notice"]), 2)


class Readback(Base):
    """media_publish answers only an id. Until the readback gives the permalink the reel is live but unregistered: it stays
    in unfinished(), nothing is claimed that is not true, and the metrics are registered exactly once when it is known."""

    def notices(self, e):
        return [o["text"] for o in e.store.pending_outbox() if o["kind"] == "notice"]

    def cron(self, e):
        return ip.run_advance(e.store, e.make_pub())

    def test_a_failed_readback_stays_unfinished_registers_nothing_and_says_what_is_true(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})]
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "published")
        self.assertEqual([r["key"] for r in e.make_pub().unfinished()], [KEY])
        self.assertEqual(an.load_store(str(e.analytics))["posts"], {})
        self.assertEqual(e.events("registered"), [])
        self.assertEqual(e.events("notified"), [])
        notes = self.notices(e)
        self.assertEqual(len(notes), 1)
        self.assertIn("media1", notes[0])
        self.assertIn("todavía no disponible", notes[0])
        self.assertNotIn("seguimiento a 24 h", notes[0])
        self.assertNotIn("se vuelve a intentar", notes[0])

    def test_the_next_advance_run_verifies_registers_once_and_sends_the_final_notice(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})]
        e.pub.advance(e.row())
        with contextlib.redirect_stdout(io.StringIO()):
            self.cron(e)
            self.cron(e)
        self.assertEqual(e.make_pub().unfinished(), [])
        self.assertEqual(len(e.events("registered")), 1)
        self.assertEqual(len(e.events("verified")), 1)
        posts = an.load_store(str(e.analytics))["posts"]
        self.assertEqual(list(posts), ["media1"])
        self.assertEqual(posts["media1"]["url"], "https://www.instagram.com/reel/media1/")
        self.assertEqual(posts["media1"]["published_at"], "2026-12-28T22:00:05+00:00")
        self.assertTrue(CAPTION.startswith(posts["media1"]["caption_start"]) and posts["media1"]["caption_start"])
        notes = self.notices(e)
        self.assertEqual(len(notes), 2)
        self.assertIn("https://www.instagram.com/reel/media1/", notes[1])
        self.assertIn("quedó registrado", notes[1])
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_readback_that_fails_for_48_hours_ends_in_needs_human_with_a_notice_and_no_second_publish(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})] * 500
        e.pub.advance(e.row())
        states = []
        for _ in range(12):
            e.clock.now += 6 * HOUR
            states.append(e.make_pub().advance(dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s",
                                                    duration_s=5.0))["state"])
            if states[-1] == "needs_human":
                break
        self.assertEqual(states[:7], ["published"] * 7, states)       # 6 h .. 42 h: still retrying
        self.assertEqual(states[-1], "needs_human", states)
        self.assertEqual(e.make_pub().unfinished(), [])
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(an.load_store(str(e.analytics))["posts"], {})
        self.assertTrue(any("needs_human" in t and "media1" in t for t in self.notices(e)))

    def test_a_crash_between_the_analytics_write_and_the_registered_line_does_not_duplicate_the_post(self):
        e = Env(self)
        e.approve()
        row = e.row()
        real = e.make_pub()
        orig = real.ledger.append

        def dies(ev):
            if ev["ev"] == "registered":
                raise Crash("registered")
            return orig(ev)
        real.ledger.append = dies
        with self.assertRaises(Crash):
            real.advance(row)
        out = e.make_pub().advance(row)
        self.assertEqual(out["state"], "published")
        self.assertEqual(list(an.load_store(str(e.analytics))["posts"]), ["media1"])
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_crash_before_the_final_notified_line_keeps_it_unfinished_until_notified(self):
        e = Env(self)
        e.approve()
        row = e.row()
        real = e.make_pub()
        orig = real.ledger.append

        def dies(ev):
            if ev["ev"] == "notified":
                raise Crash("notified")
            return orig(ev)
        real.ledger.append = dies
        with self.assertRaises(Crash):
            real.advance(row)
        self.assertEqual([r["key"] for r in e.make_pub().unfinished()], [KEY])
        e.make_pub().advance(row)
        self.assertEqual(e.make_pub().unfinished(), [])
        self.assertEqual(e.meta.count("publish"), 1)


class FlagOffReadback(Base):
    """META_PUBLISH_ENABLED only gates NEW writes to Meta. A reel already published is read back and registered anyway."""

    def posts_sent(self, e):
        return [c for c in e.meta.calls if c["method"] == "POST"]

    def test_with_the_flag_off_a_published_unverified_reel_is_read_back_registered_and_noticed_once(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})]
        e.pub.advance(e.row())
        self.assertEqual(e.meta.count("publish"), 1)
        before = len(self.posts_sent(e))
        off = Env.make_pub(e)
        off.enabled = False
        self.assertEqual([r["key"] for off_row in [off.unfinished()] for r in off_row], [KEY])
        out = off.advance(off.unfinished()[0])
        self.assertEqual(out["state"], "published")
        self.assertTrue(out["verified"])
        self.assertEqual(off.advance(off.unfinished()[0]) if off.unfinished() else {"state": "done"}, {"state": "done"})
        self.assertEqual(list(an.load_store(str(e.analytics))["posts"]), ["media1"])
        self.assertEqual(len(e.events("verified")), 1)
        self.assertEqual(len(e.events("registered")), 1)
        notes = [o["text"] for o in e.store.pending_outbox() if o["kind"] == "notice"]
        self.assertEqual(len(notes), 2)
        self.assertEqual(len(self.posts_sent(e)), before)
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual(e.meta.count("host"), 1)

    def test_with_the_flag_off_a_new_reel_still_sends_nothing(self):
        e = Env(self, enabled=False)
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertEqual(self.posts_sent(e), [])
        self.assertEqual(e.meta.calls, [])

    def test_the_cli_with_the_flag_off_still_completes_a_published_reel(self):
        e = Env(self)
        e.approve()
        e.meta.script["readback"] = [(500, {"error": {"message": "down"}})]
        e.pub.advance(e.row())
        env = {"HERMES_HOME": str(e.dir), "SHIFT_DATA_DIR": str(e.dir), "META_ACCESS_TOKEN": TOKEN, "META_APP_ID": "111",
               "META_APP_SECRET": APP_SECRET, "SHIFT_REEL_APPROVER_ID": str(OWNER), "SHIFT_ANALYTICS_STORE": str(e.analytics),
               "SHIFT_REEL_ALLOWED_DIRS": str(e.dir)}
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            ip.main(["advance"], environ=env, transport=e.meta, clock=e.clock)
        self.assertEqual(list(an.load_store(str(e.analytics))["posts"]), ["media1"])
        self.assertEqual(e.meta.count("publish"), 1)
        self.assertEqual([c for c in e.meta.calls if c["method"] == "POST"].__len__(), 2)      # the container and the publication



class Revocation(Base):
    """The approval must still stand at the last moment before media_publish, and a withdrawn one sends nothing."""

    def hook(self, e, when, action):
        meta, done = e.meta, []

        def transport(method, url, params, headers):
            step = meta._step(method, url.split("://", 1)[1].partition("/")[0],
                              url.split("://", 1)[1].partition("/")[2].partition("/")[2], params)
            if step == when and not done:
                done.append(1)
                action()
            return meta(method, url, params, headers)
        return transport

    def supersede(self, e):
        def go():
            now = e.clock.now
            e.clock.now = SLOT - HOUR
            e.store.create_request(key=KEY, video_path=e.video, caption=CAPTION + " v2", title="t", series="s", duration_s=5.0,
                                   slot=SLOT + DAY, qc_ok=True)
            e.clock.now = now
        return go

    def test_a_new_request_during_the_run_withdraws_the_approval_and_nothing_is_published(self):
        e = self.e
        e.approve()
        out = e.make_pub(meta=self.hook(e, "container", self.supersede(e))).advance(e.row())
        self.assertIn(out["state"], ("refused", "lapsed"))
        self.assertEqual(e.meta.count("publish"), 0)
        self.assertEqual(len(e.meta.media), 0)

    def test_a_revocation_between_the_check_and_the_first_write_publishes_nothing(self):
        e = self.e
        req = e.approve()
        pub = e.make_pub()
        real = e.store.consume

        def withdrawn(approval_id):
            self.supersede(e)()
            return real(approval_id)
        e.store.consume = withdrawn
        out = pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertEqual(e.meta.count("container"), 0)
        self.assertEqual(e.meta.count("publish"), 0)

    def test_the_slot_window_closing_before_the_publish_call_is_rechecked(self):
        e = self.e
        e.approve()

        def late():
            e.clock.now = SLOT + 3 * HOUR     # grace is two hours
        out = e.make_pub(meta=self.hook(e, "poll", late)).advance(e.row())
        self.assertEqual(out["state"], "lapsed")
        self.assertEqual(e.meta.count("publish"), 0)

    def test_expiry_is_rechecked_at_the_publish_step(self):
        e = self.e
        e.approve()

        def late():
            e.clock.now = SLOT + 8 * DAY
        out = e.make_pub(meta=self.hook(e, "poll", late)).advance(e.row())
        self.assertIn(out["state"], ("lapsed", "refused"))
        self.assertEqual(e.meta.count("publish"), 0)

    def test_a_consume_that_returns_false_stops_before_any_write(self):
        e = self.e
        e.approve()
        e.store.consume = lambda approval_id: False
        out = e.pub.advance(e.row())
        self.assertIn(out["state"], ("refused", "lapsed"))
        self.assertEqual(e.meta.count("container"), 0)
        self.assertEqual(e.meta.count("publish"), 0)

    def test_the_approval_is_consumed_before_the_container_is_created(self):
        e = self.e
        e.approve()
        seen = []
        real = e.meta.__call__

        def transport(method, url, params, headers):
            if method == "POST" and url.endswith("/media"):
                seen.append(e.store.latest(KEY)["status"])
            return real(method, url, params, headers)
        e.make_pub(meta=transport).advance(e.row())
        self.assertEqual(seen, ["consumed"])


class Resume(Base):
    def test_a_crash_after_the_consumed_line_resumes_from_the_ledger(self):
        e = self.e
        e.approve()
        row = e.row()
        real = e.store.consume

        def dies(approval_id):
            raise Crash("consume")
        e.store.consume = dies
        with self.assertRaises(Crash):
            e.make_pub().advance(row)
        e.store.consume = real
        out = e.make_pub().advance(row)
        self.assertEqual(out["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_crash_after_consuming_leaves_the_reel_reachable_for_the_cron(self):
        e = self.e
        e.approve()
        row = e.row()
        e.meta.crash = {("container", "before")}
        with self.assertRaises(Crash):
            e.make_pub().advance(row)
        e.meta.crash = set()
        self.assertEqual(e.store.due(), [])
        rows = e.make_pub().unfinished()
        self.assertEqual([r["key"] for r in rows], [KEY])
        self.assertEqual(e.make_pub().advance(rows[0])["state"], "published")

    def test_one_row_that_raises_does_not_stop_the_others(self):
        e = self.e
        e.approve()
        e.approve(key="reel:other")
        calls = []

        class P:
            def advance(self, row):
                calls.append(row["key"])
                if row["key"] == KEY:
                    raise TypeError("boom")
                return {"state": "wait"}

            def unfinished(self):
                return []
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = ip.run_advance(e.store, P())
        self.assertEqual(sorted(calls), sorted([KEY, "reel:other"]))
        lines = [json.loads(x) for x in out.getvalue().splitlines()]
        failed = [x for x in lines if x["key"] == KEY][0]
        self.assertEqual(failed["state"], "error")
        self.assertNotEqual(rc, 0)


class ConsumeWindow(Base):
    """A crash anywhere between the ledger lines and the database claim never drops an approved reel."""

    def run_cron(self, e):
        with contextlib.redirect_stdout(io.StringIO()):
            return ip.run_advance(e.store, e.make_pub())

    def test_a_crash_at_each_ledger_append_resumes_and_publishes_at_most_once(self):
        for n in range(1, 20):
            for when in ("before", "after"):
                e = Env(self)
                e.approve()
                pub = e.make_pub()
                orig, count = pub.ledger.append, [0]

                def dies(ev, orig=orig, count=count, n=n, when=when):
                    count[0] += 1
                    if count[0] == n and when == "before":
                        raise Crash(n)
                    orig(ev)
                    if count[0] == n and when == "after":
                        raise Crash(n)
                pub.ledger.append = dies
                try:
                    ip.run_advance(e.store, pub)
                except Crash:
                    pass
                for _ in range(4):
                    self.run_cron(e)
                self.assertLessEqual(e.meta.count("publish"), 1, (n, when))
                self.assertEqual(e.make_pub().unfinished(), [], (n, when))
                if e.events("terminal"):     # the one window where the intent to publish was logged and the call never left
                    self.assertEqual(([x["state"] for x in e.events("terminal")], len(e.meta.media)), (["needs_human"], 0), (n, when))
                    continue
                self.assertEqual(len(e.meta.media), 1, (n, when))
                self.assertEqual(list(an.load_store(str(e.analytics))["posts"]), ["media1"], (n, when))

    def test_the_content_line_is_written_before_the_consumed_line(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        names = [x["ev"] for x in e.ledger()]
        self.assertLess(names.index("content"), names.index("consumed"))

    def test_a_ledger_with_only_consumed_is_rebuilt_from_the_database_and_published_once(self):
        e = self.e
        e.approve()
        row = e.row()
        e.meta.crash = {("quota", "before")}
        with self.assertRaises(Crash):
            e.make_pub().advance(row)
        e.meta.crash = set()
        lines = [x for x in (e.dir / "ledger.jsonl").read_text().splitlines() if json.loads(x)["ev"] == "consumed"]
        (e.dir / "ledger.jsonl").write_text("\n".join(lines) + "\n")
        self.assertEqual([x["ev"] for x in e.ledger()], ["consumed"])
        self.assertEqual(e.store.due(), [])
        rebuilt = e.make_pub().unfinished()
        self.assertEqual([r["key"] for r in rebuilt], [KEY])
        self.assertEqual((rebuilt[0]["caption"], rebuilt[0]["video_path"]), (CAPTION, str(e.video)))
        self.assertEqual(e.make_pub().advance(rebuilt[0])["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_consumed_line_whose_database_row_is_gone_ends_in_needs_human_not_in_silence(self):
        e = self.e
        e.approve()
        e.ledger_path = e.dir / "ledger.jsonl"
        e.make_pub().ledger.append({"ts": 1.0, "key": KEY, "ver": "v" * 32, "ev": "consumed", "approval_id": 999})
        self.assertEqual([r for r in e.make_pub().unfinished() if r["key"] == KEY and r.get("id") == 999], [])
        self.assertEqual([x["state"] for x in e.events("terminal")], ["needs_human"])


class LedgerTail(Base):
    """A power cut can leave half a line at the end of the ledger. It must not break every command."""

    def ledger_path(self):
        return self.e.dir / "ledger.jsonl"

    def test_a_partial_last_line_is_ignored_when_reading(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        with open(self.ledger_path(), "a") as f:
            f.write('{"ev": "intent", "key": "other')
        events = ip.Ledger(self.ledger_path()).events()
        self.assertTrue(events)
        self.assertEqual(len(events), len(e.ledger_ok()))

    def test_the_next_append_starts_on_a_fresh_line(self):
        led = ip.Ledger(self.ledger_path())
        led.append({"key": "a", "ver": "v", "ev": "content"})
        with open(self.ledger_path(), "a") as f:
            f.write('{"ev": "int')
        led.append({"key": "b", "ver": "v", "ev": "content"})
        self.assertEqual([x["key"] for x in led.events()], ["a", "b"])

    def test_a_key_whose_last_event_cannot_be_decided_is_needs_human_and_sends_nothing(self):
        e = self.e
        e.approve()
        row = e.row()
        e.make_pub().ledger.append({"key": KEY, "ver": "x" * 32, "ev": "content", "ts": 1})
        with open(self.ledger_path(), "a") as f:
            f.write('{"ev": "intent", "key": "%s", "ver": "x", "step": "publ' % KEY)
        out = e.make_pub().advance(row)
        self.assertEqual(out["state"], "needs_human")
        self.assertIn("ledger", out["detail"])
        self.assertEqual(e.meta.calls, [])

    def test_other_keys_keep_working_next_to_a_partial_line(self):
        e = self.e
        with open(self.ledger_path(), "a") as f:
            f.write('{"ev": "intent", "key": "reel:some-other", "ver')
        e.approve()
        self.assertEqual(e.make_pub().advance(e.row())["state"], "published")

    def test_status_does_not_crash_on_a_partial_line(self):
        e = self.e
        e.approve()
        e.pub.advance(e.row())
        with open(self.ledger_path(), "a") as f:
            f.write('{"ev"')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = ip.main(["status"], environ={"SHIFT_DATA_DIR": str(e.dir)})
        self.assertEqual(rc, 0)


class Hardening(Base):
    def test_the_publisher_refuses_a_video_outside_the_allowed_directories(self):
        e = self.e
        e.approve()
        e.store.allowed_dirs = [e.dir / "elsewhere"]
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "refused")
        self.assertIn("allowed", out["detail"])
        self.assertEqual(e.meta.calls, [])


# What the container answered on 2026-12-25 after the refused uploads (SHI-433).
BROKEN = {"uploading_phase": {"status": "error", "bytes_transferred": 0, "source_file_size": 0,
                              "errors": [{"code": 1363008, "message": "OIL Error[FILE_NOT_FOUND: 6]: File not found."}]},
          "processing_phase": {"status": "error"}}
ROW = dict(key=KEY, caption=CAPTION, id=1, title="t", series="s", duration_s=5.0)


class Hosting(Base):
    def test_without_a_bucket_nothing_is_consumed_or_sent_and_the_owner_is_told_once(self):
        e = self.e
        e.host = None
        e.approve()
        for _ in range(3):
            out = e.make_pub().advance(e.row())
            self.assertEqual(out["state"], "refused")
        self.assertIn("SHIFT_REEL_MEDIA_BUCKET", out["detail"])
        self.assertEqual([c for c in e.meta.calls if c["method"] == "POST"], [])
        self.assertIsNotNone(e.row())                                      # the approval still stands
        self.assertEqual(len([o for o in e.store.pending_outbox() if o["kind"] == "notice"]), 1)

    def test_the_file_leaves_the_bucket_when_meta_has_it_or_the_reel_failed(self):
        for statuses, state in ((["IN_PROGRESS", "FINISHED"], "published"), (["ERROR"], "failed"), (["EXPIRED"], "failed")):
            e = Env(self)
            e.meta.statuses = statuses
            e.approve()
            self.assertEqual(e.pub.advance(e.row())["state"], state)
            self.assertEqual((e.meta.bucket, len(e.host.deleted)), ({}, 1), state)

    def test_the_file_stays_while_meta_may_still_be_downloading_and_goes_later(self):
        e = self.e
        e.meta.statuses = ["IN_PROGRESS"] * 5 + ["FINISHED"]
        e.approve()
        row = e.row()
        self.assertEqual(e.pub.advance(row)["state"], "wait")
        self.assertEqual(len(e.meta.bucket), 1)
        self.assertEqual(e.make_pub().advance(row)["state"], "published")
        self.assertEqual((e.meta.bucket, e.meta.count("host"), e.meta.count("container")), ({}, 1, 1))

    def test_a_delete_that_fails_changes_nothing(self):
        e = self.e
        e.host.delete = lambda name: (_ for _ in ()).throw(ip.HostError("down", True))
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "published")

    def test_a_bucket_that_is_down_waits_and_one_that_refuses_tells_the_owner_once(self):
        for transient, state in ((True, "wait"), (False, "needs_human")):
            e = Env(self)
            e.host.error = ip.HostError("the bucket said no", transient)
            e.approve()
            row = e.row()
            for _ in range(2):
                self.assertEqual(e.make_pub().advance(row)["state"], state)
            self.assertEqual(e.meta.count("container"), 0)
            self.assertEqual(len([o for o in e.store.pending_outbox() if o["kind"] == "notice"]), 0 if transient else 1)
            e.host.error = None
            self.assertEqual(e.make_pub().advance(row)["state"], "published")      # nothing was closed

    def test_the_file_leaves_the_bucket_when_the_attempt_ends_in_any_other_way(self):
        def refused(e):
            e.meta.script["poll"] = [(400, {"error": {"message": "no", "code": 100}})]

        def published(e):
            e.meta.statuses = ["PUBLISHED"]

        def lapsed(e):
            e.meta.statuses = ["IN_PROGRESS"]
        for setup, state in ((refused, "failed"), (published, "needs_human"), (lapsed, "lapsed")):
            e = Env(self)
            setup(e)
            e.approve()
            row = e.row()
            out = e.pub.advance(row)
            if state == "lapsed":
                self.assertEqual((out["state"], len(e.meta.bucket)), ("wait", 1))
                e.clock.now = SLOT + 5 * HOUR
                out = e.make_pub().advance(row)
            self.assertEqual((out["state"], e.meta.bucket), (state, {}))

    def test_a_block_that_a_later_run_can_leave_keeps_the_file_meta_is_downloading(self):
        e = self.e
        e.meta.statuses = ["IN_PROGRESS"] * 5 + ["FINISHED"]
        e.approve()
        row = e.row()
        e.pub.advance(row)
        pub = e.make_pub()
        pub._account_id = lambda: (_ for _ in ()).throw(ip.Stop("refused", "the token cannot be read now"))
        self.assertEqual(pub.advance(row)["state"], "refused")
        self.assertEqual(len(e.meta.bucket), 1)
        self.assertEqual(e.make_pub().advance(row)["state"], "published")

    def test_answers_that_never_say_yes_or_no_stop_after_five_files(self):
        e = self.e
        e.meta.script["container"] = [(500, {"error": {"message": "boom", "error_subcode": 2207003}})] * 30
        e.approve()
        row = e.row()
        states = [e.make_pub().advance(row)["state"] for _ in range(8)]
        self.assertEqual(states, ["wait"] * 5 + ["failed"] * 3)
        self.assertEqual((e.meta.count("host"), e.meta.count("container"), e.meta.bucket), (5, 5, {}))
        notice = [o for o in e.store.pending_outbox() if o["kind"] == "notice"]
        self.assertEqual(len(notice), 1)
        self.assertIn("boom", notice[0]["text"])

    def test_every_name_in_the_bucket_is_new_and_says_nothing_about_the_reel(self):
        names = set()
        for _ in range(3):
            e = Env(self)
            e.approve()
            e.pub.advance(e.row())
            names.add(e.host.deleted[0])
        self.assertEqual(len(names), 3)
        for n in names:
            self.assertRegex(n, r"^[0-9a-f]{32,}\.mp4$")

    def test_a_signed_address_never_reaches_the_ledger_the_notices_or_the_output(self):
        leak = lambda e: e.host.signed[-1]
        for quote in (lambda u: u, lambda u: json.dumps(u.replace("&", "\\u0026")), lambda u: ip.urllib.parse.quote(u, safe=""),
                      lambda u: ip.urllib.parse.quote(ip.urllib.parse.quote(u, safe=""), safe=""), lambda u: u.replace("=", "\\u003d"),
                      lambda u: u.replace("=", "%3d").replace("X-Amz-", "x-amz-")):
            for step, state in (("container", "failed"), ("poll", "failed"), ("publish", "failed")):
                e = Env(self)
                real = e.meta._do

                def do(st, *a, e=e, step=step, quote=quote, real=real):
                    if st == step:
                        text = ("p" * 250) + quote(leak(e))
                        return (200, {"status_code": "ERROR", "status": text}) if step == "poll" else (400, {"error": {"message": text, "code": 100}})
                    return real(st, *a)
                e.meta._do = do
                e.approve()
                out = e.pub.advance(e.row())
                self.assertEqual(out["state"], state)
                blob = (e.dir / "ledger.jsonl").read_text() + json.dumps(e.store.pending_outbox()) + json.dumps(out)
                for secret in (SESSION, SIGNATURE, "ASIAEXAMPLE"):
                    self.assertNotIn(secret, blob, step)


class ContainerStates(Base):
    def advance(self, statuses=("FINISHED",), phases=None, text=""):
        e = Env(self)
        e.meta.statuses, e.meta.phases, e.meta.status_text = list(statuses), phases, text
        e.approve()
        return e, e.pub.advance(e.row())

    def test_an_error_meta_reports_ends_at_once_whatever_the_status_code_says(self):
        for status in ("IN_PROGRESS", "FINISHED"):
            e, out = self.advance([status], BROKEN)
            self.assertEqual((out["state"], e.meta.count("poll"), e.meta.count("publish"), e.sleeps), ("failed", 1, 0, []), status)
            for part in ("1363008", "media_publish", "--key"):
                self.assertIn(part, out["detail"])
            self.assertTrue([o for o in e.store.pending_outbox() if "1363008" in o["text"]])

    def test_the_bytes_of_a_download_are_not_a_condition(self):
        """With video_url Meta does not promise a transfer count, only the status code and its errors."""
        for phases in (None, {}, "odd", {"uploading_phase": {"status": "not_started", "bytes_transferred": 0}},
                       {"uploading_phase": {"status": "complete"}, "processing_phase": {"status": "complete"}}):
            e, out = self.advance(phases=phases)
            self.assertEqual((out["state"], e.meta.count("publish")), ("published", 1), phases)

    def test_a_long_processing_is_waited_for_in_later_runs_without_repeating_anything(self):
        e, out = self.advance(["IN_PROGRESS"] * 12 + ["FINISHED"])
        row = dict(ROW, video_path=str(e.video))
        states = [out["state"]] + [e.make_pub().advance(row)["state"] for _ in range(2)]
        self.assertEqual(states, ["wait", "wait", "published"])
        self.assertEqual((e.meta.count("host"), e.meta.count("container"), e.meta.count("publish")), (1, 1, 1))

    def test_an_error_meta_says_to_try_again_gets_one_new_container(self):
        for code in (2207001, 2207003, 2207032, 2207053):
            e = Env(self)
            e.meta.script["poll"] = [(200, {"status_code": "ERROR", "status": f"Error: failed with error code {code}"})]
            e.approve()
            self.assertEqual(e.pub.advance(e.row())["state"], "published", code)
            self.assertEqual((e.meta.count("container"), e.meta.count("publish"), e.meta.bucket), (2, 1, {}))

    def test_a_try_again_code_counts_wherever_the_container_says_it(self):
        for status in ("ERROR", "IN_PROGRESS"):
            e = Env(self)
            e.meta.script["poll"] = [(200, {"status_code": status, "video_status": {"processing_phase": {
                "status": "error", "errors": [{"code": 2207053, "message": "unknown upload error"}]}}})]
            e.approve()
            self.assertEqual(e.pub.advance(e.row())["state"], "published", status)
            self.assertEqual(e.meta.count("container"), 2)

    def test_a_refusal_meta_calls_transient_waits(self):
        for step in ("poll", "container"):
            e = Env(self)
            e.meta.script[step] = [(400, {"error": {"message": "try later", "code": 1, "is_transient": True}})]
            e.approve()
            row = e.row()
            self.assertEqual(e.pub.advance(row)["state"], "wait", step)
            self.assertEqual(e.make_pub().advance(row)["state"], "published", step)
            self.assertEqual(e.meta.count("publish"), 1)

    def test_the_second_error_is_final_and_a_restart_does_not_give_a_third_container(self):
        e = Env(self)
        e.meta.statuses, e.meta.status_text = ["ERROR"], "Error: 2207053"
        e.approve()
        row = e.row()
        pub, count = e.pub, [0]
        real = pub.ledger.append

        def dies(ev):
            real(ev)
            if ev["ev"] == "container_retry":
                raise Crash()
        pub.ledger.append = dies
        with self.assertRaises(Crash):
            pub.advance(row)
        out = e.make_pub().advance(row)
        self.assertEqual((out["state"], e.meta.count("container"), e.meta.count("publish")), ("failed", 2, 0))
        self.assertIn("2207053", out["detail"])

    def test_every_other_error_is_final_at_once(self):
        for text in ("", "Error: 2207026", "Error: 2207052", "Error: something new"):
            e, out = self.advance(["ERROR"], text=text)
            self.assertEqual((out["state"], e.meta.count("container"), e.meta.count("poll")), ("failed", 1, 1), text)
            self.assertIn(text, out["detail"])

    def test_a_refusal_of_the_container_with_a_try_again_subcode_gets_one_new_container(self):
        e = Env(self)
        e.meta.script["container"] = [(400, {"error": {"message": "timeout", "code": -2, "error_subcode": 2207003}})]
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "published")
        self.assertEqual((e.meta.count("container"), e.meta.bucket), (2, {}))

    def test_each_different_answer_of_the_container_is_in_the_ledger_once(self):
        e, _ = self.advance(["IN_PROGRESS", "IN_PROGRESS", "FINISHED"])
        states = [x["raw"] for x in e.events("container_state")]
        self.assertEqual(len(states), 2)
        self.assertIn("IN_PROGRESS", states[0])

    def test_a_container_of_the_old_transfer_that_finished_keeps_its_id(self):
        e = Env(self)
        e.approve()
        row = e.row()
        e.meta.crash = {("publish", "before")}
        with self.assertRaises(Crash):
            e.pub.advance(row)
        p = e.dir / "ledger.jsonl"
        lines = [json.loads(x) for x in p.read_text().splitlines()]
        for x in lines:
            if x["ev"] == "result" and x.get("step") == "container":
                x["uri"] = "https://rupload.facebook.com/ig-api-upload/v27.0/cont1"
        p.write_text("".join(json.dumps(x) + "\n" for x in lines))
        st = e.make_pub()._scan(lines[0]["key"], lines[0]["ver"])
        self.assertEqual((st.cid, st.finished, st.attempts), ("cont1", True, 1))

    def test_an_unfinished_container_of_the_old_transfer_is_dropped_not_waited_for(self):
        e = Env(self)
        e.approve()
        row = e.row()
        e.meta.crash = {("poll", "before")}
        with self.assertRaises(Crash):
            e.pub.advance(row)
        e.meta.crash = set()
        p = e.dir / "ledger.jsonl"
        lines = [json.loads(x) for x in p.read_text().splitlines()]
        for x in lines:
            if x["ev"] == "result" and x.get("step") == "container":
                x["uri"] = "https://rupload.facebook.com/ig-api-upload/v27.0/cont1"
        p.write_text("".join(json.dumps(x) + "\n" for x in lines))
        self.assertEqual(e.make_pub().advance(row)["state"], "published")
        self.assertEqual((e.meta.count("container"), e.meta.count("publish")), (2, 1))

    def test_a_container_already_published_by_someone_else_gets_no_second_publish(self):
        e, out = self.advance(["PUBLISHED"])
        self.assertEqual((out["state"], e.meta.count("publish")), ("needs_human", 0))

    def test_the_approval_window_still_rules_while_waiting(self):
        e = Env(self)
        e.meta.statuses = ["IN_PROGRESS", "FINISHED"]
        e.approve()
        e.pub.sleep = lambda s: setattr(e.clock, "now", SLOT + 3 * HOUR)
        self.assertEqual(e.pub.advance(e.row())["state"], "lapsed")
        self.assertEqual(e.meta.count("publish"), 0)

    def test_credentials_inside_the_diagnostic_are_redacted_and_it_is_bounded(self):
        for pad in (0, 270, 280, 290, 1480):
            leak = "x" * pad + f" {TOKEN} OAuth zz.other-credential access_token=abc123 EAAGm0PX4ZCpsBAOZBQx7YzT9 {APP_SECRET} " + "x" * 5000
            for phases in ({"uploading_phase": {"status": "error", "errors": [{"code": 1, "message": leak}]}},
                           {"uploading_phase": {"status": "error", "errors": [[leak], {"code": {"a": leak}}]}}):
                e, out = self.advance(["ERROR"], phases, leak)
                blob = (e.dir / "ledger.jsonl").read_text() + json.dumps(e.store.pending_outbox()) + json.dumps(out)
                for secret in (TOKEN[:8], APP_SECRET, "abc123", "EAAGm0PX4ZCpsBAOZBQx7YzT9", "other-credential"):
                    self.assertNotIn(secret, blob, pad)
                self.assertLess(len(out["detail"]), 3000)

    def test_odd_answers_to_the_status_and_publish_calls_stop_cleanly(self):
        for answer in ((200, ["x"]), (200, {"error": "text"}), (400, {"error": {"code": ["x"], "message": "m"}}), (500, "down")):
            e = Env(self)
            e.meta.script["poll"] = [answer]
            e.approve()
            self.assertIn(e.pub.advance(e.row())["state"], ("wait", "failed"), answer)
            self.assertEqual(e.meta.count("publish"), 0)
        e = Env(self)
        e.meta.script["publish"] = [(200, ["x"])]       # an unreadable yes: it may have been published, so it is watched, not resent
        e.approve()
        self.assertEqual(e.pub.advance(e.row())["state"], "needs_human")
        self.assertEqual(e.meta.count("publish"), 1)


class Bucket(unittest.TestCase):
    """The real client against a stand-in of boto3."""

    def host(self, fail=None):
        self.calls = []
        outer = self

        class Client:
            def __getattr__(self, name):
                def call(*a, **kw):
                    outer.calls.append((name, a, kw))
                    if fail:
                        raise fail
                    return "https://signed" if name == "generate_presigned_url" else {}
                return call
        return ip.MediaHost("us-east-1", "shift-reels", client=Client())

    def test_the_setting_names_region_and_bucket_and_anything_else_is_refused(self):
        h = ip.MediaHost.from_setting("us-east-1/shift-reels")
        self.assertEqual((h.region, h.bucket), ("us-east-1", "shift-reels"))
        for empty in (None, "", "  "):
            self.assertIsNone(ip.MediaHost.from_setting(empty))
        for bad in ("shift-reels", "us-east-1/", "us-east-1/a/b", "https://x/y", "us-east-1/UPPER"):
            with self.assertRaises(ValueError):
                ip.MediaHost.from_setting(bad)

    def test_the_object_is_checked_by_s3_against_the_approved_hash(self):
        h = self.host()
        sha = ip.hashlib.sha256(b"data").hexdigest()
        h.put("n.mp4", b"data", sha)
        name, _, kw = self.calls[0]
        self.assertEqual((name, kw["Bucket"], kw["Key"], kw["Body"], kw["ContentType"]), ("put_object", "shift-reels", "reels/n.mp4", b"data", "video/mp4"))
        self.assertEqual(ip.base64.b64decode(kw["ChecksumSHA256"]).hex(), sha)
        self.assertNotIn("ACL", kw)

    def test_the_address_is_read_only_and_short_lived(self):
        h = self.host()
        h.url("n.mp4")
        _, a, kw = self.calls[0]
        self.assertEqual((a[0], kw["Params"], kw["ExpiresIn"]), ("get_object", {"Bucket": "shift-reels", "Key": "reels/n.mp4"}, 3600))

    def test_failures_are_told_apart_and_carry_no_detail_of_the_request(self):
        class NoCredentialsError(Exception):
            pass

        class ClientError(Exception):
            def __init__(self, status, code):
                super().__init__(f"{code} {SESSION}")
                self.response = {"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}}
        for err, transient in ((ClientError(403, "AccessDenied"), False), (ClientError(404, "NoSuchBucket"), False),
                               (ClientError(503, "SlowDown"), True), (ConnectionError(SESSION), True),
                               (TimeoutError(SESSION), True), (NoCredentialsError(SESSION), False), (ValueError(SESSION), False)):
            with self.assertRaises(ip.HostError) as c:
                self.host(err).put("n", b"d", ip.hashlib.sha256(b"d").hexdigest())
            self.assertEqual(c.exception.transient, transient)
            self.assertNotIn(SESSION, str(c.exception))

    @unittest.skipUnless(importlib.util.find_spec("boto3"), "boto3 is not installed")
    def test_the_real_network_errors_are_transient_and_missing_credentials_are_not(self):
        from botocore import exceptions as b
        url = {"endpoint_url": "https://x"}
        for err, transient in ((b.EndpointConnectionError(**url), True), (b.ConnectTimeoutError(**url), True), (b.ReadTimeoutError(**url), True),
                               (b.ConnectionClosedError(**url), True), (b.NoCredentialsError(), False)):
            with self.assertRaises(ip.HostError) as c:
                self.host(err).put("n", b"d", ip.hashlib.sha256(b"d").hexdigest())
            self.assertEqual(c.exception.transient, transient, type(err).__name__)

    @unittest.skipUnless(importlib.util.find_spec("boto3"), "boto3 is not installed")
    def test_the_real_signature_is_for_the_regional_address_without_redirects(self):
        old = {k: os.environ.get(k) for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN")}
        os.environ.update(AWS_ACCESS_KEY_ID="AKIAEXAMPLEEXAMPLE12", AWS_SECRET_ACCESS_KEY="x" * 40, AWS_SESSION_TOKEN=SESSION)
        try:
            u = ip.MediaHost("sa-east-1", "shift-reels").url("n.mp4")
        finally:
            for k, v in old.items():
                os.environ.pop(k) if v is None else os.environ.__setitem__(k, v)
        self.assertTrue(u.startswith("https://shift-reels.s3.sa-east-1.amazonaws.com/reels/n.mp4?"), u.split("?")[0])
        self.assertIn("X-Amz-Algorithm=AWS4-HMAC-SHA256", u)
        self.assertIn("X-Amz-Expires=3600", u)


class HttpBodies(unittest.TestCase):
    def answer(self, code, raw):
        import urllib.error
        opener = type("O", (), {"open": lambda self, req, timeout: (_ for _ in ()).throw(
            urllib.error.HTTPError(req.full_url, code, "x", {}, io.BytesIO(raw)))})()
        old, ip.ig._OPENER = ip.ig._OPENER, opener
        try:
            return ip._http("POST", "https://graph.facebook.com/x", {}, {})
        finally:
            ip.ig._OPENER = old

    def test_a_body_that_is_not_json_is_kept(self):
        status, body = self.answer(400, b"<html>Request Entity Too Large</html>")
        self.assertEqual(status, 400)
        self.assertIn("Request Entity Too Large", body["error"]["message"])

    def test_a_json_body_that_is_not_an_object_is_kept(self):
        self.assertIn("boom", self.answer(400, b'["boom"]')[1]["error"]["message"])


class Failures(Base):
    def test_container_error_and_expired_stop_and_report_without_publishing(self):
        for status in ("ERROR", "EXPIRED"):
            e = Env(self)
            e.meta.statuses = [status]
            e.approve()
            out = e.pub.advance(e.row())
            self.assertEqual(out["state"], "failed", status)
            self.assertEqual(e.meta.count("publish"), 0)
            self.assertEqual(e.meta.count("container"), 1)
            self.assertTrue([o for o in e.store.pending_outbox() if o["kind"] == "notice"], status)
            again = e.pub.advance(dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
            self.assertEqual(again["state"], "failed")
            self.assertEqual(e.meta.count("container"), 1)

    def test_a_refused_ai_disclosure_stops_and_never_retries_without_it(self):
        e = Env(self)
        e.meta.script["container"] = [(400, {"error": {"message": "Param is_ai_generated is not supported", "code": 100}})]
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "failed")
        self.assertEqual(e.meta.count("container"), 1)
        self.assertTrue(all(c["params"].get("is_ai_generated") is True for c in e.meta.calls if c["step"] == "container"))

    def test_a_rate_limit_on_the_container_waits_and_resumes(self):
        e = Env(self)
        e.meta.script["container"] = [(429, {"error": {"message": "too many", "code": 4}})]
        e.approve()
        row = e.row()
        self.assertEqual(e.pub.advance(row)["state"], "wait")
        self.assertEqual(e.pub.advance(row)["state"], "published")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_a_definitive_rejection_of_the_publish_call_is_terminal(self):
        e = Env(self)
        e.meta.script["publish"] = [(400, {"error": {"message": "Media not ready", "code": 9007}})]
        e.approve()
        out = e.pub.advance(e.row())
        self.assertEqual(out["state"], "failed")
        self.assertEqual(e.meta.count("publish"), 1)

    def test_the_failed_notice_asks_for_a_new_key_not_a_new_approval_of_the_same_content(self):
        e = Env(self)
        e.meta.script["publish"] = [(400, {"error": {"message": "Media not ready", "code": 9007}})]
        e.approve()
        e.pub.advance(e.row())
        text = [o for o in e.store.pending_outbox() if o["kind"] == "notice"][0]["text"]
        self.assertIn("--key", text)
        self.assertNotIn("Ask for a new approval", text)
        self.assertIn("clave", text)

    def test_a_window_that_lapsed_before_publishing_publishes_nothing_and_proposes_again(self):
        e = Env(self)
        e.approve()
        row = e.row()
        e.meta.crash = {("container", "before")}
        with self.assertRaises(Crash):
            e.make_pub().advance(row)
        e.meta.crash = set()
        e.clock.now = SLOT + 5 * HOUR
        out = e.make_pub().advance(row)
        self.assertEqual(out["state"], "lapsed")
        self.assertEqual(e.meta.count("publish"), 0)


class Secrets(Base):
    def test_no_secret_in_the_ledger_the_database_the_notices_or_the_errors(self):
        e = Env(self)
        e.meta.script["publish"] = [(500, {"error": {"message": f"boom {TOKEN} and {APP_SECRET}"}})]
        e.approve()
        e.pub.advance(e.row())
        e.pub.advance(e.row() or dict(key=KEY, video_path=str(e.video), caption=CAPTION, id=1, title="t", series="s", duration_s=5.0))
        blob = (e.dir / "ledger.jsonl").read_text() + json.dumps(e.store.pending_outbox())
        with sqlite3.connect(e.dir / "approvals.db") as c:
            blob += json.dumps([list(r) for r in c.execute("select * from outbox")])
        for secret in (TOKEN, APP_SECRET):
            self.assertNotIn(secret, blob)

    def test_the_cli_prints_no_secret_and_is_disabled_by_default(self):
        e = Env(self)
        e.approve()
        out, err = io.StringIO(), io.StringIO()
        env = {"HERMES_HOME": str(e.dir), "SHIFT_DATA_DIR": str(e.dir), "META_ACCESS_TOKEN": TOKEN, "SHIFT_REEL_APPROVER_ID": str(OWNER)}
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = ip.main(["advance"], environ=env, transport=e.meta, clock=e.clock)
        self.assertNotEqual(rc, 0)
        self.assertNotIn(TOKEN, out.getvalue() + err.getvalue())
        self.assertIn("META_PUBLISH_ENABLED", out.getvalue() + err.getvalue())
        self.assertEqual(e.meta.calls, [])

    def test_the_ledger_is_private(self):
        e = Env(self)
        e.approve()
        e.pub.advance(e.row())
        self.assertEqual((e.dir / "ledger.jsonl").stat().st_mode & 0o777, 0o600)


class Adapter(unittest.TestCase):
    def test_the_read_adapter_still_cannot_write(self):
        src = (SCRIPTS / "shift-instagram-meta.py").read_text()
        for word in ("media_publish", "video_url"):
            self.assertNotIn(word, src)

    def test_the_publisher_keeps_its_own_graph_version(self):
        self.assertEqual(ip.PUBLISH_VERSION, "v27.0")
        self.assertEqual(ig.VERSION, "v22.0")


if __name__ == "__main__":
    unittest.main()

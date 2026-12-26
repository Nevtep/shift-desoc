#!/usr/bin/env python3
"""Instagram reel publisher for @shiftdesoc (Meta Graph API, Instagram API with Unified Login). SHI-373.

    shift-instagram-publish.py advance     act on every approved reel whose slot has arrived and finish any publication in flight
    shift-instagram-publish.py status      what the ledger knows, one line per reel
    shift-instagram-publish.py check       the identity, permission and quota report, no write

Nothing is sent unless META_PUBLISH_ENABLED is exactly "true" (default: off). A reel is published only with a live approval
(shift-reel-approval.py) whose video and caption hashes still match the files, in the approved slot window, by a token that
passes the whole `check` of the read adapter for @shiftdesoc plus the publish scope. Every external step writes its intent to
an append-only ledger before it is sent and its result after, so a restart resumes from what is known and never publishes
twice: `media_publish` is sent at most once.

Meta downloads the video itself (`video_url`) from a private bucket, through an address signed for one object and one hour.
Sending the bytes to Meta (rupload) processes the video inside that request, and Meta ended
it after about 36 s three times out of three for a reel of 60 MB (SHI-434); here it downloads and processes on its own time and
the container says when it is ready.

The read adapter (shift-instagram-meta.py) stays read-only and on its own Graph version; this module owns the writes.
"""
import argparse
import base64
import contextlib
import fcntl
import hashlib
import importlib.util
import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
PUBLISH_VERSION = os.environ.get("META_PUBLISH_GRAPH_VERSION", "v27.0")
GRAPH = "https://graph.facebook.com"
PUBLISH_SCOPES = ("instagram_basic", "instagram_content_publish")
READBACK_FIELDS = "id,permalink,media_product_type,timestamp,caption,is_shared_to_feed"
POLLS, POLL_SECONDS = 5, 60.0
UNKNOWN_WINDOW_S, UNKNOWN_STEP_S = 90, 10   # how long an unknown media_publish outcome is watched; it is never sent again
DETAIL_CHARS = 300                # how much of each text of Meta is kept in a diagnosis
RAW_CHARS = 1500                  # and how much of a whole answer, in the ledger only
RATE_CODES = {4, 17, 32, 613}
# The errors Meta itself answers with "try again" or "generate a new container": the reel gets one new container, once.
TRY_AGAIN_CODES = {2207001, 2207003, 2207032, 2207053}
MAX_FILES = 5                     # containers of one approval, counting the ones Meta never confirmed or refused
URL_SECONDS = 3600                # Meta downloads when the container is created
DEFAULT_DIR = "/opt/data/instagram-publish"
MAX_VIDEO_BYTES = 300 * 1024 * 1024
READBACK_WINDOW_S = 48 * 3600   # how long the permalink readback of a published reel is retried before a human is asked


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ig = _load("shift_instagram_meta", "shift-instagram-meta.py")
ra = _load("shift_reel_approval", "shift-reel-approval.py")
cm = _load("shift_community_manager", "shift-community-manager.py")
MetaError = ig.MetaError


def enabled_from(environ):
    return environ.get("META_PUBLISH_ENABLED") == "true"


# -- the real transport ---------------------------------------------------------------------------------------------
def _http(method, url, params, headers):
    wire = {k: ("true" if v is True else "false" if v is False else str(v)) for k, v in params.items()}
    data, hdrs = None, dict(headers)
    if method == "GET":
        if wire:
            url = f"{url}?{urllib.parse.urlencode(wire)}"
    else:
        data = urllib.parse.urlencode(wire).encode()
        hdrs["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with ig._OPENER.open(req, timeout=60) as r:
            try:
                return r.status, json.loads(r.read().decode() or "{}")
            except ValueError:      # Meta may have acted: an answer that cannot be read is an unknown outcome, not a refusal
                return 0, {"error": {"message": f"HTTP {r.status} with an unreadable body"}}
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            body = json.loads(raw or "{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):     # not the shape Meta documents: keep what it said, it may be the only diagnosis
            body = {"error": {"message": f"HTTP {e.code}: {raw[:4000]}"}}
        return e.code, body
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return 0, {"error": {"message": f"network error: {e}"}}


# -- where Meta downloads the video from ------------------------------------------------------------------------------
class HostError(Exception):
    """The bucket did not take or give the file. `transient`: trying later may work; otherwise a person must look."""

    def __init__(self, message, transient):
        super().__init__(message)
        self.transient = transient


class MediaHost:
    """A private S3 bucket (infra/aws/hermes/reel-media.yaml). The credentials are the role of the server: none is stored."""

    def __init__(self, region, bucket, client=None):
        self.region, self.bucket, self._client = region, bucket, client

    @classmethod
    def from_setting(cls, value):
        """`<region>/<bucket>`, or None when it is not set."""
        value = (value or "").strip()
        if not value:
            return None
        m = re.fullmatch(r"([a-z]{2}(?:-[a-z]+)+-\d)/([a-z0-9][a-z0-9-]{1,61}[a-z0-9])", value)
        if not m:
            raise ValueError("SHIFT_REEL_MEDIA_BUCKET must be <region>/<bucket>")
        return cls(*m.groups())

    def _call(self, what, method, *args, **kw):
        try:
            if self._client is None:
                import boto3      # only a publication needs it
                from botocore.config import Config
                # The regional address: the global one answers with a redirect in a new bucket.
                self._client = boto3.client("s3", region_name=self.region, endpoint_url=f"https://s3.{self.region}.amazonaws.com",
                                            config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}, connect_timeout=10,
                                                          read_timeout=120, retries={"max_attempts": 3}))
            return getattr(self._client, method)(*args, **kw)
        except Exception as e:      # the text of the error may quote the request: only its code and type are kept
            answer = getattr(e, "response", None) or {}
            status = (answer.get("ResponseMetadata") or {}).get("HTTPStatusCode")
            code = (answer.get("Error") or {}).get("Code") or type(e).__name__
            network = {c.__name__ for c in type(e).__mro__} & {"ConnectionError", "HTTPClientError", "TimeoutError"}
            transient = bool(network) if status is None else status >= 500 or status == 429
            raise HostError(f"the media bucket could not {what} the video ({code})", transient) from None

    def put(self, name, data, sha):
        """S3 itself compares what it received with the approved SHA-256."""
        self._call("store", "put_object", Bucket=self.bucket, Key=f"reels/{name}", Body=data, ContentType="video/mp4",
                   ChecksumSHA256=base64.b64encode(bytes.fromhex(sha)).decode())

    def url(self, name):
        return self._call("sign", "generate_presigned_url", "get_object", Params={"Bucket": self.bucket, "Key": f"reels/{name}"},
                          ExpiresIn=URL_SECONDS)

    def delete(self, name):
        self._call("delete", "delete_object", Bucket=self.bucket, Key=f"reels/{name}")


# -- inspecting the file ----------------------------------------------------------------------------------------------
def moov_first(path):
    """True when the `moov` box comes before `mdat` (fast start), reading only the top-level box headers."""
    with open(path, "rb") as f:
        while True:
            head = f.read(8)
            if len(head) < 8:
                return False
            size, kind = int.from_bytes(head[:4], "big"), head[4:8]
            if kind == b"moov":
                return True
            if kind == b"mdat":
                return False
            if size == 1:
                size = int.from_bytes(f.read(8), "big")
                skip = size - 16
            elif size == 0:
                return False
            else:
                skip = size - 8
            if skip < 0:
                return False
            f.seek(skip, 1)


def inspect_file(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
                         capture_output=True, text=True, timeout=120, check=True).stdout
    info = json.loads(out)
    video = next((s for s in info["streams"] if s.get("codec_type") == "video"), {})
    audio = next((s for s in info["streams"] if s.get("codec_type") == "audio"), {})
    num, _, den = (video.get("avg_frame_rate") or "0/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 0.0
    return {"container": info["format"].get("format_name"), "video_codec": video.get("codec_name"), "audio_codec": audio.get("codec_name"),
            "width": video.get("width"), "height": video.get("height"), "fps": fps,
            "duration_s": float(info["format"].get("duration") or 0), "size_bytes": int(info["format"].get("size") or Path(path).stat().st_size),
            "pix_fmt": video.get("pix_fmt"), "sample_rate": int(audio.get("sample_rate") or 0), "channels": audio.get("channels") or 0,
            "moov_first": moov_first(path), "progressive": video.get("field_order") in (None, "progressive", "unknown")}


def file_problems(facts):
    p = []
    container = str(facts.get("container") or "")
    if "mp4" not in container and "mov" not in container:
        p.append(f"container is {container or 'unknown'}, it must be MP4 or MOV")
    if facts.get("video_codec") not in ("h264", "hevc"):
        p.append(f"video codec is {facts.get('video_codec')}, it must be H.264 or HEVC")
    if facts.get("audio_codec") not in (None, "aac"):
        p.append(f"audio codec is {facts.get('audio_codec')}, it must be AAC")
    if (facts.get("width") or 0) > 1920:
        p.append(f"width is {facts.get('width')}, the maximum is 1920")
    fps = facts.get("fps") or 0
    if not 23 <= fps <= 60:
        p.append(f"frame rate is {fps:g}, it must be between 23 and 60")
    duration = facts.get("duration_s") or 0
    if not 3 <= duration <= 900:
        p.append(f"duration is {duration:g} s, it must be between 3 s and 15 min")
    if (facts.get("size_bytes") or 0) > 300 * 1024 * 1024:
        p.append("file size is over 300 MB")
    if facts.get("pix_fmt") != "yuv420p":
        p.append(f"chroma subsampling must be 4:2:0 (pix_fmt yuv420p), it is {facts.get('pix_fmt')}")
    if (facts.get("sample_rate") or 0) > 48000:
        p.append(f"audio sample rate is {facts.get('sample_rate')}, the maximum is 48000")
    if (facts.get("channels") or 0) > 2:
        p.append(f"audio has {facts.get('channels')} channels, the maximum is 2")
    if not facts.get("moov_first"):
        p.append("the moov atom is not at the front of the file (encode with -movflags +faststart)")
    if not facts.get("progressive", True):
        p.append("the video is not progressive scan")
    return p


def caption_problems(caption):
    p = []
    if not caption.strip():
        p.append("the caption is empty")
    if len(caption) > 2200:
        p.append(f"the caption has {len(caption)} characters, the maximum is 2200")
    if len(re.findall(r"(?<!\w)#\w+", caption)) > 30:
        p.append("the caption has more than 30 hashtags")
    if len(re.findall(r"(?<!\w)@\w+", caption)) > 20:
        p.append("the caption has more than 20 mentions")
    return p


# -- the ledger -----------------------------------------------------------------------------------------------------
class Ledger:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    @contextlib.contextmanager
    def lock(self):
        fd = os.open(str(self.path) + ".lock", os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def append(self, record):
        fd = os.open(self.path, os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600)
        try:
            line = json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
            if self._ends_mid_line():     # a cut-off previous write: this record starts on its own line
                line = "\n" + line
            os.write(fd, line.encode())
            os.fsync(fd)
        finally:
            os.close(fd)
        os.chmod(self.path, 0o600)

    def _ends_mid_line(self):
        try:
            with open(self.path, "rb") as f:
                f.seek(0, 2)
                if f.tell() == 0:
                    return False
                f.seek(-1, 2)
                return f.read(1) != b"\n"
        except OSError:
            return False

    def _read(self):
        good, bad = [], []
        try:
            lines = self.path.read_text(errors="replace").splitlines()
        except OSError:
            return good, bad
        for x in lines:
            if not x.strip():
                continue
            try:
                rec = json.loads(x)
                if not isinstance(rec, dict) or "key" not in rec or "ev" not in rec:
                    raise ValueError("not a ledger record")
                good.append(rec)
            except ValueError:
                bad.append(x)
        return good, bad

    def events(self):
        """Every complete record. A line a power cut left half written is skipped here and reported by `unreadable`."""
        return self._read()[0]

    def unreadable(self):
        return self._read()[1]


class Stop(Exception):
    """Ends one advance with a state."""

    def __init__(self, state, detail="", **extra):
        super().__init__(detail)
        self.state, self.detail, self.extra = state, detail, extra


class Ended(Stop):
    """The attempt is over: no later run goes on with it."""


def classify(e):
    """transient (Meta may or may not have acted), ratelimit (it did not), rejected (a definitive no)."""
    if e.status in (0, None) or (e.status or 0) >= 500:
        return "transient"
    if e.status == 429 or e.code in RATE_CODES:
        return "ratelimit"
    return "rejected"


def try_later(e):
    """For the steps that are safe to repeat: everything but a definitive no, and also a refusal Meta itself calls transient."""
    return classify(e) != "rejected" or getattr(e, "is_transient", False)


def _dict(value):
    return value if isinstance(value, dict) else {}


def _int(value):
    try:
        return None if isinstance(value, bool) else int(value)
    except (TypeError, ValueError):
        return None


def _error_of(body):
    """The `error` of an answer as an object, whatever shape Meta gave it."""
    err = body.get("error")
    return err if isinstance(err, dict) else {} if err is None else {"message": err}


def container_problems(container):
    """The errors Meta lists in `video_status`. On 2026-12-25 it answered status_code FINISHED, and IN_PROGRESS for many
    minutes, together with them (SHI-433), so they count whatever the status code says."""
    video, out = _dict(container.get("video_status")), []
    for name in ("uploading_phase", "processing_phase", "publishing_phase"):
        phase = _dict(video.get(name))
        if phase.get("status") == "error":
            out.append(f"{name} error")
        errors = phase.get("errors") or phase.get("error") or []
        for err in errors if isinstance(errors, list) else [errors]:
            err = err if isinstance(err, dict) else {"message": err}
            out.append(f"{name}: {err.get('code', 'no code')} {err.get('message', '')}")
    return out


def try_again_code(text):
    """The first code in the text that Meta documents as worth a new container, or None."""
    return next((int(x) for x in re.findall(r"\b2207\d{3}\b", str(text)) if int(x) in TRY_AGAIN_CODES), None)


class Publisher:
    def __init__(self, token, app_id, app_secret, transport, store, ledger_path, analytics_path, clock=time.time, sleep=time.sleep,
                 inspect=inspect_file, enabled=False, host=None):
        self._token, self._secret, self._transport = token, app_secret, transport
        self.app_id, self.store, self.clock, self.sleep, self.inspect, self.enabled = app_id, store, clock, sleep, inspect, bool(enabled)
        self.host = host
        self.ledger, self.analytics_path = Ledger(ledger_path), str(analytics_path)
        self.reader = ig.Meta(token, app_id, app_secret, transport=lambda m, u, p, h: transport(m, u, p, h))

    # -- plumbing ---------------------------------------------------------------------------------------------------
    def _redact(self, text):
        for secret in (self._token, self._secret):
            if secret:
                for form in (secret, urllib.parse.quote(secret, safe=""), urllib.parse.quote_plus(secret)):
                    text = text.replace(form, "[redacted]")
        text = re.sub(r"\b(OAuth|Bearer)\s+[^\s\"',\\]+", r"\1 [redacted]", text)
        text = re.sub(r"\b(?:EAA|IG)[A-Za-z0-9_-]{20,}", "[redacted]", text)
        text = re.sub(r"(?i)x-amz-[^\s\"'<>]+", "x-amz-[redacted]", text)     # a signed address: all of its query, in any encoding
        return re.sub(r"((?:access|input)_token=)[^&\s\"']+", r"\1[redacted]", text)

    def _graph(self, method, path, params=None):
        headers = {"Authorization": f"Bearer {self._token}", "Accept": "application/json"}
        status, body = self._transport(method, f"{GRAPH}/{PUBLISH_VERSION}/{path}", dict(params or {}), headers)
        if not isinstance(body, dict):      # with a 200 it is an unknown outcome (status 0), never a refusal
            raise MetaError(f"HTTP {status} with an unexpected body", None, 0 if status == 200 else status)
        if status != 200 or "error" in body:
            err = _error_of(body)
            error = MetaError(self._redact(str(err.get("message", f"HTTP {status}")))[:4 * DETAIL_CHARS], _int(err.get("code")), status)
            error.subcode, error.is_transient = _int(err.get("error_subcode")), err.get("is_transient") is True
            raise error
        return body

    def _raw(self, body):
        return self._redact(json.dumps(body, ensure_ascii=False, default=str))[:RAW_CHARS]

    def _log(self, row, ver, ev, **fields):
        self.ledger.append({"ts": self.clock(), "key": row["key"], "ver": ver, "ev": ev, **fields})

    def _quota(self):
        body = self._graph("GET", f"{self._account}/content_publishing_limit", {"fields": "config,quota_usage"})
        try:
            item = body["data"][0]
            return int(item["quota_usage"]), int(item["config"]["quota_total"])
        except (KeyError, IndexError, TypeError, ValueError):
            raise MetaError("Meta returned a quota answer that could not be read")

    # -- offline validation -----------------------------------------------------------------------------------------
    def preflight(self, video, caption, quota=True):
        problems = file_problems(self.inspect(video)) + caption_problems(caption)
        if quota:
            try:
                self._account = self._account_id()
                usage, total = self._quota()
                if usage >= total:
                    problems.append(f"the publishing quota is used up ({usage} of {total} in 24 h)")
            except (MetaError, Stop) as e:
                problems.append(f"the publishing quota could not be read: {e}")
        return problems

    def _account_id(self):
        report = ig.check(self.reader, PUBLISH_SCOPES)
        if not report["ok"]:
            raise Stop("refused", "; ".join(report["problems"]))
        return report["account"]["id"]

    # -- state from the ledger --------------------------------------------------------------------------------------
    @staticmethod
    def _version(video_sha, caption_sha):
        return video_sha[:16] + caption_sha[:16]

    def _scan(self, key, ver):
        events = [e for e in self.ledger.events() if e.get("key") == key]
        other = [e for e in events if e["ver"] != ver]
        st = SimpleNamespace(cid=None, hosted=None, files=0, doubt="", retried=False, finished=False, attempts=0, published=None,
                             verified=None, registered=False, notified=False, pending=False, terminal=None, consumed=None, blocked=None,
                             other_published=any(e["ev"] == "published" for e in other),
                             other_open=False, content=False)
        opened = {}
        for e in other:
            v = opened.setdefault(e["ver"], {"intent": False, "closed": False})
            if e["ev"] == "intent" and e.get("step") == "publish":
                v["intent"] = True
            if e["ev"] == "published" or (e["ev"] == "terminal" and e.get("state") == "failed"):   # needs_human stays open
                v["closed"] = True
        st.other_open = any(v["intent"] and not v["closed"] for v in opened.values())
        old_transfer = False
        for e in (x for x in events if x["ver"] == ver):
            ev, step = e["ev"], e.get("step")
            if ev == "content":
                st.content = True
            elif ev == "intent" and step == "container":
                st.cid, st.finished = None, False
            elif ev == "result" and step == "container":
                st.cid, old_transfer = e.get("id"), bool(e.get("uri"))
            elif ev == "result" and step == "host":
                st.hosted, st.files = e.get("name"), st.files + 1
            elif ev == "container_unknown":
                st.doubt = e.get("detail", "")
            elif ev == "container_retry":
                st.cid, st.retried = None, True
            elif ev == "finished":
                st.finished = True
            elif ev == "intent" and step == "publish":
                st.attempts += 1
            elif ev == "published":
                st.published = e
            elif ev == "verified":
                st.verified = e
            elif ev == "registered":
                st.registered = True
            elif ev == "notified":
                st.notified = True
            elif ev == "notice_pending":
                st.pending = True
            elif ev == "terminal":
                st.terminal = e
            elif ev == "consumed":
                st.consumed = e
            elif ev == "withdrawn":
                st.consumed = None
            elif ev == "blocked":
                st.blocked = e
        if old_transfer and not st.finished and not st.attempts:
            st.cid = None      # an unfinished container of the old transfer (it had an upload address) never gets the file
        return st

    # -- the one entry point ----------------------------------------------------------------------------------------
    def advance(self, row):
        with self.ledger.lock():
            try:
                return self._advance(row)
            except Stop as s:
                return {"state": s.state, "detail": self._redact(s.detail), **s.extra}

    @staticmethod
    def _read_video(path):
        """One read of the file: the bytes, then everything else (hash, comparison, upload) works on those bytes."""
        try:
            with open(path, "rb") as f:
                size = os.fstat(f.fileno()).st_size
                if size > MAX_VIDEO_BYTES:
                    raise Stop("refused", f"the video size ({size} bytes) is over the {MAX_VIDEO_BYTES} byte cap")
                data = f.read(MAX_VIDEO_BYTES + 1)
        except OSError:
            raise Stop("refused", "the video file cannot be read")
        if len(data) > MAX_VIDEO_BYTES:
            raise Stop("refused", f"the video size is over the {MAX_VIDEO_BYTES} byte cap")
        return data

    def _ledger_doubt(self, key):
        """Why the ledger cannot say where this key stands, or None. A half-written line that names the key, or that names no
        key while this key has a step in flight, means the last event of the key is not known."""
        bad = self.ledger.unreadable()
        if not bad:
            return None
        if any(key in x for x in bad):
            return "the ledger has an unreadable line for this key (a cut-off write)"
        if any('"key"' not in x for x in bad):
            last = [e for e in self.ledger.events() if e.get("key") == key]
            if last and last[-1]["ev"] == "intent":
                return "the ledger has an unreadable line and this key had a step in flight (a cut-off write)"
        return None

    def _advance(self, row):
        try:
            self.store.check_video_path(row["video_path"])
        except self.store.ApprovalError as e:
            raise Stop("refused", str(e))
        doubt = self._ledger_doubt(row["key"])
        if doubt:
            raise Stop("needs_human", f"{doubt}; check the ledger and Instagram by hand before any retry")
        data = self._read_video(row["video_path"])
        video_sha, caption_sha = hashlib.sha256(data).hexdigest(), ra.sha256_text(row["caption"])
        ver = self._version(video_sha, caption_sha)
        st = self._scan(row["key"], ver)
        if st.other_published:
            raise Stop("refused", "this publication key already published other content; a new key is needed")
        if st.other_open:
            raise Stop("needs_human", "another version of this key started publishing and its outcome is unknown")
        if st.terminal:
            return {"state": st.terminal["state"], "detail": st.terminal.get("detail", "")}
        if st.published and st.verified and st.registered and st.notified:
            return {"state": "done", "media_id": st.published["media_id"], "permalink": st.published.get("permalink")}
        if st.published:    # read-only GETs and a local write: allowed with the flag off, it only gates new writes to Meta
            return self._complete(row, ver, st)
        if not self.enabled:
            raise Stop("refused", "META_PUBLISH_ENABLED is not true; nothing was sent")
        if self.host is None and not st.attempts and not st.finished:
            self._blocked(row, ver, st, "refused", "SHIFT_REEL_MEDIA_BUCKET is not set: Meta has nowhere to download the video from")
        if st.attempts:    # media_publish was sent (or was about to be) and its outcome is not recorded: watch, never resend
            self._account = self._account_id()
            return self._decide_unknown(row, ver, st)
        try:
            return self._attempt(row, ver, st, data, video_sha, caption_sha)
        except Ended:
            self._unhost(st)
            raise

    def _attempt(self, row, ver, st, data, video_sha, caption_sha):
        if st.consumed:
            self._resume_claim(row, ver, st)
        else:
            self._claim(row, ver, st, video_sha, caption_sha)
        self._log_content(row, ver, st, video_sha, caption_sha)
        if not st.cid:
            problems = file_problems(self.inspect(row["video_path"])) + caption_problems(row["caption"])
            if problems:
                self._blocked(row, ver, st, "needs_human", "; ".join(problems))
        try:
            self._account = self._account_id()
        except Stop as s:
            self._blocked(row, ver, st, "refused", s.detail)
        if not st.cid:
            self._quota_gate(row, ver, st)
        while not st.finished:
            if not st.cid:
                self._create_container(row, ver, st, data, video_sha)
            if st.cid:
                self._await_container(row, ver, st)
        return self._publish(row, ver, st)

    # -- the approval -----------------------------------------------------------------------------------------------
    def _withdraw(self, row, ver, why):
        self._log(row, ver, "withdrawn", detail=why)
        raise Ended("lapsed" if "window" in why else "refused", why)

    def _log_content(self, row, ver, st, video_sha, caption_sha):
        """What was approved, in the ledger, so the reel can be resumed without the database row. Written before `consumed`."""
        if st.content:
            return
        self._log(row, ver, "content", video_sha=video_sha, caption_sha=caption_sha, request_id=row.get("id"),
                  video_path=str(row["video_path"]), caption=row["caption"], title=row.get("title"), series=row.get("series"),
                  duration_s=row.get("duration_s"))
        st.content = True

    def _claim(self, row, ver, st, video_sha, caption_sha):
        """Consume the approval before the first external step that matters; if it is not 'approved' any more, send nothing."""
        try:
            approval = self.store.valid_approval(row["key"], row["video_path"], row["caption"], video_sha=video_sha)
        except self.store.NotYet:
            raise Stop("wait", "the approved slot has not arrived")
        except self.store.Lapsed as e:
            self.store.tick()
            raise Stop("lapsed", str(e))
        except self.store.ApprovalError as e:
            raise Stop("refused", str(e))
        self._log_content(row, ver, st, video_sha, caption_sha)
        self._log(row, ver, "consumed", approval_id=approval["id"])
        st.consumed = {"approval_id": approval["id"]}
        if not self.store.consume(approval["id"]):
            self._withdraw(row, ver, "the approval was withdrawn (superseded, renewed, retired or expired) before it could be used")

    def _resume_claim(self, row, ver, st):
        """The ledger says the approval was claimed: heal a crash before the database line, and check it still stands."""
        approval_id = st.consumed["approval_id"]
        status, window = self.store.approval_status(approval_id)
        if status == "approved":
            if not self.store.consume(approval_id):
                self._withdraw(row, ver, "the approval was withdrawn before it could be used")
            status, window = self.store.approval_status(approval_id)
        if status not in ("consumed", "published"):
            self._withdraw(row, ver, f"the approval is {status} and no longer allows publishing")
        if not window:
            self._withdraw(row, ver, "the approval window (expiry or slot) closed before the reel was published")

    # -- steps ------------------------------------------------------------------------------------------------------
    def _blocked(self, row, ver, st, state, detail):
        detail = self._redact(detail)
        if not st.blocked or st.blocked.get("detail") != detail:
            self._log(row, ver, "blocked", detail=detail)
            self.store.notice(row["id"], f"⏸️ El reel «{row.get('title') or row['key']}» no se publicó: {detail}")
        raise Stop(state, detail)

    def _terminal(self, row, ver, state, detail):
        detail = self._redact(detail)
        self._log(row, ver, "terminal", state=state, detail=detail)
        self.store.notice(row["id"], f"❌ El reel «{row.get('title') or row['key']}» quedó detenido ({state}): {detail}\n"
                                     "No se reintenta solo; el material y el historial se conservan.")
        raise Ended(state, detail)

    def _quota_gate(self, row, ver, st):
        self._log(row, ver, "intent", step="quota")
        try:
            usage, total = self._quota()
        except MetaError as e:
            self._blocked(row, ver, st, "needs_human", f"the publishing quota could not be read: {e}")
        self._log(row, ver, "result", step="quota", usage=usage, total=total)
        if usage >= total:
            self._blocked(row, ver, st, "needs_human", f"the publishing quota is used up ({usage} of {total} in 24 h)")

    def _host_file(self, row, ver, st, data, video_sha):
        """Store the approved bytes under a new random name and return the address Meta downloads them from."""
        name, began = f"{secrets.token_hex(16)}.mp4", self.clock()
        self._log(row, ver, "intent", step="host", name=name)
        try:
            self.host.put(name, data, video_sha)
            url = self.host.url(name)
        except HostError as e:
            if e.transient:
                raise Stop("wait", str(e))
            self._blocked(row, ver, st, "needs_human", str(e))
        self._log(row, ver, "result", step="host", name=name, sent_sha=video_sha, sent_bytes=len(data), seconds=round(self.clock() - began, 1))
        st.hosted, st.files = name, st.files + 1
        return url

    def _unhost(self, st):
        """Best effort: the bucket deletes by itself, after a day, what is left."""
        if st.hosted and self.host:
            with contextlib.suppress(HostError):
                self.host.delete(st.hosted)
            st.hosted = None

    def _retry_or_fail(self, row, ver, st, code, detail):
        """After an error of the container: one new container when Meta says to try again, otherwise the end. Both are safe,
        media_publish was not sent."""
        self._unhost(st)
        if code and not st.retried:
            self._log(row, ver, "container_retry", code=code, detail=self._redact(detail))
            st.cid, st.retried = None, True
            return
        self._terminal(row, ver, "failed", f"{detail}. media_publish was not sent and nothing was published. A new attempt needs a new "
                                           "request with a different key (shift-reel-approval.py request --key <otra clave>)")

    def _create_container(self, row, ver, st, data, video_sha):
        if st.files >= MAX_FILES:
            self._retry_or_fail(row, ver, st, None, f"Meta did not confirm any of {st.files} containers. The last answer: {st.doubt}")
        url = self._host_file(row, ver, st, data, video_sha)
        self._log(row, ver, "intent", step="container")
        params = {"media_type": "REELS", "video_url": url, "share_to_feed": False, "is_ai_generated": True, "caption": row["caption"]}
        try:
            body = self._graph("POST", f"{self._account}/media", params)
        except MetaError as e:
            kind, subcode = classify(e), getattr(e, "subcode", None)
            if not try_later(e):
                return self._retry_or_fail(row, ver, st, subcode if subcode in TRY_AGAIN_CODES else None,
                                           f"Meta refused the container: {e} (code {e.code}, subcode {subcode})")
            self._unhost(st)      # whatever Meta did with it, this container is not used: the next run makes another
            self._log(row, ver, "container_unknown", detail=self._redact(str(e))[:DETAIL_CHARS])
            raise Stop("wait", f"container not created ({kind}): {e}")
        if not body.get("id"):
            self._retry_or_fail(row, ver, st, None, "Meta did not return a container id")
        st.cid = body["id"]
        self._log(row, ver, "result", step="container", id=st.cid)

    def _status(self, cid):
        return self._graph("GET", cid, {"fields": "status_code"}).get("status_code")

    def _container(self, cid):
        """The container with the error Meta explains in `status` and the phases of the video, not only its status code."""
        return self._graph("GET", cid, {"fields": "status_code,status,video_status"})

    def _describe(self, container):
        parts = [f"the container ended as {container.get('status_code')}", str(container.get("status") or ""), *container_problems(container)]
        return "; ".join(self._redact(p)[:DETAIL_CHARS] for p in parts[:6] if p)

    def _read_container(self, row, ver, st):
        try:
            return self._container(st.cid)
        except MetaError as e:
            if not try_later(e):
                self._terminal(row, ver, "failed", f"Meta refused the status request: {e}")
            raise Stop("wait", f"container status unreadable: {e}")

    def _await_container(self, row, ver, st):
        """Leave the container finished, or without id (a new one is needed), or stop. Processing takes as long as it takes: after
        POLLS readings the next run goes on reading. An error is never waited for."""
        seen = None
        for i in range(POLLS):
            box = self._read_container(row, ver, st)
            status = box.get("status_code")
            if self._raw(box) != seen:
                seen = self._raw(box)
                self._log(row, ver, "container_state", raw=seen)
            if status == "PUBLISHED":     # this run never sent media_publish, so it must not send it now
                self._terminal(row, ver, "needs_human", "the container is already PUBLISHED and this publisher did not send media_publish; "
                                                        "check Instagram by hand")
            problems = container_problems(box)
            if status in ("ERROR", "EXPIRED") or problems:
                return self._retry_or_fail(row, ver, st, try_again_code([box.get("status"), *problems]), self._describe(box))
            if status == "FINISHED":
                self._log(row, ver, "finished")
                st.finished = True
                self._unhost(st)
                return
            if i < POLLS - 1:
                self.sleep(POLL_SECONDS)
        raise Stop("wait", "Meta is still processing the video")

    def _recent_match(self, row):
        body = self._graph("GET", f"{self._account}/media", {"fields": "id,permalink,media_product_type,timestamp,caption", "limit": 25})
        known = {e.get("media_id") for e in self.ledger.events() if e["ev"] == "published"}
        hits = [m for m in body.get("data", []) if m.get("caption") == row["caption"] and m.get("media_product_type") == "REELS"
                and m.get("id") not in known]
        return hits

    def _publish(self, row, ver, st):
        approval_id = st.consumed["approval_id"]
        if not self.store.commit(approval_id):     # the last gate: still claimed by this run, inside the expiry and slot window
            self._withdraw(row, ver, "the approval window (expiry or slot) closed or the approval was withdrawn before media_publish")
        self._log(row, ver, "intent", step="publish", attempt=1)
        try:
            body = self._graph("POST", f"{self._account}/media_publish", {"creation_id": st.cid})
        except MetaError as e:
            kind = classify(e)
            self._log(row, ver, "result", step="publish", ok=False, kind=kind, detail=self._redact(str(e)))
            if kind != "transient":     # Meta answered with a definite error: it did not publish, and it is not sent again
                self._terminal(row, ver, "failed", f"Meta refused to publish ({kind}): {e}. It is not retried: a new approval of the same content never sends it again; a new request with a different key (shift-reel-approval.py request --key <otra clave>) is needed")
            st.attempts += 1
            return self._decide_unknown(row, ver, st)
        self._log(row, ver, "result", step="publish", ok=True)
        self._log(row, ver, "published", media_id=body.get("id"), permalink=None, timestamp=None, config_issue=body.get("config_issue"))
        return self._complete(row, ver, self._scan(row["key"], ver))

    def _decide_unknown(self, row, ver, st):
        """media_publish may or may not have reached Meta. Watch the container and the recent media for a bounded time; if the
        media shows up it was published, if it cannot be decided a human decides. It is never sent a second time."""
        waited, last = 0, "not seen"
        while True:
            found = None
            try:
                status = self._status(st.cid)
                if status in ("ERROR", "EXPIRED"):
                    self._terminal(row, ver, "failed", f"the container ended as {status}; nothing was published")
                last = f"container {status}"
            except MetaError as e:
                last = f"container status unreadable: {self._redact(str(e))}"
            try:
                hits = self._recent_match(row)
                if len(hits) > 1:
                    self._terminal(row, ver, "needs_human", f"{len(hits)} recent reels match the caption; check Instagram by hand")
                found = hits[0] if hits else None
            except MetaError as e:
                last = f"recent media unreadable: {self._redact(str(e))}"
            if found:
                self._log(row, ver, "published", media_id=found["id"], permalink=found.get("permalink"), timestamp=found.get("timestamp"),
                          config_issue=None, reconciled=True)
                return self._complete(row, ver, self._scan(row["key"], ver))
            if waited >= UNKNOWN_WINDOW_S:
                break
            self.sleep(UNKNOWN_STEP_S)
            waited += UNKNOWN_STEP_S
        self._terminal(row, ver, "needs_human", f"media_publish was sent and its outcome could not be decided in {UNKNOWN_WINDOW_S} s ({last}); "
                                                "check Instagram by hand. It will not be sent again")

    # -- after publishing -------------------------------------------------------------------------------------------
    def _complete(self, row, ver, st):
        """After media_publish: read the media back for its permalink and feed flag. The reel is finished (registered for the
        metrics, final notice sent) only once Meta has given a permalink; until then it stays in unfinished() and the readback is
        retried on every run, for READBACK_WINDOW_S, then a human decides. media_publish is never sent again here."""
        media_id = st.published["media_id"]
        permalink, stamp = st.published.get("permalink"), st.published.get("timestamp")
        shared, verified = None, False
        if st.verified:
            shared, permalink, stamp, verified = st.verified.get("shared"), st.verified.get("permalink") or permalink, \
                st.verified.get("timestamp") or stamp, bool(st.verified.get("permalink"))
        if not verified:
            try:
                self._account = getattr(self, "_account", None) or self._account_id()
                item = self._graph("GET", media_id, {"fields": READBACK_FIELDS})
                if not item.get("permalink"):
                    raise MetaError("the readback has no permalink")
                permalink, stamp, shared = item["permalink"], item.get("timestamp") or stamp, item.get("is_shared_to_feed")
                self._log(row, ver, "verified", shared=shared, permalink=permalink, timestamp=item.get("timestamp"))
                verified = True
            except (MetaError, Stop) as e:
                self._log(row, ver, "readback_failed", detail=self._redact(str(e)))
                if self.clock() - st.published.get("ts", self.clock()) >= READBACK_WINDOW_S:
                    self._terminal(row, ver, "needs_human", f"the media {media_id} is published but its permalink could not be read "
                                   f"in {READBACK_WINDOW_S // 3600} h, so it is not registered for the metrics; check it on Instagram "
                                   "and register it by hand. media_publish will not be sent again")
        if permalink and not st.registered:
            self._register(row, media_id, permalink, stamp)
            self._log(row, ver, "registered", media_id=media_id)
            st.registered = True
        if verified and permalink and not st.notified:
            self.store.notice(row["id"], self._notice(row, media_id, permalink, shared, True, st.published.get("config_issue")))
            self._log(row, ver, "notified")
        elif not verified and not st.pending:
            self.store.notice(row["id"], self._notice(row, media_id, permalink, shared, False, st.published.get("config_issue")))
            self._log(row, ver, "notice_pending")
        return {"state": "published", "media_id": media_id, "permalink": permalink, "verified": verified}

    def _notice(self, row, media_id, permalink, shared, verified, config_issue):
        lines = [f"✅ Reel publicado en @shiftdesoc: «{row.get('title') or row['key']}»"]
        if row.get("series"):
            lines.append(f"Serie: {row['series']}")
        lines.append(f"Enlace: {permalink or 'todavía no disponible'}")
        lines.append(f"Estado: publicado (id {media_id})")
        if not verified:
            lines = [lines[0], "Estado: publicado (id %s), el enlace todavía no está disponible y falta registrarlo para las métricas." % media_id,
                     f"Enlace: {permalink or 'todavía no disponible'}",
                     "Voy a leer el enlace de nuevo en las próximas ejecuciones y te aviso cuando quede verificado y registrado."]
            if config_issue:
                lines.append(f"⚠️ Aviso de Meta: {config_issue}")
            return "\n".join(lines)
        elif shared is False:
            lines.append("Distribución: is_shared_to_feed=false, Meta confirma que no se compartió en el feed.")
        elif shared is True:
            lines.append("⚠️ Distribución: is_shared_to_feed=true, Meta lo compartió en el feed y no era lo pedido.")
        else:
            lines.append("Distribución: Meta no devolvió is_shared_to_feed, no se puede verificar desde la API.")
        if config_issue:
            lines.append(f"⚠️ Aviso de Meta: {config_issue}")
        lines.append("Métricas: quedó registrado para el seguimiento a 24 h, 72 h, 7 d y 30 d.")
        return "\n".join(lines)

    def _register(self, row, media_id, permalink, stamp=None):
        """Add the reel to the analytics store, keyed by the media id: a second call (a re-run, a crash before the ledger line)
        finds the key and adds nothing."""
        when = None
        if stamp:
            try:
                when = datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).astimezone(timezone.utc)
            except ValueError:
                when = None
        when = when or datetime.fromtimestamp(self.clock(), timezone.utc)
        an = ig._analytics()
        path = self.analytics_path
        with an._store_lock(path):
            store = an.load_store(path)
            an.try_add(store, {"id": media_id, "format": "reel", "series": row.get("series"), "topic": row.get("title"),
                               "duration_sec": row.get("duration_s"), "url": permalink, "published_at": when.isoformat(),
                               "caption_start": (row.get("caption") or "").strip()[:60]})
            an.save_store(store, path)

    # -- work in flight, for the cron ------------------------------------------------------------------------------
    def unfinished(self):
        """Rows for reels whose approval was consumed and that are not closed: closed means terminal, withdrawn, or the final
        notice sent (which needs a verified permalink). A `consumed` with no `content` line (an older ledger, a crash) is rebuilt
        from the approval database; if the database has nothing for it, it ends in needs_human instead of being dropped."""
        rows, consumed, closed = {}, {}, set()
        for e in self.ledger.events():
            k = (e["key"], e["ver"])
            if e["ev"] == "content":
                rows[k] = {"key": e["key"], "id": e.get("request_id"), "video_path": e["video_path"], "caption": e["caption"],
                           "title": e.get("title"), "series": e.get("series"), "duration_s": e.get("duration_s")}
            elif e["ev"] == "consumed":
                consumed[k] = e.get("approval_id")
                closed.discard(k)
            elif e["ev"] in ("terminal", "notified", "withdrawn"):
                closed.add(k)
        out = [r for k, r in rows.items() if k in consumed and k not in closed]
        for k, approval_id in consumed.items():
            if k in rows or k in closed:
                continue
            req = self.store.request_for_approval(approval_id)
            if req is None:
                with self.ledger.lock():
                    self._log({"key": k[0]}, k[1], "terminal", state="needs_human",
                              detail=f"the approval {approval_id} was consumed but the ledger has no content and the database has no request")
                print(f"needs_human: {k[0]}: consumed approval {approval_id} has no content and no database request", file=sys.stderr)
                continue
            out.append(req)
        return out


# -- command line -------------------------------------------------------------------------------------------------------
def main(argv, environ=None, transport=_http, clock=time.time):
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["advance", "status", "check"])
    args = ap.parse_args(argv)
    data = Path(environ.get("SHIFT_DATA_DIR", DEFAULT_DIR))
    if args.cmd == "status":
        for key, ver, last in sorted({(e["key"], e["ver"], e["ev"]) for e in Ledger(data / "ledger.jsonl").events()}):
            print(key, ver[:8], last)
        return 0
    if args.cmd == "advance" and not enabled_from(environ):
        print("META_PUBLISH_ENABLED is not true: no new reel is sent; reels already published are still read back", file=sys.stderr)
    settings = ig._settings(environ)
    token = settings.get("META_ACCESS_TOKEN")
    if not token:
        print("refused: META_ACCESS_TOKEN is not set (see docs/instagram-meta.md)", file=sys.stderr)
        return 2
    problem = ig._credentials_problem(token, settings.get("META_APP_ID"), settings.get("META_APP_SECRET"))
    if problem:
        print(f"refused: {problem}", file=sys.stderr)
        return 2
    who = cm.resolve(environ, reader=lambda name: _env_value(environ, name))
    if who.id is None:
        print(f"refused: {who.problem}", file=sys.stderr)
        return 2
    store = ra.Store(data / "approvals.db", data / "approval.key", approver_id=who.id, clock=clock,
                     allowed_dirs=ra.allowed_dirs_from(environ))
    try:
        host = MediaHost.from_setting(environ.get("SHIFT_REEL_MEDIA_BUCKET") or _env_value(environ, "SHIFT_REEL_MEDIA_BUCKET"))
    except ValueError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    pub = Publisher(token, settings.get("META_APP_ID"), settings.get("META_APP_SECRET"), transport, store, data / "ledger.jsonl",
                    environ.get("SHIFT_ANALYTICS_STORE", ig._analytics().DEFAULT_STORE), clock=clock, enabled=enabled_from(environ), host=host)
    if args.cmd == "check":
        report = ig.check(pub.reader, PUBLISH_SCOPES)
        print(json.dumps(report, indent=1, default=str))
        return 0 if report["ok"] else 1
    return run_advance(store, pub)


def run_advance(store, pub):
    """Advance every due or unfinished reel. One reel that raises prints an error line for its key and the loop goes on."""
    rc, seen = 0, set()
    for row in store.due() + pub.unfinished():
        ident = (row["key"], row["video_path"])
        if ident in seen:
            continue
        seen.add(ident)
        try:
            out = pub.advance(row)
        except Exception as e:     # noqa: BLE001 - isolate the row; BaseException (a crash) still ends the process
            redact = getattr(pub, "_redact", str)
            out = {"state": "error", "detail": redact(f"{type(e).__name__}: {e}")}
        print(json.dumps({"key": row["key"], **out}, ensure_ascii=False))
        if out["state"] in ("failed", "needs_human", "refused", "error"):
            rc = 1
    return rc


def _env_value(environ, name):
    return ig._env_file(environ.get("HERMES_HOME", "/opt/data")).get(name)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

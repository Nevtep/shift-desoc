#!/usr/bin/env python3
"""Read-only Instagram adapter for @shiftdesoc (Meta Graph API, Instagram API with Unified Login). SHI-372.

    shift-instagram-meta.py check              who the token is, effective scopes, expiry and the account it reaches
    shift-instagram-meta.py media [--limit N]  recent media with permalink, type and the feed flag when Meta returns it
    shift-instagram-meta.py insights MEDIA_ID  one media's metrics (null = not returned, 0 = a real zero)
    shift-instagram-meta.py track [--now ISO]  record the 24h, 72h, 7d and 30d snapshots that are due, in the analytics store

Read only by construction: `Meta.request` refuses any method but GET, and nothing here publishes, schedules or answers
anyone. The token (META_ACCESS_TOKEN) is read from the environment or $HERMES_HOME/.env; the credentials of the app that
issued it (META_APP_ID and META_APP_SECRET, needed by Meta to inspect it) from $HERMES_HOME/.meta-app.env, a file Hermes does
not load into its own process. The token travels in an Authorization header and is never printed (the one exception is Meta's `debug_token`, which takes it as
`input_token`). No network is used by the tests.
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

HOST = "https://graph.facebook.com"
VERSION = os.environ.get("META_GRAPH_VERSION", "v22.0")
REQUIRED_SCOPES = ("instagram_basic", "instagram_content_publish", "instagram_manage_insights",
                   "instagram_manage_comments", "instagram_manage_messages")
EXPECTED_USERNAME = "shiftdesoc"
# What each operation needs on top of a healthy token and the right account.
OPERATION_SCOPES = {"media": ("instagram_basic",), "insights": ("instagram_basic", "instagram_manage_insights"),
                    "track": ("instagram_basic", "instagram_manage_insights"), "link": ("instagram_basic",)}
MEDIA_FIELDS = "id,permalink,media_product_type,media_type,timestamp,caption,is_shared_to_feed"
# Meta's metric name -> the name in the analytics store. The reel metrics are the ones the official guide lists.
REEL_METRICS = {"reach": "reach", "views": "views", "likes": "likes", "comments": "comments", "shares": "shares",
                "saved": "saves", "ig_reels_avg_watch_time": "avg_watch_sec"}
FEED_METRICS = {"reach": "reach", "views": "views", "likes": "likes", "comments": "comments", "shares": "shares",
                "saved": "saves"}
MS_METRICS = {"ig_reels_avg_watch_time"}   # milliseconds in the API, seconds in the store


class MetaError(RuntimeError):
    def __init__(self, message, code=None, status=None):
        super().__init__(message)
        self.code, self.status = code, status

    @property
    def refusal(self):
        """Meta answered that it will not give this metric (HTTP 400 with code 100). Anything else (network, rate limit,
        server error, token problem) says nothing about the metric and must never be recorded as a missing one."""
        return self.status == 400 and self.code == 100


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Graph answers directly; following a redirect would carry the Authorization header to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(NoRedirect)


def _urllib_transport(method, url, params, headers):
    query = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{url}?{query}" if query else url, method=method, headers=headers)
    try:
        with _OPENER.open(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except ValueError:
            return e.code, {"error": {"message": f"HTTP {e.code}"}}
    except (urllib.error.URLError, TimeoutError) as e:
        return 0, {"error": {"message": f"network error: {e}"}}


class Meta:
    def __init__(self, token, app_id=None, app_secret=None, transport=_urllib_transport):
        self._token, self.app_id, self._secret, self._transport = token, app_id, app_secret, transport

    def _redact(self, text):
        for secret in (self._token, self._secret):
            if secret:
                for form in (secret, urllib.parse.quote(secret, safe=""), urllib.parse.quote_plus(secret), urllib.parse.quote(secret)):
                    text = text.replace(form, "[redacted]")
        return re.sub(r"((?:access|input)_token=)[^&\s\"']+", r"\1[redacted]", text)

    def request(self, method, path, params=None, token=None):
        if method != "GET":
            raise MetaError(f"read only adapter: {method} is not allowed")
        headers = {"Authorization": f"Bearer {token or self._token}", "Accept": "application/json"}
        status, body = self._transport(method, f"{HOST}/{VERSION}/{path}", dict(params or {}), headers)
        if status != 200 or "error" in body:
            err = body.get("error", {})
            raise MetaError(self._redact(str(err.get("message", f"HTTP {status}"))), err.get("code"), status)
        return body

    def get(self, path, params=None):
        return self.request("GET", path, params)

    def debug(self):
        """/debug_token: with the app secret an app token inspects the token; without it the token inspects itself."""
        if self.app_id and self._secret:
            body = self.request("GET", "debug_token", {"input_token": self._token}, token=f"{self.app_id}|{self._secret}")
            return body, "app token"
        return self.request("GET", "debug_token", {"input_token": self._token}), "token itself"


def assigned_accounts(m):
    """Ids of the Instagram accounts assigned to the token. Refuses a list it cannot read whole: a partial one could make an
    ambiguous token look like it reaches a single account."""
    body = m.get("me/assigned_instagram_accounts", {"fields": "id", "limit": 100})
    rows, paging = body.get("data"), body.get("paging") or {}
    if not isinstance(paging, dict) or not isinstance(rows, list) or not all(isinstance(r, dict) and r.get("id") for r in rows):
        raise MetaError("unexpected answer")
    if paging.get("next"):
        raise MetaError("the list is incomplete")
    return [str(r["id"]) for r in rows]


def check(m, required=REQUIRED_SCOPES):
    """The full health report. `ok` is true only when the token is valid and not expired, data access has not expired, every
    scope in `required` is granted and the token reaches exactly one account and that account is @shiftdesoc."""
    problems, report = [], {}
    try:
        body, how = m.debug()
    except MetaError as e:
        return {"ok": False, "problems": [f"the token could not be inspected: {e}"], "missing_scopes": list(REQUIRED_SCOPES)}
    d = body.get("data", {})
    report["debug_with"] = how
    report["type"] = d.get("type")
    report["application"] = d.get("application")
    report["app_id"] = d.get("app_id")
    if m.app_id and not d.get("app_id"):
        problems.append("Meta did not say which app issued the token, so META_APP_ID is not confirmed")
    elif m.app_id and str(d["app_id"]) != m.app_id:
        problems.append(f"the token was issued by app {d['app_id']}, not by META_APP_ID")
    granted = d.get("scopes") or sorted({g.get("scope") for g in d.get("granular_scopes", []) if g.get("scope")})
    report["scopes"] = sorted(granted)
    report["missing_scopes"] = [s for s in required if s not in granted]
    report["note"] = "only instagram_basic and instagram_manage_insights are used; the other scopes are reported, not exercised"
    if not d.get("is_valid"):
        problems.append("the token is not valid")
    exp = d.get("expires_at", 0)
    if exp:
        left = int((exp - time.time()) // 86400)
        report["expires"] = datetime.fromtimestamp(exp, timezone.utc).isoformat()
        report["days_left"] = left
        if left < 0:
            problems.append("the token has expired")
    else:
        report["expires"] = "does not expire"
    if "data_access_expires_at" in d:
        report["data_access_expires_at"] = d["data_access_expires_at"]
        if d["data_access_expires_at"] and d["data_access_expires_at"] < time.time():
            problems.append("data access has expired")
    if report["missing_scopes"]:
        problems.append("missing scopes: " + ", ".join(report["missing_scopes"]))
    # Meta leaves `target_ids` out when the scope covers every asset shared with the app, so a missing list is not "no
    # account": the assigned accounts have to be asked for. An empty list that Meta does send is taken at its word.
    listed = [g["target_ids"] for g in d.get("granular_scopes", []) if g.get("scope") == "instagram_basic" and g.get("target_ids") is not None]
    targets, unread = {str(t) for ids in listed for t in ids}, None
    report["account_source"] = "granular_scopes"
    if not listed and d.get("is_valid") and "instagram_basic" in granted:
        report["account_source"] = "assigned_instagram_accounts"
        try:
            targets = set(assigned_accounts(m))
        except MetaError as e:
            unread = f"the assigned accounts could not be read: {e}"
    report["account"] = None
    report["reachable_accounts"] = None if unread else len(targets)
    if unread:
        problems.append(unread)
    elif not targets:
        problems.append("no Instagram account is reached by instagram_basic")
    elif len(targets) > 1:
        problems.append(f"ambiguous: the token reaches {len(targets)} Instagram accounts; it must reach only @{EXPECTED_USERNAME}")
    else:
        (account_id,) = targets   # exactly one: unpacking, never a pick
        try:
            who = m.get(account_id, {"fields": "id,username"})
            if str(who.get("id")) != str(account_id):
                problems.append("the account returned by Meta is not the one the token reaches")
            elif str(who.get("username", "")).lower() != EXPECTED_USERNAME:
                problems.append(f"wrong account: the token reaches @{who.get('username')}, expected @{EXPECTED_USERNAME}")
            else:
                report["account"] = {"id": who.get("id"), "username": who.get("username")}
        except MetaError as e:
            problems.append(f"the account could not be read: {e}")
    report["problems"], report["ok"] = problems, not problems
    return report


def list_media(m, account_id, limit=25):
    body = m.get(f"{account_id}/media", {"fields": MEDIA_FIELDS, "limit": limit})
    return [{"id": i.get("id"), "permalink": i.get("permalink"), "media_product_type": i.get("media_product_type"), "media_type": i.get("media_type"),
             "timestamp": i.get("timestamp"), "caption": i.get("caption"), "is_shared_to_feed": i.get("is_shared_to_feed")}
            for i in body.get("data", [])]


def _value(item):
    if "total_value" in item:
        return item["total_value"].get("value")
    values = item.get("values") or []
    return values[0].get("value") if values else None


def media_insights(m, media_id, product_type):
    """(metrics keyed by the store names, names Meta did not return). Asks for all metrics first and, if Meta refuses
    the set, one by one so a single unsupported metric cannot hide the others."""
    wanted = REEL_METRICS if product_type == "REELS" else FEED_METRICS
    metrics = {store: None for store in wanted.values()}
    got = {}
    try:
        for item in m.get(f"{media_id}/insights", {"metric": ",".join(wanted)}).get("data", []):
            got[item["name"]] = _value(item)
    except MetaError as e:
        if not e.refusal:
            raise
        for name in wanted:
            try:
                for item in m.get(f"{media_id}/insights", {"metric": name}).get("data", []):
                    got[item["name"]] = _value(item)
            except MetaError as e2:
                if not e2.refusal:
                    raise
    if not any(isinstance(v, (int, float)) and not isinstance(v, bool) for v in got.values()):
        # Meta's code 100 also covers media whose data is not ready (up to 48 h), a deleted media or a media from before the
        # account conversion. With no metric at all there is nothing to record and the window must stay due.
        raise MetaError("Meta returned no metric for this media (data may not be ready yet); nothing recorded")
    for name, store in wanted.items():
        value = got.get(name)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            metrics[store] = value / 1000 if name in MS_METRICS else value
    return metrics, sorted(k for k, v in metrics.items() if v is None)


def _analytics():
    import importlib.util
    spec = importlib.util.spec_from_file_location("shift_social_analytics", Path(__file__).resolve().parent / "shift-social-analytics.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


MATCH_CHARS = 40
MIN_CAPTION_CHARS = 12
MATCH_HOURS = 6
FEED_FORMATS = ("carousel", "image")


def _norm(text):
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def _canon(url):
    """Permalink identity: https, lowercase host, no query string, no fragment, no trailing slash."""
    text = str(url or "").strip()
    if not text:
        return ""
    parts = urllib.parse.urlsplit(text if "//" in text else "//" + text)
    return "https://" + parts.netloc.lower() + parts.path.rstrip("/")


def _format_fits(post, item):
    """False only when the store format is known and Meta says the media is of another kind."""
    fmt = str(post.get("format") or "").lower()
    kind = item.get("media_product_type")
    if fmt.startswith("reel"):
        return kind == "REELS"
    if fmt in FEED_FORMATS:
        return kind == "FEED" and item.get("media_type") in (None, "CAROUSEL_ALBUM", "IMAGE")
    return True


def _candidates(an, post, media, claimed):
    """(media that start like the post's caption_start, within MATCH_HOURS and of a compatible format; reason when none).
    The key is only `caption_start`: with none, the post is never matched (the series name is shared by many posts)."""
    raw = _norm(post.get("caption_start"))
    if not raw:
        return [], "sin caption_start"
    if len(raw) < MIN_CAPTION_CHARS:
        return [], f"caption_start demasiado corto (mínimo {MIN_CAPTION_CHARS} caracteres)"
    key = raw[:MATCH_CHARS]
    found, wrong_format = [], False
    for item in media:
        link = _canon(item.get("permalink"))
        if not link or link in claimed or not item.get("timestamp"):
            continue
        if not _norm(item.get("caption"))[:MATCH_CHARS].startswith(key):
            continue
        try:
            gap = abs(an.parse(item["timestamp"]) - an.parse(post["published_at"]))
        except ValueError:
            continue
        if gap > timedelta(hours=MATCH_HOURS):
            continue
        if not _format_fits(post, item):
            wrong_format = True
            continue
        found.append(item)
    if found:
        return found, None
    return [], "formato incompatible con el media" if wrong_format else "ningún media coincide con caption_start"


def _bind(an, post, item):
    """Stores Meta's permalink and real time; the first time the original time is kept as scheduled_at."""
    post["url"] = item["permalink"]
    real = an.parse(item["timestamp"])
    if real != an.parse(post["published_at"]):
        post.setdefault("scheduled_at", post["published_at"])
        post["published_at"] = real.isoformat()


def _match_all(an, store, media):
    """One-to-one binding over every Instagram post without permalink: a post gets a media only when it has exactly one
    candidate and that media is the candidate of that post alone. Returns ({post id: media}, {post id: reason})."""
    claimed = {_canon(p.get("url")) for p in store["posts"].values()}
    free = [pid for pid, p in store["posts"].items() if an.post_channel(pid, p) == "instagram" and not p.get("url")]
    cands, reasons = {}, {}
    for pid in free:
        cands[pid], why = _candidates(an, store["posts"][pid], media, claimed)
        if why:
            reasons[pid] = why
    owners = {}
    for pid, items in cands.items():
        for item in items:
            owners.setdefault(item["id"], set()).add(pid)
    bound = {}
    for pid, items in cands.items():
        if not items:
            continue
        if len(items) > 1:
            reasons[pid] = "varios media coinciden"
        elif owners[items[0]["id"]] != {pid}:
            reasons[pid] = "el media también es candidato de otro post"
        else:
            bound[pid] = items[0]
    return bound, reasons


def track(m, store, account_id, now):
    """Records the due windows of Instagram posts. A post is matched by its permalink or, when it has none, by its
    `caption_start` (see _match_all); the permalink and Meta's real time are then stored. Posts that cannot be matched are
    reported with the reason, never guessed. X posts are never read here. `now` is the real time of the read."""
    an = _analytics()
    due = an.due_snapshots(store, now, "instagram")
    report = {"recorded": [], "unmatched": [], "not_yet": [], "errors": [], "reasons": {}}
    if not due:
        return report
    try:
        all_media = list_media(m, account_id, limit=100)
    except MetaError as e:
        report["errors"].append(str(e))
        return report
    media = {_canon(i["permalink"]): i for i in all_media if i.get("permalink")}
    bound, reasons = _match_all(an, store, all_media)
    for post_id, window in due:
        post = store["posts"][post_id]
        url = _canon(post.get("url"))
        item = media.get(url)
        if item is None and not url:
            item = bound.get(post_id)
            if item is not None:
                _bind(an, post, item)
        if item is None:
            report["unmatched"].append((post_id, window))
            report["reasons"][post_id] = reasons.get(post_id) or "el permalink no está entre los media recientes"
            continue
        if an.parse(post["published_at"]) + an.WINDOWS[window] > an.parse(now):
            report["not_yet"].append((post_id, window))
            continue
        try:
            metrics, unavailable = media_insights(m, item["id"], item["media_product_type"])
        except MetaError as e:
            report["errors"].append(f"{post_id} {window}: {e}")
            continue
        returned = {k: v for k, v in metrics.items() if v is not None}   # the store fills the rest with null
        if an.try_snapshot(store, post_id, window, returned, source="insights", taken_at=now, unavailable=unavailable):
            report["recorded"].append((post_id, window))
    return report


def link(m, store, account_id, post_id, media_id):
    """Explicit, auditable binding of one store post to one media id that Meta returns in the newest media list.
    Returns the media. Raises MetaError when it cannot be done; nothing is changed then."""
    an = _analytics()
    post = store["posts"].get(post_id)
    if post is None:
        raise MetaError(f"unknown post {post_id}")
    if an.post_channel(post_id, post) != "instagram":
        raise MetaError(f"{post_id} is not an Instagram post")
    item = next((i for i in list_media(m, account_id, limit=100) if i["id"] == media_id), None)
    if item is None or not item.get("permalink") or not item.get("timestamp"):
        raise MetaError(f"media id {media_id} is not in the newest media list returned by Meta")
    link_ = _canon(item["permalink"])
    current = post.get("url")
    if current and _canon(current) != link_:
        raise MetaError(f"el post ya está vinculado a {current}; no se reasigna")
    if post.get("snapshots") and _canon(current) != link_:
        raise MetaError(f"el post {post_id} ya tiene snapshot; no se vincula de nuevo")
    for other_id, other in store["posts"].items():
        if other_id != post_id and _canon(other.get("url")) == link_:
            raise MetaError(f"media {media_id} is already bound to {other_id}")
    if not _format_fits(post, item):
        raise MetaError(f"formato incompatible: el post es {post.get('format')} y el media es {item.get('media_product_type')}")
    _bind(an, post, item)
    return item


def _env_file(home, name=".env"):
    values = {}
    try:
        for line in (Path(home) / name).read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                k = k.strip()
                k = k[7:].strip() if k.startswith("export ") else k
                values[k] = v.strip().strip("'\"")
    except OSError:
        pass
    return values


def _settings(environ):
    """The environment wins over the files; the app credentials come from their own file."""
    home = environ.get("HERMES_HOME", "/opt/data")
    app = {k: v for k, v in _env_file(home, ".meta-app.env").items() if k in ("META_APP_ID", "META_APP_SECRET")}
    return {**_env_file(home), **app, **{k: v for k, v in environ.items() if k.startswith("META_")}}


def _credentials_problem(token, app_id, secret):
    """Why the credentials cannot be used, or None. Never echoes a value: two of them may have been swapped, and an invalid
    header value would otherwise reach a traceback."""
    for name, value in (("META_ACCESS_TOKEN", token), ("META_APP_SECRET", secret)):
        if value and not re.fullmatch(r"[!-~]+", value):
            return f"{name} has a space, a line break or a character that cannot be part of a credential"
    if bool(app_id) != bool(secret):
        return f"{'META_APP_SECRET' if app_id else 'META_APP_ID'} is not set (the App ID and the App Secret go together)"
    if app_id and not (app_id.isascii() and app_id.isdigit()):
        return "META_APP_ID must be the numeric App ID"
    return None


def main(argv, environ=None, transport=_urllib_transport):
    environ = os.environ if environ is None else environ
    env = _settings(environ)
    token = env.get("META_ACCESS_TOKEN")
    if not token:
        print("refused: META_ACCESS_TOKEN is not set (install it in the server environment file, see docs/instagram-meta.md)",
              file=sys.stderr)
        return 2
    problem = _credentials_problem(token, env.get("META_APP_ID"), env.get("META_APP_SECRET"))
    if problem:
        print(f"refused: {problem}, see docs/instagram-meta.md", file=sys.stderr)
        return 2
    m = Meta(token, env.get("META_APP_ID"), env.get("META_APP_SECRET"), transport)
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["check", "media", "insights", "track", "link"])
    ap.add_argument("media_id", nargs="?")
    ap.add_argument("--limit", type=int, default=10)
    ap.add_argument("--now")
    ap.add_argument("--post")
    ap.add_argument("--media-id", dest="link_media_id")
    args = ap.parse_args(argv)
    if args.now and environ.get("SHIFT_ANALYTICS_TEST_CLOCK") != "1":
        print("refused: --now is only for tests (needs SHIFT_ANALYTICS_TEST_CLOCK=1); a real read always uses the real clock", file=sys.stderr)
        return 2
    if args.cmd == "link" and not (args.post and args.link_media_id):
        print("refused: link needs --post <store key> and --media-id <id>", file=sys.stderr)
        return 2
    try:
        if args.cmd == "check":
            r = check(m)
            print(json.dumps(r, indent=1, default=str))
            return 0 if r["ok"] else 1
        report = check(m, OPERATION_SCOPES[args.cmd])
        if not report["ok"]:
            print(f"refused: {args.cmd} needs a healthy token for @{EXPECTED_USERNAME}: " + "; ".join(report["problems"]) + " (run check)",
                  file=sys.stderr)
            return 1
        account = report["account"]["id"]
        if args.cmd == "media":
            print(json.dumps(list_media(m, account, args.limit), indent=1))
        elif args.cmd == "insights":
            if not args.media_id:
                print("refused: insights needs a media id", file=sys.stderr)
                return 2
            item = next((i for i in list_media(m, account, 100) if i["id"] == args.media_id), {})
            metrics, unavailable = media_insights(m, args.media_id, item.get("media_product_type", "FEED"))
            print(json.dumps({"metrics": metrics, "unavailable": unavailable}, indent=1))
        elif args.cmd == "link":
            an = _analytics()
            path = environ.get("SHIFT_ANALYTICS_STORE", an.DEFAULT_STORE)
            with an._store_lock(path):
                store = an.load_store(path)
                item = link(m, store, account, args.post, args.link_media_id)
                an.save_store(store, path)
            print(json.dumps({"linked": args.post, "media_id": item["id"], "url": store["posts"][args.post]["url"],
                              "published_at": store["posts"][args.post]["published_at"],
                              "scheduled_at": store["posts"][args.post].get("scheduled_at")}, indent=1))
        else:
            an = _analytics()
            path = environ.get("SHIFT_ANALYTICS_STORE", an.DEFAULT_STORE)
            now = args.now or datetime.now(timezone.utc).isoformat()
            with an._store_lock(path):
                store = an.load_store(path)
                report = track(m, store, account, now)
                an.save_store(store, path)
            print(json.dumps(report, indent=1))
            return 1 if report["errors"] else 0
    except MetaError as e:
        print(f"meta error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

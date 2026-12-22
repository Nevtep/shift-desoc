#!/usr/bin/env python3
"""Measurement store for the Shift social accounts.

Rules this module enforces:
  * A metric that was not reported is null ("not available"). A real zero stays 0.
  * Nothing is estimated or filled in. Averages cover only the posts that reported
    the metric, and say how many that was.
  * Each post is measured at 24h, 72h, 7d and 30d, once per window (a window is never
    overwritten). A snapshot may also list the metrics the source did not return.
  * The first 30 days are a baseline, and small samples are flagged.

CLI (all state in one JSON file, SHIFT_ANALYTICS_STORE, default
/opt/data/social-analytics/store.json):
  add-post       --json '{"id":..., "format":..., "series":..., "published_at":...}'
  snapshot       --post ID --window 24h|72h|7d|30d --source insights|manual|escarlet --json '{"reach": 10}'
  due            [--now ISO]             posts and windows still to measure
  followers      --count N [--at ISO]
  report         [--now ISO]             weekly report text
"""
import argparse
import contextlib
import fcntl
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

DEFAULT_STORE = "/opt/data/social-analytics/store.json"
WINDOWS = {"24h": timedelta(hours=24), "72h": timedelta(hours=72), "7d": timedelta(days=7), "30d": timedelta(days=30)}
METRICS = (
    "reach", "views", "non_follower_reach", "avg_watch_sec", "retention_pct",
    "likes", "comments", "shares", "saves", "profile_visits", "follows",
)
LABELS = {
    "reach": "alcance", "views": "visualizaciones", "non_follower_reach": "alcance entre no seguidores",
    "avg_watch_sec": "tiempo medio de reproducción (s)", "retention_pct": "retención (%)",
    "likes": "me gusta", "comments": "comentarios", "shares": "compartidos", "saves": "guardados",
    "profile_visits": "visitas al perfil", "follows": "seguidores obtenidos",
}
BASELINE_DAYS = 30
SMALL_SAMPLE = 5


def parse(ts):
    d = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def new_store():
    return {"version": 1, "posts": {}, "followers": []}


def try_add(store, post):
    if not post.get("id") or not post.get("published_at"):
        return False
    try:
        parse(post["published_at"])
    except ValueError:
        return False
    if post["id"] in store["posts"]:
        return False
    record = {k: post.get(k) for k in ("format", "series", "topic", "opening", "duration_sec", "url", "published_at")}
    record["snapshots"] = {}
    store["posts"][post["id"]] = record
    return True


def add_post(store, post):
    try_add(store, post)
    return store


def _clean_metrics(metrics):
    clean: dict = {m: None for m in METRICS}
    for name, value in metrics.items():
        if name not in METRICS:
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
            return None
        clean[name] = value
    return clean


def try_snapshot(store, post_id, window, metrics, source="manual", taken_at=None, unavailable=None):
    post = store["posts"].get(post_id)
    if post is None or window not in WINDOWS or window in post["snapshots"]:
        return False
    clean = _clean_metrics(metrics)
    if clean is None:
        return False
    post["snapshots"][window] = {
        "taken_at": taken_at or datetime.now(timezone.utc).isoformat(),
        "source": source,
        "metrics": clean,
    }
    if unavailable:
        post["snapshots"][window]["unavailable"] = sorted(unavailable)
    return True


def record_snapshot(store, post_id, window, metrics, source="manual", taken_at=None, unavailable=None):
    try_snapshot(store, post_id, window, metrics, source, taken_at, unavailable)
    return store


def due_snapshots(store, now):
    now = parse(now)
    due = []
    for post_id, post in store["posts"].items():
        published = parse(post["published_at"])
        for window, delta in WINDOWS.items():
            if window not in post["snapshots"] and published + delta <= now:
                due.append((post_id, window))
    return due


def _valid_timestamp(at):
    try:
        datetime.fromisoformat(str(at).replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"not an ISO timestamp: {at!r}")


def record_followers(store, count, at):
    if not isinstance(count, int) or isinstance(count, bool) or count < 0:
        raise ValueError(f"follower count must be a non-negative integer, got {count!r}")
    _valid_timestamp(at)
    store["followers"].append({"at": at, "count": count})
    store["followers"].sort(key=lambda p: p["at"])
    return store


def followers_growth(store):
    points = store["followers"]
    if len(points) < 2:
        return None
    first, last = points[0]["count"], points[-1]["count"]
    return {"from": first, "to": last, "delta": last - first}


def _best_snapshot(post):
    """The latest window measured for a post."""
    for window in ("30d", "7d", "72h", "24h"):
        if window in post["snapshots"]:
            return post["snapshots"][window]["metrics"]
    return None


def _average(values):
    values = [v for v in values if v is not None]
    if not values:
        return None
    return {"avg": round(sum(values) / len(values), 2), "n": len(values)}


def _group(store, key):
    groups = {}
    for post in store["posts"].values():
        name = post.get(key) or "sin dato"
        groups.setdefault(name, []).append(post)
    out = {}
    for name, posts in groups.items():
        row: dict = {"posts": len(posts)}
        for metric in METRICS:
            values = []
            for post in posts:
                snap = _best_snapshot(post)
                values.append(snap[metric] if snap else None)
            row[metric] = _average(values)
        out[name] = row
    return out


def summarize(store, now):
    now_dt = parse(now)
    posts = list(store["posts"].values())
    first = min((parse(p["published_at"]) for p in posts), default=None)
    measured = sum(1 for p in posts if p["snapshots"])
    return {
        "posts": len(posts),
        "measured": measured,
        "baseline": first is None or (now_dt - first) < timedelta(days=BASELINE_DAYS),
        "small_sample": measured < SMALL_SAMPLE,
        "by_format": _group(store, "format"),
        "by_series": _group(store, "series"),
        "followers": followers_growth(store),
    }


def _fmt(cell):
    return "no disponible" if cell is None else f"{cell['avg']:g} (n={cell['n']})"


def render_report(store, now):
    s = summarize(store, now)
    lines = ["Medición de redes de Shift", ""]
    if s["baseline"]:
        lines.append("Estamos en la línea de base (primeros 30 días): no saco conclusiones definitivas.")
    if s["small_sample"]:
        lines.append(f"Muestra pequeña: {s['measured']} publicaciones con medición. Los promedios son orientativos.")
    lines.append(f"Publicaciones registradas: {s['posts']}. Con alguna medición: {s['measured']}.")
    growth = s["followers"]
    lines.append("Seguidores: " + (f"{growth['from']} a {growth['to']} ({growth['delta']:+d})" if growth else "no disponible (falta al menos dos mediciones)"))
    for title, groups in (("Por formato", s["by_format"]), ("Por serie", s["by_series"])):
        lines += ["", title]
        for name, row in sorted(groups.items()):
            lines.append(f"{name}: {row['posts']} publicaciones")
            for metric in METRICS:
                lines.append(f"  {LABELS[metric]}: {_fmt(row[metric])}")
    due = due_snapshots(store, now)
    lines += ["", f"Mediciones pendientes de tomar: {len(due)}"]
    return "\n".join(lines)


def load_store(path):
    if not os.path.exists(path):
        return new_store()
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def save_store(store, path):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".", suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(store, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, path)
    return store


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["add-post", "snapshot", "due", "followers", "report"])
    ap.add_argument("--json")
    ap.add_argument("--post")
    ap.add_argument("--window")
    ap.add_argument("--source", default="manual")
    ap.add_argument("--count", type=int)
    ap.add_argument("--at")
    ap.add_argument("--now")
    args = ap.parse_args(argv)
    path = os.environ.get("SHIFT_ANALYTICS_STORE", DEFAULT_STORE)
    now = args.now or datetime.now(timezone.utc).isoformat()
    try:
        with _store_lock(path):
            return _run(args, path, now)
    except ValueError as error:
        print(f"refused: {error}", file=sys.stderr)
        return 2


@contextlib.contextmanager
def _store_lock(path):
    """Two crons writing at once must not lose each other's change."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path + ".lock", "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _run(args, path, now):
    store = load_store(path)
    if args.cmd == "add-post":
        ok = try_add(store, json.loads(args.json))
        save_store(store, path)
        print("added" if ok else "ignored (duplicate or invalid)")
    elif args.cmd == "snapshot":
        ok = try_snapshot(store, args.post, args.window, json.loads(args.json), args.source, args.at)
        save_store(store, path)
        print("recorded" if ok else "rejected")
        return 0 if ok else 1
    elif args.cmd == "due":
        print(json.dumps(due_snapshots(store, now)))
    elif args.cmd == "followers":
        record_followers(store, args.count, args.at or now)
        save_store(store, path)
        print("recorded")
    elif args.cmd == "report":
        print(render_report(store, now))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

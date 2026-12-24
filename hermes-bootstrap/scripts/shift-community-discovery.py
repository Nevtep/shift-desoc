#!/usr/bin/env python3
"""Community Discovery store (SHI-379): the weekly recommendations of affine communities, the owner's Save / Discard decisions and
the simple weights those decisions leave behind.

It reads and writes ONE file, `<state>/growth/registry.json`, the same registry the skill shift-social-growth already names. It
never touches a network, never follows, writes or comments anywhere: the only effect outside the file is a queue of messages that
the Telegram plugin `community-discovery` delivers to the owner.

    shift-community-discovery.py propose --file candidates.json   # or --file - for stdin
    shift-community-discovery.py known                            # every account already seen, to avoid repeats
    shift-community-discovery.py weights                          # what the owner's decisions have taught so far

Env: SHIFT_SOCIAL_STATE_DIR (default /opt/data/social-state), SHIFT_COMMUNITY_MANAGER_ID (the Community Manager's Telegram id,
shared with the reel approval; see shift-community-manager.py).
"""
from __future__ import annotations

import argparse
import contextlib
import datetime
import fcntl
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

MAX_PER_RUN = 5
WEIGHT_LIMIT = 4
WEIGHT_STEP = 0.25            # how much one unit of learned weight moves a candidate's score
REASON_MAX = 500
MAX_ATTEMPTS = 8
KINDS = ("cooperative", "mutual", "ecovillage", "community", "collective", "dao", "network", "ngo", "foundation", "company", "other")
URL_MAX = 300
FIELD_MAX = {"name": 120, "description": 600, "why": 600, "collaboration": 600, "suggestion": 600, "update_fact": 400}
REQUIRED = ("name", "url", "description", "why", "collaboration", "suggestion", "source", "topic", "kind", "fit")
URL_RE = re.compile(r"https://([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::[0-9]{1,5})?)(/[^?#\s]*)?(?:\?[^#\s]*)?(?:#\S*)?", re.ASCII)
CALLBACK_RE = re.compile(r"cd:([sd]):([1-9][0-9]{0,8})")


def normalize_url(url):
    """`https://www.Example.org/Coop/?x=1#a` -> `example.org/Coop`. None when it is not a plain https address."""
    m = URL_RE.fullmatch(url.strip()) if isinstance(url, str) else None
    if not m:
        return None
    host = m.group(1).lower()
    host = host[4:] if host.startswith("www.") else host
    return host + (m.group(2) or "").rstrip("/")


def canon_key(key):
    """The registry key of an account as `propose` would write it. Older entries use the skill's raw `https://www.host/path/` or a
    bare handle; both must map onto the same account so a seen account never comes back as new."""
    s = str(key).strip()
    return normalize_url(s if s.startswith("https://") else "https://" + s) or s


def _clean_topic(value):
    return re.sub(r"[^a-z0-9áéíóúñü]+", "-", str(value).strip().lower()).strip("-")[:40]


def validate(c):
    """The reason this candidate cannot be recommended, or None."""
    if not isinstance(c, dict):
        return "not_an_object"
    for k in REQUIRED:
        if k not in c or (isinstance(c[k], str) and not c[k].strip()):
            return f"missing_{k}"
    for k, limit in FIELD_MAX.items():
        v = c.get(k)
        if v is not None and (not isinstance(v, str) or len(v.strip()) > limit):
            return f"{k}_too_long_or_not_text"
    if len(c["url"].strip()) > URL_MAX or len(c["source"].strip()) > URL_MAX:
        return "url_or_source_too_long"
    if normalize_url(c["url"]) is None:
        return "url_must_be_plain_https"
    if normalize_url(c["source"]) is None:
        return "source_must_be_plain_https"
    if c["kind"] not in KINDS:
        return "unknown_kind"
    if not _clean_topic(c["topic"]):
        return "empty_topic"
    if isinstance(c["fit"], bool) or not isinstance(c["fit"], (int, float)) or not 0 <= c["fit"] <= 1:
        return "fit_must_be_between_0_and_1"
    return None


class Registry:
    def __init__(self, path, approver_id=0, clock=time.time):
        self.path = Path(path)
        self.approver_id = int(approver_id or 0)
        self.clock = clock

    # ---- storage -------------------------------------------------------------------------------------------------------
    @contextlib.contextmanager
    def _locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path.with_name(self.path.name + ".lock"), "a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)

    def _read(self):
        try:
            d = json.loads(self.path.read_text())
        except FileNotFoundError:
            d = {}
        if not isinstance(d, dict):
            raise ValueError("registry.json is not a JSON object; refusing to overwrite it")
        d.setdefault("accounts", {})
        if not isinstance(d["accounts"], dict):
            raise ValueError("registry.json accounts is not an object; refusing to overwrite it")
        d.setdefault("topics", [])
        d.setdefault("ideas", [])
        d.setdefault("weights", {"topic": {}, "kind": {}})
        d.setdefault("decisions", [])
        d.setdefault("outbox", [])
        d.setdefault("next_account_id", 1)
        d.setdefault("next_outbox_id", 1)
        return d

    def _write(self, d):
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".registry.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(d, f, ensure_ascii=False, indent=1, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise

    def _today(self):
        return datetime.datetime.fromtimestamp(self.clock(), tz=datetime.timezone.utc).date().isoformat()

    # ---- helpers -------------------------------------------------------------------------------------------------------
    @staticmethod
    def _weight(d, group, key):
        return d["weights"].get(group, {}).get(key, 0)

    def _score(self, d, c):
        return c["fit"] + WEIGHT_STEP * (self._weight(d, "topic", _clean_topic(c["topic"])) + self._weight(d, "kind", c["kind"]))

    @staticmethod
    def _enqueue(d, **item):
        item.update(id=d["next_outbox_id"], attempts=0, sent=False, message_id=None)
        d["next_outbox_id"] += 1
        d["outbox"].append(item)
        return item

    @staticmethod
    def _card(a, update_fact=None, saved=False):
        head = "Actualización de una cuenta guardada" if saved else ("Actualización de una recomendación" if update_fact else "Recomendación de comunidad")
        lines = [f"{head}: {a['name']}", a["url"], ""]
        if update_fact:
            lines += [f"Dato nuevo: {update_fact}", ""]
        lines += [a["description"], "", f"Afinidad con Shift: {a['why']}", f"Potencial de colaboración: {a['collaboration']}",
                  f"Cómo acercarte: {a['suggestion']}", "", f"Fuente: {a['source']} (visto {a['first_seen'] if not update_fact else a['last_seen']})"]
        return "\n".join(lines)

    # ---- propose -------------------------------------------------------------------------------------------------------
    def propose(self, candidates):
        rejected, ready, seen = [], [], set()
        with self._locked():
            d = self._read()
            canon = {}
            for k, a in d["accounts"].items():
                if isinstance(a, dict):
                    canon.setdefault(canon_key(k), k)
            for c in candidates:
                name = c.get("name") if isinstance(c, dict) else None
                why = validate(c)
                key = normalize_url(c["url"]) if why is None else None
                if why is None and key in seen:
                    why = "duplicate_in_batch"
                if why is None:
                    real = canon.get(key)
                    old, fact = (d["accounts"][real] if real else None), (c.get("update_fact") or "").strip()
                    if old and not fact:
                        why = "discarded_without_new_fact" if old.get("status") == "discarded" else "already_recommended"
                if why:
                    rejected.append({"name": name, "reason": why})
                    continue
                seen.add(key)
                ready.append((self._score(d, c), key, c))
            ready.sort(key=lambda t: -t[0])          # stable: equal scores keep the order the agent proposed them in
            chosen, rest = ready[:MAX_PER_RUN], ready[MAX_PER_RUN:]
            today = self._today()
            for _, key, c in chosen:
                fact = (c.get("update_fact") or "").strip()
                real = canon.get(key)
                old = d["accounts"][real] if real else None
                if old:
                    saved = old.get("status") in ("saved", "contacted_by_owner")
                    if "id" not in old:      # an entry written by the skill before this store existed
                        old["id"] = d["next_account_id"]
                        d["next_account_id"] += 1
                    for k, v in (("name", c["name"].strip()), ("url", c["url"].strip()), ("topic", _clean_topic(c["topic"])), ("kind", c["kind"]),
                                 ("first_seen", today)):
                        old.setdefault(k, v)
                    old.update(description=c["description"].strip(), why=c["why"].strip(), collaboration=c["collaboration"].strip(),
                               suggestion=c["suggestion"].strip(), source=c["source"].strip(), fit=round(float(c["fit"]), 3), last_seen=today)
                    if not saved:
                        old["status"] = "recommended"
                    a = old
                else:
                    saved = False
                    a = d["accounts"][key] = dict(
                        id=d["next_account_id"], name=c["name"].strip(), url=c["url"].strip(), description=c["description"].strip(),
                        why=c["why"].strip(), collaboration=c["collaboration"].strip(), suggestion=c["suggestion"].strip(),
                        source=c["source"].strip(), topic=_clean_topic(c["topic"]), kind=c["kind"], fit=round(float(c["fit"]), 3),
                        first_seen=today, last_seen=today, status="recommended")
                    d["next_account_id"] += 1
                buttons = [] if saved else [{"text": "Guardar", "callback_data": f"cd:s:{a['id']}"}, {"text": "Descartar", "callback_data": f"cd:d:{a['id']}"}]
                self._enqueue(d, kind="recommendation", account_id=a["id"], account_name=a["name"], text=self._card(a, fact or None, saved),
                              buttons=buttons)
                if a["topic"] not in d["topics"]:
                    d["topics"].append(a["topic"])
            if chosen:
                self._write(d)
        return {"accepted": len(chosen), "rejected": rejected, "not_selected": [{"name": c["name"], "reason": "not_selected"} for _, _, c in rest]}

    # ---- owner decisions -----------------------------------------------------------------------------------------------
    def _is_owner(self, user_id, chat_id):
        return bool(self.approver_id) and user_id == self.approver_id and chat_id == self.approver_id

    def handle_callback(self, data, user_id, chat_id, update_id=None):
        m = CALLBACK_RE.fullmatch(data) if isinstance(data, str) else None
        if not m:
            return {"answer": "No entendí ese botón."}
        if not self._is_owner(user_id, chat_id):
            return {"answer": "Solo quien administra Shift puede decidir."}
        action, aid = ("saved" if m.group(1) == "s" else "discarded"), int(m.group(2))
        with self._locked():
            d = self._read()
            key = next((k for k, a in d["accounts"].items() if isinstance(a, dict) and a.get("id") == aid), None)
            if key is None:
                return {"answer": "No encontré esa recomendación."}
            a = d["accounts"][key]
            if a.get("status") != "recommended":
                return {"answer": {"saved": "Ya la guardaste.", "discarded": "Ya la descartaste."}.get(a.get("status"), "Ya la decidiste."), "account_id": aid}
            delta = 1 if action == "saved" else -1
            for group, value in (("topic", a["topic"]), ("kind", a["kind"])):
                w = d["weights"].setdefault(group, {})
                w[value] = max(-WEIGHT_LIMIT, min(WEIGHT_LIMIT, w.get(value, 0) + delta))
            a["status"] = action
            a["decided_at"] = self.clock()
            d["decisions"].append(dict(account_id=aid, url=key, name=a["name"], action=action, topic=a["topic"], kind=a["kind"], at=self.clock(), reason=None))
            word = "Guardada" if action == "saved" else "Descartada"
            self._enqueue(d, kind="notice", account_id=aid, account_name=a["name"], buttons=[], reason_open=True, decision_index=len(d["decisions"]) - 1,
                          text=f"{word}: {a['name']}. Si querés, respondé a este mensaje con el motivo (opcional) y lo uso para afinar las próximas.")
            self._write(d)
        return {"answer": f"{word}.", "account_id": aid}

    def handle_text(self, user_id, chat_id, text, reply_to=None):
        """The owner's reply to a confirmation is the reason of that decision. Only the first reply counts."""
        if reply_to is None or not self._is_owner(user_id, chat_id) or not (text or "").strip():
            return None
        with self._locked():
            d = self._read()
            item = next((i for i in d["outbox"] if i["kind"] == "notice" and i.get("reason_open") and i["sent"] and i["message_id"] == reply_to), None)
            if item is None:
                return None
            d["decisions"][item["decision_index"]]["reason"] = text.strip()[:REASON_MAX]
            item["reason_open"] = False
            self._write(d)
            return {"account_id": item["account_id"]}

    def notice(self, text):
        with self._locked():
            d = self._read()
            self._enqueue(d, kind="notice", account_id=None, account_name=None, buttons=[], text=text)
            self._write(d)

    # ---- outbox --------------------------------------------------------------------------------------------------------
    def pending_outbox(self):
        with self._locked():
            return [dict(i) for i in self._read()["outbox"] if not i["sent"] and i["attempts"] < MAX_ATTEMPTS]

    def _update_item(self, item_id, **changes):
        with self._locked():
            d = self._read()
            for i in d["outbox"]:
                if i["id"] == item_id:
                    i.update(changes)
            self._write(d)

    def mark_sent(self, item_id, message_id):
        self._update_item(item_id, sent=True, message_id=message_id)

    def delivery_failed(self, item_id):
        with self._locked():
            d = self._read()
            for i in d["outbox"]:
                if i["id"] == item_id:
                    i["attempts"] += 1
            self._write(d)

    # ---- reports -------------------------------------------------------------------------------------------------------
    def weights_report(self):
        with self._locked():
            d = self._read()
        return {"topic": d["weights"].get("topic", {}), "kind": d["weights"].get("kind", {}), "decisions": len(d["decisions"])}

    def known(self):
        with self._locked():
            d = self._read()
        return [{"url": a.get("url", k), "name": a.get("name"), "status": a.get("status"), "first_seen": a.get("first_seen")}
                for k, a in d["accounts"].items() if isinstance(a, dict)]


def _identity():
    """The shared Community Manager resolver (shift-community-manager.py, next to this script)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("shift_community_manager", Path(__file__).resolve().parent / "shift-community-manager.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _registry(environ=os.environ):
    base = Path(environ.get("SHIFT_SOCIAL_STATE_DIR", "/opt/data/social-state"))
    return Registry(base / "growth" / "registry.json", approver_id=_identity().resolve(environ).id or 0)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    pr = sub.add_parser("propose")
    pr.add_argument("--file", required=True, help="JSON list of candidates, or - for stdin")
    sub.add_parser("known")
    sub.add_parser("weights")
    args = p.parse_args(argv)
    reg = _registry()
    try:
        if args.cmd == "propose":
            raw = sys.stdin.read() if args.file == "-" else Path(args.file).read_text()
            candidates = json.loads(raw)
            if not isinstance(candidates, list):
                raise ValueError("the file must hold a JSON list of candidates")
            out = reg.propose(candidates)
        elif args.cmd == "known":
            out = reg.known()
        else:
            out = reg.weights_report()
    except (OSError, ValueError) as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

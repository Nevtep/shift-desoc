#!/usr/bin/env python3
"""The one identity allowed to decide editorial and community matters on Telegram (SHI-379).

`SHIFT_COMMUNITY_MANAGER_ID` is the numeric Telegram id of the person who approves, rejects or asks for changes on reels, saves
or discards Community Discovery recommendations, records their reasons and, later, decides any other editorial or community
matter. Every plugin and script that has to know who may decide asks this module, so they cannot disagree.

Transition: `SHIFT_REEL_APPROVER_ID`, the name used before this change, is still read when the new one is not set.

Rules, all of them refuse by returning no id (nobody is authorised) and a problem that names the variables, never the values:
* the new variable is set but is not a plain positive integer: refused, and the old one is NOT used instead;
* both are set and differ (an invalid one counts as different): conflict, refused;
* neither is set: refused.

    python3 shift-community-manager.py check      # prints the state without the id and exits 1 when nobody would be authorised
"""
from __future__ import annotations

import os
import re
import sys
from typing import NamedTuple, Optional

NEW_NAME = "SHIFT_COMMUNITY_MANAGER_ID"
OLD_NAME = "SHIFT_REEL_APPROVER_ID"
_ID = re.compile(r"[1-9][0-9]{0,14}", re.ASCII)      # Telegram ids fit in 52 bits; no sign, no leading zero, no non-ASCII digits


class Identity(NamedTuple):
    id: Optional[int]
    problem: Optional[str]
    source: Optional[str]
    deprecated: bool = False


def _value(environ, reader, name):
    raw = environ.get(name)
    if raw is None or not str(raw).strip():
        raw = reader(name) if reader else None
    raw = None if raw is None else str(raw).strip()
    return raw or None


def _valid(raw):
    return _ID.fullmatch(raw) is not None


def resolve(environ=None, reader=None) -> Identity:
    """`reader(name)` supplies a value that is not in the process environment (the env file the cron scripts read)."""
    environ = os.environ if environ is None else environ
    new, old = _value(environ, reader, NEW_NAME), _value(environ, reader, OLD_NAME)
    if new is not None:
        if not _valid(new):
            return Identity(None, f"{NEW_NAME} is set but is not a plain positive number; nobody is authorised (the old name is not used instead)", None)
        if old is not None and old != new:
            return Identity(None, f"conflict: {NEW_NAME} and {OLD_NAME} are both set and differ; nobody is authorised until one of them is removed", None)
        return Identity(int(new), None, NEW_NAME)
    if old is not None:
        if not _valid(old):
            return Identity(None, f"{OLD_NAME} is set but is not a plain positive number; nobody is authorised (set {NEW_NAME})", None)
        return Identity(int(old), None, OLD_NAME, True)
    return Identity(None, f"{NEW_NAME} is not set (the old name {OLD_NAME} is not set either)", None)


def main(argv=None):
    ident = resolve()
    if ident.id is None:
        print(f"refused: {ident.problem}", file=sys.stderr)
        return 1
    note = f"; {OLD_NAME} is the old name, move to {NEW_NAME}" if ident.deprecated else ""
    print(f"ok: the Community Manager comes from {ident.source}{note}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

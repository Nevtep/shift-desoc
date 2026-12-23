#!/usr/bin/env python3
"""Classify the maturity of a technical claim from the code, not from documents (SHI-386).

    claim_maturity.py REPO PATH PATTERN [--production-evidence TEXT]

Searches PATTERN (extended regex) in PATH on origin/ia/develop, origin/testnet and origin/main
of REPO, prints file:line per branch and the class:

    en desarrollo            found on origin/ia/develop only
    disponible en testnet    found on origin/testnet
    desplegado en producción only with --production-evidence (a real deployment record) AND found on origin/main (future production)
    sin evidencia en el código  not found anywhere: drop or change the claim

origin/main is future production: being on main is reported but never means "desplegado en producción".
--production-evidence must be an https URL, a commit sha (7-40 hex) or a PR reference (#123).
Local refs only, no network: run `git fetch origin` first. Exit 0 when a class was assigned, 1 without
evidence, 2 on usage or git errors, 3 when a missing ref (no git fetch) could change the class: the class
line then reads `clase provisional: falta <ref>, ejecuta git fetch origin`.
"""
import re
import subprocess
import sys

BRANCHES = ("origin/ia/develop", "origin/testnet", "origin/main")
NOT_FOUND = "sin evidencia en el código"
LINE = re.compile(r"^(.*?):(\d+):")
EVIDENCE = re.compile(r"^(https://\S+|[0-9a-f]{7,40}|#\d+)$")
MAX_SHOWN = 5


def _git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)


def _search(repo, ref, path, pattern):
    """Return ['path:line', ...] on `ref`, [] when absent, None when the ref does not exist."""
    if _git(repo, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}").returncode != 0:
        return None
    res = _git(repo, "grep", "-n", "-I", "-E", "-e", pattern, ref, "--", path)
    if res.returncode not in (0, 1):
        raise RuntimeError(res.stderr.strip() or "git grep failed")
    hits = []
    for row in res.stdout.splitlines():
        m = LINE.match(row[len(ref) + 1:])
        if m:
            hits.append(f"{m.group(1)}:{m.group(2)}")
    return hits


def check(repo, path, pattern, production_evidence=None):
    if production_evidence is not None and not EVIDENCE.match(production_evidence):
        production_evidence = None  # not a URL, commit or PR reference: never enough for production
    found = {ref: _search(repo, ref, path, pattern) for ref in BRANCHES}
    on = {ref: bool(hits) for ref, hits in found.items()}
    if not any(on.values()):
        cls = NOT_FOUND
    elif production_evidence and on["origin/main"]:
        cls = "desplegado en producción"
    elif on["origin/testnet"]:
        cls = "disponible en testnet"
    elif on["origin/ia/develop"]:
        cls = "en desarrollo"
    else:  # only on main: staged for future production, no testnet or develop evidence
        cls = NOT_FOUND
    missing = [ref for ref, hits in found.items() if hits is None]
    # a missing ref only matters when it could have changed the class
    if cls == NOT_FOUND:
        provisional = bool(missing)
    elif cls == "en desarrollo":
        provisional = "origin/testnet" in missing or (bool(production_evidence) and "origin/main" in missing)
    elif cls == "disponible en testnet":
        provisional = bool(production_evidence) and "origin/main" in missing
    else:
        provisional = False
    return {"class": cls, "branches": found, "production_evidence": production_evidence,
            "missing": missing, "provisional": provisional}


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    evidence = None
    if "--production-evidence" in argv:
        i = argv.index("--production-evidence")
        evidence = argv[i + 1] if i + 1 < len(argv) else None
        del argv[i:i + 2]
        if not evidence or not EVIDENCE.match(evidence):
            print("--production-evidence needs an https URL, a commit sha (7-40 hex) or a PR reference (#123)",
                  file=sys.stderr)
            return 2
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        result = check(argv[0], argv[1], argv[2], evidence)
    except (RuntimeError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    for ref, hits in result["branches"].items():
        if hits is None:
            print(f"{ref}: ref missing (git fetch origin)")
        elif not hits:
            print(f"{ref}: not found")
        else:
            more = len(hits) - MAX_SHOWN
            print(f"{ref}: " + ", ".join(hits[:MAX_SHOWN]) + (f"\n  ... {more} more" if more > 0 else ""))
    if result["provisional"]:
        print(f"clase provisional: falta {', '.join(result['missing'])}, ejecuta git fetch origin")
        return 3
    print(f"class: {result['class']}")
    return 1 if result["class"] == NOT_FOUND else 0


if __name__ == "__main__":
    sys.exit(main())

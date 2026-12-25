"""Fixed rules: which tool calls need the owner. Standard library only, no model, no network.

`check(tool, args)` returns a Finding or None. The shell reader understands quotes, pipes, redirections, here-documents,
substitutions and wrappers (`bash -c`, `timeout`, `env`, `xargs`), and reads a script file when a command runs it.

This is a control against mistakes and injected instructions, not a sandbox: a program that hides what it does (a variable that
builds a command, a compiled binary) is not understood here. docs/hermes-owner-gate.md states the limits.
"""
from __future__ import annotations

import ast
import dataclasses
import glob
import hashlib
import json
import os
import posixpath
import re
import shlex
from dataclasses import dataclass, field

from .deletes import harmless

HOME = "/opt/data"
WORKTREES = "/workspace/shift/.worktrees/"
MAX_SCRIPT_BYTES = 512 * 1024
MAX_TEXT = 256 * 1024
MAX_DEPTH = 6
MAX_MATCHES = 500  # files of one wildcard


@dataclass(frozen=True)
class Finding:
    category: str  # destructive | secrets | infrastructure | privileges
    reason: str
    files: tuple = ()  # (path, digest, text or None) of every script that was read; the approval covers these contents
    notes: tuple = ()  # (category, reason, where) of everything the rules found, for a card that cannot show the scripts whole


def destructive(why): return Finding("destructive", why)
def secret(why): return Finding("secrets", why)
def infra(why): return Finding("infrastructure", why)
def privilege(why): return Finding("privileges", why)


# --- Paths ----------------------------------------------------------------------------------------------------------

_SECRET_PATH = re.compile(
    r"(?:^|/)\.env(?:rc|[-_~.*?\[][^/]*)?$|(?:^|/)\.(?:e|en)?\*$|(?:^|/)\.meta-app\.env|/\.aws/(?:credentials|login|sso)|(?:^|/)gh/hosts\.yml$|/proc/[^/]+/environ$"
    r"|(?:^|/)(?:\.netrc|\.git-credentials|\.pgpass|\.credentials\.json|auth\.json)(?:\.\w+)*$|(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)$"
    r"|\.(?:pem|key|p12|pfx)$|/instagram-publish/approvals\.db")
_EXAMPLE = re.compile(r"\.(?:example|sample|template)$")
# Versioned automations: they run without being read, and changing them needs the owner (see _PROTECTED).
_TRUSTED_SCRIPT = re.compile(
    r"^/opt/data/scripts/shift-[\w.-]+$|^/opt/data/shift-reels/scripts/[\w.-]+\.py$|^/opt/(?:hermes|shift-hermes)/"
    r"|^/workspace/shift/(?:hermes-bootstrap/(?:reels/)?)?scripts/")
# Repository tests build fake secrets and delete their own folders.
_TEST_SCRIPT = re.compile(r"^/workspace/shift/(?:\.worktrees/[^/]+/)?(?:hermes-bootstrap|infra)/(?:[\w-]+/)*tests/[\w.-]+$")
_SCRATCH = re.compile(r"^(?:/(?:var/)?tmp|/opt/data/cache/scratch)/[^/*]")
_PROTECTED = re.compile(
    r"^/opt/data/(?:profiles/[^/]+/)?config\.yaml$|^/opt/data/(?:profiles/[^/]+/)?plugins(?:/|$)|^/opt/(?:hermes|shift-hermes)(?:/|$)"
    r"|^/etc/|/\.ssh/(?:authorized_keys|config)$|^/opt/data/scripts/shift-[^/]+$|^/opt/data/shift-reels/scripts/[^/]+$"
    r"|^/workspace/shift/(?:hermes-bootstrap/(?:reels/)?)?scripts/.")
# Folders whose content is protected: moving, linking or copying a tree onto them changes it.
_PROTECTED_DIR = re.compile(r"^/$|^/opt(?:/data(?:/profiles(?:/[^/]+)?|/scripts|/shift-reels(?:/scripts)?)?)?$|^/workspace/shift/(?:hermes-bootstrap/?(?:reels/?)?)?(?:scripts)?$")
_DATABASE = re.compile(r"^/opt/data/.*(?:\.(?:db|sqlite3?)(?:-wal|-shm|\*)?|/\*)$")
_DISPOSABLE = {"__pycache__", "node_modules", ".next", ".turbo", ".pytest_cache", ".ruff_cache", ".mypy_cache", "coverage", "dist", "playwright-report", "test-results"}
# The end of the name decides: MAX_TOKENS and TOKEN_ADDRESS are not secrets.
SECRET_NAME = re.compile(r"(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIALS?|_PAT)$", re.I)


def resolve(path, cwd=None):
    """Absolute form when it can be known; `..` is folded so it cannot hide a protected path."""
    path = re.sub(r"\$\{?HERMES_HOME\}?|^~(?=/|$)|\$\{?HOME\}?", HOME, path)
    if not path.startswith(("/", "$", "`")) and cwd:
        path = posixpath.join(cwd, path)
    folded = posixpath.normpath(path) if path else path
    return re.sub(r"^//", "/", folded)


def is_secret_path(path, cwd=None):
    brace = re.match(r"^([^{]*)\{([^{}]*,[^{}]*)\}(.*)$", path)
    if brace:
        return any(is_secret_path(brace.group(1) + part + brace.group(3), cwd) for part in brace.group(2).split(","))
    path = resolve(path.lstrip("@"), cwd)
    return bool(_SECRET_PATH.search(path)) and not _EXAMPLE.search(path) and not _SCRATCH.match(path)


def is_protected_path(path, cwd=None):
    full = resolve(path, cwd)
    # A relative path in an unknown folder could be the protected one.
    return bool(_PROTECTED.search(full)) or (not cwd and bool(re.match(r"^(?:config\.yaml$|plugins/|scripts/shift-)", full)))


# --- Shell reader ---------------------------------------------------------------------------------------------------

@dataclass
class Cmd:
    argv: list = field(default_factory=list)
    reads: list = field(default_factory=list)
    writes: list = field(default_factory=list)
    stdin: str | None = None      # body of a here-document or here-string
    appends: bool = False         # `>>`
    expands: bool = False         # the shell replaces variables in that body
    after: str = ""               # the operator before it: "", "&&", "||"
    apart: bool = False           # runs in its own process: a pipe or `&`
    piped_in: bool = False
    piped_out: bool = False


_HEREDOC = re.compile(r"(?<!<)<<(-?)[ \t]*(?:'([^'\n]+)'|\"([^\"\n]+)\"|\\?([\w.-]+))")


def _take_heredocs(text):
    """Replace every here-document by a `<<N` marker; return the text and the bodies with whether each is expanded."""
    out, bodies, lines, i = [], [], text.split("\n"), 0
    while i < len(lines):
        line, wanted = lines[i], []

        def mark(m):
            wanted.append((m.group(2) or m.group(3) or m.group(4), bool(m.group(1)), m.group(4) is not None))
            return f" <<{len(bodies) + len(wanted) - 1} "
        line = _HEREDOC.sub(mark, line)
        out.append(line)
        i += 1
        for word, dash, expanded in wanted:
            body = []
            while i < len(lines) and (lines[i].lstrip("\t") if dash else lines[i]) != word:
                body.append(lines[i])
                i += 1
            i += 1
            bodies.append(("\n".join(body), expanded))
    return "\n".join(out), bodies


def _closing(text, i):
    """Index just after the `)` that closes the `(` before i."""
    depth, quote = 1, ""
    while i < len(text):
        c = text[i]
        if c == "\\" and quote != "'":
            i += 2
            continue
        if quote:
            quote = "" if c == quote else quote
        elif c in "'\"":
            quote = c
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if not depth:
                return i + 1
        i += 1
    return len(text)


def _substitutions(text):
    """Commands inside $( ) and backticks of a text the shell expands."""
    found, i = [], 0
    while i < len(text):
        if text[i] == "\\":
            i += 2
        elif text.startswith("$(", i) and not text.startswith("$((", i):
            end = _closing(text, i + 2)
            found.append(text[i + 2:end - 1])
            i = end
        elif text[i] == "`":
            end = text.find("`", i + 1)
            end = len(text) if end < 0 else end
            found.append(text[i + 1:end])
            i = end + 1
        else:
            i += 1
    return found


def parse(text):
    """Return (commands, nested command texts). Never raises on malformed input: what was read so far is still checked."""
    text, bodies = _take_heredocs(text.replace("\\\n", " "))
    cmds, nested, cur = [], [], Cmd()
    word, has_word, redirect = [], False, None
    for body, expanded in bodies:
        if expanded:
            nested += _substitutions(body)

    def end_word():
        nonlocal word, has_word, redirect
        if has_word:
            value = "".join(word)
            if redirect is None:
                cur.argv.append(value)
            elif redirect == "<<<":
                cur.stdin, cur.expands = value, True
            else:
                (cur.reads if redirect == "<" else cur.writes).append(value)
            redirect = None
        word, has_word = [], False

    def end_cmd(pipe=False, op=""):
        nonlocal cur, redirect
        end_word()
        redirect = None
        if cur.argv or cur.reads or cur.writes:
            cur.piped_out, cur.apart = pipe, pipe or cur.piped_in or op == "&"
            cmds.append(cur)
        else:
            op = op or cur.after  # `a &&` goes on after the end of the line
        cur = Cmd(piped_in=pipe, after=op if op in ("&&", "||") else "")

    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "\\":
            if i + 1 < n:
                word.append(text[i + 1]); has_word = True
            i += 2
        elif c == "'":
            end = text.find("'", i + 1)
            end = n if end < 0 else end
            word.append(text[i + 1:end]); has_word = True
            i = end + 1
        elif c == '"':
            i += 1
            has_word = True
            start = i
            while i < n and text[i] != '"':
                if text[i] == "\\" and i + 1 < n:
                    word.append(text[i + 1] if text[i + 1] in '"\\$`' else text[i:i + 2]); i += 2
                elif text.startswith("$(", i) and not text.startswith("$((", i):
                    end = _closing(text, i + 2)
                    word.append(text[i:end]); i = end
                else:
                    word.append(text[i]); i += 1
            nested += _substitutions(text[start:i])
            i += 1
        elif text.startswith("$((", i):
            end = _closing(text, i + 2)
            word.append(text[i:end]); has_word = True
            i = end
        elif text.startswith(("$(", "<(", ">("), i):
            end = _closing(text, i + 2)
            nested.append(text[i + 2:end - 1])
            word.append(text[i:end]); has_word = True
            i = end
        elif c == "`":
            end = text.find("`", i + 1)
            end = n if end < 0 else end
            nested.append(text[i + 1:end])
            word.append(text[i:end + 1]); has_word = True
            i = end + 1
        elif c == "#" and not has_word:
            end = text.find("\n", i)
            i = n if end < 0 else end
        elif c in " \t\r":
            end_word(); i += 1
        elif c == "\n" or c in ";()":
            end_cmd(); i += 1
            if c in "()":
                cmds.append(Cmd(argv=[c]))  # what a subshell does to the folder ends with it
        elif c == "|":
            end_cmd(pipe=not text.startswith("||", i), op="||" if text.startswith("||", i) else ""); i += 2 if text[i + 1:i + 2] in ("|", "&") else 1
        elif c == "&" and text[i + 1:i + 2] != ">":
            if redirect and not has_word:      # 2>&1
                redirect = None
                i += 1
                while i < n and (text[i].isdigit() or text[i] == "-"):
                    i += 1
                continue
            end_cmd(op="&&" if text.startswith("&&", i) else "&"); i += 2 if text.startswith("&&", i) else 1
        elif c in "<>" or c == "&":
            if has_word and "".join(word).isdigit():
                word, has_word = [], False
            end_word()
            marker = re.match(r"<<(\d+) ", text[i:])
            if text.startswith("<<<", i):
                redirect, i = "<<<", i + 3
            elif marker:
                cur.stdin, cur.expands = bodies[int(marker.group(1))] if int(marker.group(1)) < len(bodies) else ("", False)
                i += marker.end()
            else:
                m = re.match(r"&>>?|<>|<|>>|>\||>", text[i:])
                redirect = "<" if m.group(0) == "<" else ">"
                cur.appends = cur.appends or m.group(0).endswith(">>")
                i += m.end()
        else:
            word.append(c); has_word = True
            i += 1
    end_cmd()
    return cmds, nested


_ASSIGN = re.compile(r"^([A-Za-z_]\w*)\+?=(.*)$", re.S)
_KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done", "time", "busybox", "command", "exec", "builtin", "nohup", "setsid", "coproc"}
# Wrappers and the options of each that take a value.
_WRAPPERS = {"timeout": {"-s", "-k", "--signal", "--kill-after"}, "nice": {"-n"}, "ionice": {"-c", "-n", "-p"}, "stdbuf": {"-i", "-o", "-e"}, "watch": {"-n", "--interval"}, "strace": {"-e", "-o", "-p", "-s"}, "parallel": {"-j", "-I"},
             "xargs": {"-I", "-n", "-P", "-L", "-d", "-a", "-s", "-E", "--max-args", "--max-procs"}, "env": {"-u", "--unset", "-C", "--chdir"}, "runuser": {"-u", "-g"}, "flock": {"-w", "-E"}}


def unwrap(argv):
    """Strip assignments, keywords and wrappers; return (argv, assignments, bare_env)."""
    argv, assigned = list(argv), {}
    while argv:
        m = _ASSIGN.match(argv[0])
        name = posixpath.basename(argv[0])
        if m:
            assigned[m.group(1)] = m.group(2)
            argv.pop(0)
        elif argv[0] == "function":
            argv = argv[2:]
        elif argv[0] in _KEYWORDS:
            argv.pop(0)
        elif name in _WRAPPERS:
            values, rest = _WRAPPERS[name], argv[1:]
            if (name == "env" and "-S" in rest) or (name == "flock" and "-c" in rest):
                return [name] + rest, assigned
            while rest and rest[0].startswith("-") and rest[0] != "-":
                option = rest.pop(0)
                if option == "--":
                    break
                if option in values and rest:
                    rest.pop(0)
            while name == "env" and rest and _ASSIGN.match(rest[0]):
                m = _ASSIGN.match(rest.pop(0))
                assigned[m.group(1)] = m.group(2)
            if name in ("timeout", "flock") and rest:
                rest.pop(0)
            if not rest:
                return ([name] if name == "env" else []), assigned
            argv = rest
        else:
            break
    return argv, assigned


# --- Rules for one command ------------------------------------------------------------------------------------------

def _flags(args):
    return [a for a in args if a.startswith("-") and a != "-"]


def _short(args, letter):
    return any(re.match(r"^-[A-Za-z]*" + letter, a) for a in args if not a.startswith("--"))


def _words(args, with_value=()):
    """Arguments that are not options (nor the value of an option in with_value)."""
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
        elif a in with_value:
            skip = True
        elif not a.startswith("-") or a == "-":
            out.append(a)
    return out


def _disposable(path, ctx):
    path = ctx.expand(path)
    if re.search(r"[$`?]", path) or ("*" in path and not _SCRATCH.match(path)):
        return False
    full = resolve(path, ctx.cwd)
    if posixpath.basename(full) in _DISPOSABLE:
        return not full.startswith(("/opt/hermes", "/opt/shift-hermes"))
    if full.startswith("/workspace/shift/") and posixpath.basename(full) in ("artifacts", "cache", "out", "typechain-types"):
        return True
    if _SCRATCH.match(full):
        root = re.match(r"^/(?:(?:var/)?tmp|opt/data/cache/scratch)", full).group(0)
    elif full.startswith(WORKTREES) and full[len(WORKTREES):].count("/") >= 1:
        root = WORKTREES.rstrip("/")
    else:
        return False
    if ".." in path.split("/") and not _stays(posixpath.join(ctx.cwd or "/", path) + "/", root):
        return False  # the system follows a link before it goes up, so the folded path is not the one it opens
    return _stays(full + "/" if path.endswith(("/", "/.")) else full, root)


def _stays(full, root):
    """No link on the way takes the path out of the disposable folder. With a slash at the end, the last name is followed too."""
    real, root = os.path.realpath(posixpath.dirname(full)), os.path.realpath(root)
    return real == root or real.startswith(root + "/")


def _is_database(path, ctx):
    full = resolve(ctx.expand(path), ctx.cwd)
    return bool(_DATABASE.match(full)) and not _SCRATCH.match(full)


def _rm(args, ctx):
    targets = [a for a in args if not a.startswith("-")]
    if any(_is_database(t, ctx) for t in targets):
        return destructive("deletes a database of Hermes")
    if not (_short(args, "[rR]") or "--recursive" in args):
        return None
    if targets and all(_disposable(t, ctx) for t in targets):
        return None
    return destructive("recursive delete outside temporary or build folders")


_DEPLOY_BRANCH = re.compile(r"^(?:refs/heads/)?(?:main|master|testnet|staging|production|release)$")


def _branch(cwd):
    """The branch checked out in a folder, read from .git without running git."""
    folder = cwd if cwd and os.path.isdir(cwd) else None  # a worktree this command creates is not the checkout above it
    while folder and folder != "/":
        dot = posixpath.join(folder, ".git")
        try:
            if os.path.isfile(dot):
                with open(dot, encoding="utf-8") as fh:
                    dot = resolve(fh.read().split(":", 1)[1].strip(), folder)
            if os.path.isdir(dot):
                with open(posixpath.join(dot, "HEAD"), encoding="utf-8") as fh:
                    return fh.read().strip().removeprefix("ref: refs/heads/")
        except (OSError, IndexError, UnicodeDecodeError):
            return None
        folder = posixpath.dirname(folder)
    return None


def _git(args, ctx):
    cwd, global_words = ctx.cwd, []
    while args and args[0].startswith("-"):
        if args[0] == "-C" and len(args) > 1:
            cwd = resolve(ctx.expand(args[1]), cwd)
        size = 2 if args[0] in ("-C", "-c", "--git-dir", "--work-tree") else 1
        global_words += args[:size]
        args = args[size:]
    if not args:
        return None
    sub, rest = args[0], args[1:]
    dry = "--dry-run" in rest or (sub in ("clean", "push") and _short(rest, "n"))
    if sub == "push" and not dry:
        words = _words(rest, ("-o", "--push-option", "--repo"))
        refs = words[1:]
        if _short(rest, "f") or any(a.startswith("--force") for a in rest) or "--mirror" in rest or any(r.startswith("+") for r in refs):
            return destructive("force push rewrites the remote history")
        if _short(rest, "d") or "--delete" in rest or "--prune" in rest or any(r.startswith(":") for r in refs):
            return destructive("deletes a remote branch or tag")
        here = ctx.branch or _branch(cwd) or ""
        targets = [here if r in ("HEAD", "@") else r.split(":")[-1] for r in refs] or ([] if "--tags" in rest else [here])
        if "--all" in rest or "--branches" in rest or any(_DEPLOY_BRANCH.match(t) for t in targets):
            return infra("pushes straight to a branch that deploys or releases")
    if sub in ("checkout", "switch"):
        words = _words(rest)
        if _short(rest, "f") or "--force" in rest or "--discard-changes" in rest or (sub == "checkout" and any(w in (".", ":/", "*") for w in words)):
            return destructive("throws away uncommitted work")
        if words and "--" not in rest:
            ctx.branch = words[0]
    if sub == "restore" and any(w in (".", ":/", "*") for w in _words(rest, ("-s", "--source"))) and ("--worktree" in rest or _short(rest, "W") or not ("--staged" in rest or _short(rest, "S"))):
        return destructive("throws away uncommitted work")
    if sub == "stash" and rest[:1] in (["clear"], ["drop"]):
        return destructive("deletes stashed work")
    if sub in ("filter-branch", "filter-repo") or (sub == "update-ref" and _short(rest, "d")) or (sub == "reflog" and rest[:1] in (["expire"], ["delete"])):
        return destructive("rewrites or deletes git history")
    if sub == "credential" and rest[:1] == ["fill"]:
        return secret("prints the stored git credential")
    if sub == "reset" and "--hard" in rest:
        return destructive("git reset --hard loses uncommitted work; `git merge --ff-only` updates a clean checkout without asking")
    if sub == "clean" and not dry and (_short(rest, "f") or "--force" in rest):
        return destructive("git clean deletes untracked files")
    if sub == "branch" and (_short(rest, "D") or (("--delete" in rest or _short(rest, "d")) and ("--force" in rest or _short(rest, "f")))):
        return destructive("deletes a local branch even if it is not merged; `git branch -d` deletes a merged one without asking")
    if sub == "worktree" and rest[:1] == ["remove"] and (_short(rest, "f") or "--force" in rest):
        targets = [resolve(ctx.expand(a), cwd or "/workspace/shift") for a in _words(rest[1:])]
        if not all(re.match(r"^/workspace/shift/\.worktrees/[^/]|^\.worktrees/[^/]", t) or _SCRATCH.match(t) for t in targets):
            return destructive("removes a worktree with its uncommitted work")
    return None


_GITHUB_SETTINGS = re.compile(r"/(?:merge|merges|dispatches|secrets|variables|protection|collaborators|keys|hooks|environments|rulesets)(?:/|$|\?)|^/?repos/[^/]+/[^/]+/?$")


def _github_api(method, path, body):
    """One rule for `gh api` and for curl against api.github.com."""
    if path.strip("/") == "graphql":
        if re.search(r"\bdelete(?!Reaction|Comment|Label|Assignee)\w*\s*\(", body):
            return destructive("deletes something through the GitHub API")
        if re.search(r"\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|\w*(?:Protection|Ruleset|Repository|DeployKey|Environment)\w*)\s*\(\s*input", body):
            return infra("changes repository, access or delivery settings through the GitHub API")
        if re.search(r"\b(?:updateRefs?|createCommitOnBranch)\s*\(", body):
            return infra("moves a branch through the GitHub API")
        return None
    if method == "DELETE" and not re.search(r"/(?:requested_reviewers|labels|assignees|reactions)(?:/|$)", path):
        return destructive("deletes something through the GitHub API")
    if method in ("GET", "HEAD", "DELETE"):
        return None
    if _GITHUB_SETTINGS.search(path):
        return infra("changes repository, access or delivery settings through the GitHub API")
    ref = re.search(r"/git/refs/heads/(.+)$", path)
    if ref and _DEPLOY_BRANCH.match(ref.group(1)):
        return infra("moves a branch that deploys or releases")
    if ref and re.search(r"force\W{1,4}true", body):
        return destructive("force push rewrites the remote history")
    if "/contents/" in path:
        branch = re.search(r"\bbranch\W{1,4}([\w./-]+)", body)
        if not branch or _DEPLOY_BRANCH.match(branch.group(1)):
            return infra("commits straight to a branch that deploys or releases")
    return None


def _curl(args, ctx):
    url = next((m for m in (re.match(r"^(?:https?://)?api\.github\.com/(.*)$", a) for a in args) if m), None)
    if not url:
        return None
    method, body = "", []
    for i, a in enumerate(args):
        following = args[i + 1] if i + 1 < len(args) else ""
        if a in ("-X", "--request"):
            method = following.upper()
        elif re.match(r"^(?:-X|--request=)\w", a):
            method = re.sub(r"^(?:-X|--request=)", "", a).upper()
        elif a in ("-d", "--data", "--data-raw", "--data-binary", "--json", "-F", "-T"):
            body.append(following)
    return _github_api(method or ("POST" if body else "GET"), url.group(1).split("?")[0], " ".join(body))


def _gh(args, ctx):
    words = _words(args, ("-R", "--repo", "-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "-q", "--jq", "-t", "--template", "--input", "--hostname"))
    head = words[:2]
    if head[:1] == ["api"]:
        method, body = "", []
        for i, a in enumerate(args):
            following = args[i + 1] if i + 1 < len(args) else ""
            if a in ("-X", "--method"):
                method = following.upper()
            elif a.startswith("--method="):
                method = a.split("=", 1)[1].upper()
            elif re.match(r"^-X\w", a):
                method = a[2:].upper()
            elif a in ("-f", "-F", "--field", "--raw-field", "--input"):
                body.append(following)
            elif re.match(r"^(?:--field|--raw-field|--input)=|^-[fF]\w", a):
                body.append(a)
        return _github_api(method or ("POST" if body else "GET"), words[1] if len(words) > 1 else "", " ".join(body))
    if head == ["auth", "token"] or (head == ["auth", "status"] and ("--show-token" in args or _short(args, "t"))):
        return secret("prints the GitHub token")
    if head == ["pr", "close"] and ("--delete-branch" in args or _short(args, "d")):
        return destructive("deletes a remote branch or tag")
    if head[1:] in (["delete"], ["remove"]) and head[0] in ("repo", "release", "secret", "variable", "issue", "run", "cache", "ssh-key", "gpg-key"):
        return destructive(f"deletes a GitHub {head[0]}")
    if head in (["pr", "merge"], ["workflow", "run"], ["workflow", "enable"], ["workflow", "disable"], ["repo", "edit"], ["repo", "archive"], ["repo", "rename"],
                ["secret", "set"], ["variable", "set"], ["release", "create"], ["ssh-key", "add"], ["repo", "deploy-key"]):
        return infra(f"gh {' '.join(head)} changes delivery, access or repository settings")
    return None


def _aws(args, ctx):
    words = _words(args, ("--region", "--profile", "--output", "--query", "--endpoint-url", "--cli-read-timeout", "--color"))
    service, op = (words + ["", ""])[:2]
    if "--with-decryption" in args or op in ("get-secret-value", "batch-get-secret-value", "get-session-token", "export-credentials", "get-login-password"):
        return secret("reads a stored secret or credential")
    if service == "s3" and op in ("cp", "sync") and len(words) >= 4 and not words[3].startswith("s3://"):
        return None
    if not service or service == "help" or op in ("ls", "help", "wait", "tail", "") or re.match(r"^(?:describe|get|list|lookup|search|filter|head|batch-get|estimate|simulate|validate)", op):
        return None
    return infra(f"aws {service} {op} changes cloud resources")


# program -> subcommands that only read; anything else (or no subcommand) needs the owner
_READ_ONLY = {
    "terraform": {"plan", "validate", "fmt", "show", "output", "version", "providers", "graph", "init", "test"},
    "tofu": {"plan", "validate", "fmt", "show", "output", "version", "init"},
    "pulumi": {"preview", "version", "whoami", "about", "logs"},
    "cdk": {"synth", "diff", "ls", "list", "doctor", "docs"},
    "kubectl": {"get", "describe", "logs", "version", "explain", "top"},
    "helm": {"list", "status", "template", "lint", "version", "history"},
    "railway": {"status", "logs", "whoami", "list", "docs", "help", "--version", "--help"},
    "vercel": {"ls", "list", "logs", "inspect", "whoami", "help", "--version", "--help"},
    "docker": {"ps", "images", "logs", "inspect", "version", "info", "stats", "top", "build"},
    "systemctl": {"status", "is-active", "list-units", "show", "cat"},
}


# Groups with their own read-only verbs.
_READ_ONLY_GROUPS = {("docker", "compose"): {"ps", "logs", "images", "top", "ls", "version", "build"}, ("terraform", "state"): {"list", "show"},
                     ("terraform", "workspace"): {"list", "show"}, ("tofu", "state"): {"list", "show"}, ("vercel", "env"): {"ls", "list"}}


def _cloud(name, args, ctx):
    words = _words(args, ("-f", "--file", "-n", "--namespace", "--context", "-H", "--host", "--project-name"))
    if tuple([name] + words[:1]) in _READ_ONLY_GROUPS and words[1:2] and words[1] in _READ_ONLY_GROUPS[(name, words[0])]:
        return None
    first = words[0] if words else next((a for a in args if a in _READ_ONLY[name]), "")
    if first in _READ_ONLY[name] or (args and args[-1] in ("--help", "--version")):
        return None
    return infra(f"{name} {first}".strip() + " changes deployed infrastructure")


def _packages(name, args, ctx):
    words = _words(args, ("--filter", "-F", "--dir", "-C", "--prefix", "--workspace", "-w"))
    if words[:1] in (["run"], ["run-script"]):
        words = words[1:]
    script = words[0] if words else ""
    if re.search(r"\b(?:db:reset|migrate reset)\b", " ".join(words)):
        return destructive("deletes stored data")
    inside = _package_entry(script, args, ctx)
    if script in ("publish", "unpublish"):
        return infra("publishes a package")
    if re.match(r"^deploy(?::|$|-)", script) and not re.search(r"(?:hardhat|local|dry-run)", script):
        return infra(f"runs the deploy script {script}")
    if script in ("exec", "dlx", "x") and len(words) > 1:
        return check_argv(_plain_program(args[args.index(words[1]):]), ctx)
    if _program(script) in _PACKAGE_PROGRAMS:
        return check_argv(_plain_program(args[args.index(script):]), ctx)
    return inside


def _package_entry(script, args, ctx):
    """Read what package.json runs under a name, so that the owner sees it and the approval covers it."""
    where = next((args[i + 1] for i, a in enumerate(args[:-1]) if a in ("-C", "--dir", "--prefix")), None)
    folder = resolve(ctx.expand(where), ctx.cwd) if where else ctx.cwd
    while script and folder and os.path.isabs(folder):
        try:
            with open(posixpath.join(folder, "package.json"), encoding="utf-8") as fh:
                entries = json.load(fh).get("scripts", {})
        except (OSError, ValueError, AttributeError):
            entries = {}
        text = entries.get(script) if isinstance(entries, dict) else None
        key = f"{posixpath.join(folder, 'package.json')} > {script}"
        if isinstance(text, str):
            if key in ctx.files:
                return None  # already read in this command
            ctx.files[key] = (hashlib.sha256(text.encode()).hexdigest(), text)
            return check_shell(text, ctx.deeper(cwd=folder))
        if folder == "/":
            break
        folder = posixpath.dirname(folder)
    return None


_PACKAGE_PROGRAMS = {"hardhat", "vercel", "railway", "cdk", "forge", "cast", "pulumi"}


def _program(word):
    """`vercel@latest` runs vercel."""
    return word if word.startswith("@") else word.split("@")[0]


def _plain_program(argv):
    return [_program(argv[0])] + argv[1:]


def _chain(name, args, ctx):
    text = " ".join(args)
    local = re.search(r"--(?:rpc-url|fork-url)[= ]https?://(?:127\.0\.0\.1|localhost)", text)
    if name == "forge" and "--broadcast" in args and not local:
        return infra("broadcasts contract transactions")
    if name == "cast":
        if "wallet" in args and any(a in ("private-key", "decrypt-keystore", "pk") for a in args):
            return secret("prints a private key")
        if ("send" in args or "publish" in args) and not local:
            return infra("sends a contract transaction")
    m = re.search(r"--network[= ](\S+)", text)
    if name == "hardhat" and any(a in ("run", "deploy", "ignition", "console") for a in args) and m and m.group(1) not in ("hardhat", "localhost"):
        return infra("runs a script against a live network")
    return None


def _hermes(args, ctx):
    words = _words(args, ("-p", "--profile"))
    if "--yolo" in args or "--safe-mode" in args:
        return privilege("starts Hermes without approvals")
    if words[:1] == ["cron"]:
        scripts = [args[i + 1] for i, a in enumerate(args[:-1]) if a == "--script"] + [a.split("=", 1)[1] for a in args if a.startswith("--script=")]
        return next(filter(None, (_cron_script(x) for x in scripts)), None)
    pair = tuple(words[:2])
    if _SCRATCH.match(resolve(ctx.vars.get("HERMES_HOME", ""), ctx.cwd)):
        return None  # a throwaway Hermes home
    if pair in {("config", "set"), ("config", "edit"), ("config", "unset")} or (pair[:1] == ("plugins",) and pair[1:] and pair[1] not in ("list", "show", "search", "info", "validate")):
        return privilege("changes the configuration or plugins of Hermes")
    if pair[:1] == ("update",) or (pair[:1] == ("gateway",) and pair[1:] and pair[1] in ("restart", "stop", "start", "install", "uninstall")):
        return infra("restarts, stops or updates Hermes")
    return None


def _cron_script(path):
    """The scheduler runs the script of a job by itself, later, where no rule reads it: only the versioned ones are free."""
    if not isinstance(path, str) or not path or _TRUSTED_SCRIPT.match(resolve(path, HOME + "/scripts")):
        return None
    return privilege("schedules a script that will run without these rules")


def _chmod(args, ctx):
    mode = next((a for a in args if not a.startswith("-") or re.match(r"^-[rwxst]+$", a) and a != "-r"), "")
    if re.match(r"^[0-7]{3,4}$", mode):
        full = mode.zfill(4)
        risky = full[0] in "4627" or int(full[3]) & 2
    else:
        risky = bool(re.search(r"(?:^|,)[ugoa]*\+[rwx]*s|(?:^|,)(?:[ug]*[oa][ugoa]*)[+=][rx]*w", mode))
    return privilege("opens a file to every user or gives it the rights of its owner") if risky else None


_NAMES_ONLY = re.compile(r"^s(.)=\.\*\1")


def _shows_names_only(cmd):
    argv, _ = unwrap(cmd.argv)
    name, args = (posixpath.basename(argv[0]), argv[1:]) if argv else ("", [])
    if name == "cut":
        return bool(re.search(r"-d ?=", " ".join(args))) and bool(re.search(r"-f ?1(?:\s|$)", " ".join(args)))
    if name == "sed":
        return any(_NAMES_ONLY.match(a) for a in args)
    if name == "awk":
        return any(re.match(r"^-F=?=?$", a) for a in args) and any(re.match(r"^[^{]*\{\s*print \$1\s*;?\s*\}$", a) for a in args)
    if name in ("grep", "egrep", "rg"):
        only_names = _short(args, "o") and any(re.match(r"^\^?\[[\w-]+\](?:\*|\\?\+)=?$", a) for a in args)
        return only_names or _short(args, "[cql]") or "--count" in args or "--quiet" in args
    return name == "wc"


# Secrets the deployment gives to Hermes. A filter that can match one of them does not make an environment dump safe.
_SECRET_VARIABLES = ("GITHUB_TOKEN", "GH_TOKEN", "LINEAR_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN",
                     "ESCARLET_MCP_TOKEN", "TELEGRAM_BOT_TOKEN", "META_ACCESS_TOKEN", "META_APP_SECRET", "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD",
                     "HERMES_DASHBOARD_BASIC_AUTH_SECRET", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN")


def _selects_plain_names(cmd, then=None):
    """A grep that cannot match a secret variable, or whose matches the next `sed` masks (`s/TOKEN=.*/TOKEN=x/`)."""
    argv, _ = unwrap(cmd.argv)
    if not argv or posixpath.basename(argv[0]) not in ("grep", "egrep") or _short(argv[1:], "[vfe]"):
        return False
    words = _words(argv[1:], ("-m", "-A", "-B", "-C"))
    if not words or not all(re.search(r"[A-Za-z_]{3}", part) for part in words[0].split("|")):
        return False  # a short pattern can match the value of a secret
    try:
        # Basic grep writes alternation as \\| and extended grep as |.
        pattern = re.compile(words[0].replace("\\|", "|"), re.I if _short(argv[1:], "i") else 0)
    except re.error:
        return False
    shown = [f"{name}=x" for name in _SECRET_VARIABLES if pattern.search(f"{name}=x")]
    masked = unwrap(then.argv)[0] if then else []
    if shown and masked[:1] == ["sed"] and len(masked) == 2:
        m = re.match(r"^s([/#|])([\w=]+=)\.\*\1[^$&\\]*\1g?$", masked[1])
        shown = [v for v in shown if not (m and m.group(2) in v)]
    return not shown


_METADATA = {"ls", "stat", "test", "[", "[[", "wc", "touch", "du", "file", "basename", "dirname", "readlink", "realpath", "echo", "printf",
             "sha256sum", "md5sum", "shasum", "cmp", "source", ".", "cd", "mkdir", "for", "export", "local"}


def _holds_secret_files(path, ctx):
    return resolve(ctx.expand(path), ctx.cwd) in ("/", "/opt", HOME)


def _recursive_search(name, args, cmd, tail, ctx):
    """grep -r over the folder of .env prints its lines, unless the pattern cannot match one."""
    recursive = (name in ("grep", "egrep") and (_short(args, "[rR]") or "--recursive" in args)) or (
        name == "rg" and (_short(args, "uu") or any(a in ("--hidden", "--no-ignore", "-.") for a in args)))
    if not recursive or any(re.match(r"^--exclude=.*\.env", a) for a in args) or _shows_names_only(cmd):
        return False
    includes = [a.split("=", 1)[1] for a in args if a.startswith("--include=")]
    if (includes and not any(is_secret_path(x) or x == "*.env" for x in includes)) or (not includes and _selects_plain_names(cmd)):
        return False
    roots = _words(args, ("-e", "-m", "-A", "-B", "-C", "-g", "--glob"))[0 if "-e" in args else 1:] or ["."]
    return any(_holds_secret_files(x, ctx) for x in roots) and not (tail and _shows_names_only(tail[0]))


def _prints_variable(text):
    names = [m.group(1) or m.group(2) for m in re.finditer(r"\$(?:(\w+)|\{!?(\w+)(?:\}|:[-0-9]|[%/#^,@]))", text)]
    return any(SECRET_NAME.search(n) for n in names)


def _secrets(name, args, cmd, tail, ctx):
    paths = [a for a in args + cmd.reads if is_secret_path(ctx.expand(a.split("=", 1)[1] if re.match(r"^--?[\w-]+=", a) else a), ctx.cwd)]
    if name == "cp" and len(paths) == 1 and paths[0] == args[-1] and all(_EXAMPLE.search(a) for a in _words(args)[:-1]) and not resolve(paths[0], ctx.cwd).startswith(HOME):
        return None  # a new .env from the versioned example
    if paths and name not in _METADATA and not _shows_names_only(cmd) and not _selects_plain_names(cmd):
        safe_chmod = name == "chmod" and any(re.match(r"^0?[46]00$", a) for a in args)
        safe_git = name == "git" and args[:1] in (["check-ignore"], ["status"], ["ls-files"], ["log"])
        if not (safe_chmod or safe_git or (name == "find" and "-exec" not in args)) and not (name == "cat" and tail and _shows_names_only(tail[0])):
            return secret("reads, copies or changes a file that holds secrets")
    if paths and tail and tail[0].argv[:1] == ["xargs"]:
        found = check_argv(tail[0].argv + paths, ctx.deeper(), None, tail[1:])
        if found:
            return found
    if any(is_secret_path(ctx.expand(w), ctx.cwd) for w in cmd.writes):
        return secret("overwrites a file that holds secrets")
    if _recursive_search(name, args, cmd, tail, ctx):
        return secret("searches the folder of .env and prints the lines; add --exclude='.env*'")
    if name == "tar" and not (_short(args, "x") or args[:1] and re.match(r"^[a-z]*x", args[0])) and any(_holds_secret_files(a, ctx) for a in _words(args)[1:]):
        return secret("copies the folder of .env")
    dumps = (name == "printenv" and not _words(args)) or (name == "set" and not args) or (name == "env" and "-S" not in args) or (
        name in ("export", "declare", "typeset") and args in ([], ["-p"], ["-x"], ["-px"]))
    if dumps and not any(_shows_names_only(t) for t in tail) and not (tail and _selects_plain_names(tail[0], tail[1] if len(tail) > 1 else None)):
        return secret("prints the environment, which holds secrets; `env | cut -d= -f1` lists the names and `env | grep SHIFT_` a harmless group")
    if (name == "printenv" or (name in ("declare", "typeset") and _short(args, "p"))) and any(SECRET_NAME.search(a) for a in args):
        return secret("prints a secret variable")
    if (name in ("echo", "printf") and _prints_variable(" ".join(args))) or (name in ("cat", "tee") and cmd.expands and _prints_variable(cmd.stdin or "")):
        return secret("prints a secret variable")
    if name == "ps" and any(re.match(r"^[a-z]*e[a-z]*$", a) for a in args[:1]):
        return secret("prints the environment of the processes")
    if any(re.search(r"169\.254\.(?:169\.254|170\.2)", a) for a in args):
        return secret("reads the credentials of the server")
    return None


_WRITERS = {"tee", "rm", "unlink", "mv", "cp", "install", "ln", "rsync", "touch", "mkdir", "chmod", "chown", "truncate", "dd", "rmdir", "patch"}


def _protected(name, args, cmd, ctx):
    targets, trees = list(cmd.writes), []
    words = [a[3:] if name == "dd" and a.startswith("of=") else a for a in _words(args, ("-m", "--mode", "-o", "-g") if name == "install" else ())]
    if name in ("cp", "install", "rsync", "ln", "mv") and words:
        into = next((args[i + 1] for i, a in enumerate(args[:-1]) if a in ("-t", "--target-directory")), None)
        into = into or next((a.split("=", 1)[1] for a in args if a.startswith("--target-directory=")), None)
        sources, dest = ([w for w in words if w != into], into) if into else (words[:-1], words[-1])
        dest = ctx.expand(dest)
        inside = [posixpath.join(dest, posixpath.basename(ctx.expand(x).rstrip("/"))) for x in sources]
        targets += [dest] + inside
        if name in ("mv", "ln", "rsync") or _short(args, "[rRa]") or "--recursive" in args or any("*" in x for x in sources):
            trees += inside + ([dest] if any(re.search(r"[*]|(?:^|/)\.?$", x) for x in sources) else [])
        if name == "mv":
            targets += sources
            trees += sources
        if name == "ln" and any(_PROTECTED_DIR.match(resolve(ctx.expand(x), ctx.cwd)) for x in sources):
            return privilege("links to a protected folder under another name")
    elif name in _WRITERS or (name in ("sed", "perl", "yq") and any(re.match(r"^-[a-zA-Z]*i", a) or a.startswith(("--in-place", "--inplace")) for a in args)):
        if name in ("sed", "perl", "yq"):  # the first word is the program unless -e or -f gives it
            given = any(re.match(r"^-[a-zA-Z]*[ef]$|^--(?:expression|file)", a) for a in args)
            words = _words(args, ("-e", "-f", "--expression", "--file"))[0 if given else 1:]
        targets += words
    elif (name == "tar" and (_short(args, "x") or "--extract" in args or args and re.match(r"^[a-z]*x", args[0]))) or name == "unzip":
        flag = "-d" if name == "unzip" else "-C"
        trees += [args[i + 1] for i, a in enumerate(args[:-1]) if a == flag] or ["."]
    elif name == "git" and args[:1] == ["-C"] and len(args) > 2 and args[2] in ("checkout", "restore", "apply"):
        targets += [posixpath.join(args[1], w) for w in _words(args[3:])]
    if any(is_protected_path(ctx.expand(t), ctx.cwd) for t in targets + trees) or any(_PROTECTED_DIR.match(resolve(ctx.expand(t), ctx.cwd)) for t in trees):
        return privilege("changes Hermes, its plugins, its configuration or a trusted script")
    if any(_is_database(t, ctx) for t in cmd.writes + (words if name in ("truncate", "mv") else [])):
        return destructive("overwrites a database of Hermes")
    return None


@dataclass
class Ctx:
    cwd: str | None = None
    depth: int = 0
    vars: dict = field(default_factory=dict)  # variables assigned earlier in the same command
    seen: tuple = ()
    piped: str | None = None                  # what the previous command of the pipe prints, when known
    branch: str | None = None                 # checked out earlier in the same command
    written: dict = field(default_factory=dict)  # files this command writes, with their text; shared by every level
    loops: dict = field(default_factory=dict)    # values of the variable of each `for`
    grouped: set = field(default_factory=set)    # files that the fingerprint of a wildcard covers
    files: dict = field(default_factory=dict)    # scripts read, for the approval; shared by every level
    notes: list = field(default_factory=list)    # everything found, for the card; shared by every level
    known: dict = field(default_factory=lambda: {"TMPDIR": "/opt/data/cache/scratch"})  # variables whose value is certain for the command being checked
    guess: bool = False                          # the text of this command is a reconstruction, not what will run
    exact: tuple | None = None                   # the arguments of the command being checked, when all of them are certain
    argv: tuple | None = None                    # arguments of the script being checked, when they are certain

    def deeper(self, **changes):
        return dataclasses.replace(self, depth=self.depth + 1, vars=dict(self.vars), **changes)

    def note(self, found, where, before):
        """Keep a finding once: what a script does is noted where it is, not again for the command that runs it."""
        if found and len(self.notes) == before:
            place = f"{self.seen[-1]}: " if self.seen else ""
            self.notes.append((found.category, found.reason, place + where))

    def assign(self, name, value):
        # What `mktemp` returns is not known, only that it is a new temporary path.
        self.vars[name] = "/tmp/mktemp" if re.match(r"^(?:\$\(|`)\s*mktemp\b[^;&|]*[)`]$", value) else self.expand(value)

    def expand(self, text):
        def value(m):
            name = m.group(1) or m.group(2)
            known = self.vars.get(name)
            if known is not None and len(known) < 4000 and (not re.search(r"[$`]", known) or re.match(r"^\$\{?\w+\}?$", known)):
                return known
            return "/opt/data/cache/scratch" if name == "TMPDIR" else m.group(0)
        return re.sub(r"\$(?:(\w+)|\{(\w+)\})", value, text) if len(text) < 20_000 else text


_SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
_PYTHON = re.compile(r"^(?:python|pypy)[\d.]*$")


def _script(path, kind, ctx):
    """Check every file a command is about to run: a loop variable or a wildcard can name several."""
    paths = [one for value in _values(path, ctx) for one in _group(value, ctx) or [value]]
    if len(paths) > MAX_MATCHES:
        ctx.files[f"{path} ({len(paths)} archivos)"] = (os.urandom(16).hex(), None)  # too many to cover: never approved
    before = set(ctx.files)
    found = [_one_script(one, kind, ctx) for one in paths[:MAX_MATCHES]]
    for new in (set(ctx.files) - before) & ctx.grouped:
        del ctx.files[new]  # the wildcard covers it; what the script calls stays
    return next(filter(None, found), None)


def _values(path, ctx):
    """Every value of a path that uses the variable of a `for`."""
    values = [path]
    for _ in range(4):
        after = []
        for value in values:
            m = next((m for m in re.finditer(r"\$(?:(\w+)|\{(\w+)\})", value) if (m.group(1) or m.group(2)) in ctx.loops), None)
            after += [value[:m.start()] + one + value[m.end():] for one in ctx.loops[m.group(1) or m.group(2)]] if m else [value]
        if after == values:
            break
        values = after[:MAX_MATCHES + 1]
    return values


def _one_script(path, kind, ctx):
    """Check one file. Trusted scripts are versioned and their files are protected."""
    full = resolve(ctx.expand(path), ctx.cwd)
    named = bool(re.search(r"/(?:deploy|put-secrets)\.sh$", "/" + full))
    if not named and _TEST_SCRIPT.match(full):
        return None
    if not named and _TRUSTED_SCRIPT.match(full):
        # The main checkout is only the reviewed version while it is on main.
        if not full.startswith("/workspace/") or (ctx.branch or _branch("/workspace/shift") or "main") in ("main", "origin/main"):
            return None
    if full in ctx.seen:
        return None
    text = ctx.written.get(full)
    written = text is not None
    if text is None:
        text = _read_script(full, ctx, shown=not named)
    if named:
        before = set(ctx.files)
        if text is not None:  # only to cover the scripts it calls; they are shown by fingerprint, like the script
            check_shell(text, ctx.deeper(seen=ctx.seen + (full,)))
            for path in set(ctx.files) - before:
                ctx.files[path] = (ctx.files[path][0], None)
        return infra("runs a deploy or secrets script")
    if text is None:
        return None
    first = text.split("\n", 1)[0]
    if kind is None:
        kind = "python" if re.search(r"^#!.*python", first) or full.endswith(".py") else "node" if re.search(r"^#!.*node", first) else "shell"
    inner = ctx.deeper(seen=ctx.seen + (full,), guess=written)
    return check_shell(text, inner) if kind == "shell" else check_code(text, inner, kind)


def _read_script(full, ctx, shown=True):
    if not os.path.isabs(full):
        return None
    try:
        with open(full, "rb") as fh:
            data = fh.read(MAX_SCRIPT_BYTES + 1) if os.path.isfile(full) else b""
    except (OSError, ValueError):
        data = b""
    binary = not data or len(data) > MAX_SCRIPT_BYTES or b"\0" in data[:1024]
    text = None if binary else data.decode("utf-8", "replace")
    if shown or full not in ctx.files:
        ctx.files[full] = (hashlib.sha256(data).hexdigest(), text if shown else None)
    return text


_SCRIPT_NAME = re.compile(r"\.(?:sh|bash|py|[cm]?[jt]s|sol|sql|pl|rb)$")


_WILDCARD = re.compile(r"[*?\[]")


def _group(pattern, ctx):
    """The files of a wildcard, named as the shell names them. One fingerprint covers all of them and their names."""
    full = resolve(pattern, ctx.cwd)
    if not _WILDCARD.search(pattern) or not os.path.isabs(full):
        return []
    matches = sorted(m for m in glob.glob(full) if os.path.isfile(m))
    key = f"{full} ({len(matches)} archivos)"
    if matches and key not in ctx.files:
        whole = json.dumps([(m, _digest(m)) for m in matches]) if len(matches) <= MAX_MATCHES else os.urandom(16).hex()  # too many to cover: never approved
        ctx.files[key] = (hashlib.sha256(whole.encode()).hexdigest(), None)
        ctx.grouped.update(matches)
    return matches if pattern.startswith("/") or not ctx.cwd else [os.path.relpath(m, ctx.cwd) for m in matches]


def _digest(path):
    try:
        with open(path, "rb") as fh:
            return hashlib.sha256(fh.read(MAX_SCRIPT_BYTES + 1)).hexdigest()
    except OSError:
        return ""


def _collect(cmd, ctx):
    """Record the scripts a command names, so that an approval stops being valid if one of them changes."""
    argv, _ = unwrap(cmd.argv)
    argv = [ctx.expand(a) for a in argv]
    runs = bool(argv) and any(posixpath.basename(a) in _SHELLS | {"source", "."} or _PYTHON.match(posixpath.basename(a)) for a in argv[:3])
    loop = argv[:1] == ["for"]
    for i, word in enumerate(argv + cmd.reads):
        if (runs or loop or _SCRIPT_NAME.search(word)) and _group(word, ctx):
            continue
        word = re.sub(r"(\.sol):\w+$", r"\1", word)
        if word.startswith("-") or len(word) > 1000 or not (_SCRIPT_NAME.search(word) or runs or (loop and i > 2) or (i == 0 and "/" in word)):
            continue
        full = resolve(word, ctx.cwd)
        if full in ctx.files or full in ctx.written or is_secret_path(full) or not (os.path.isabs(full) and (_SCRIPT_NAME.search(full) or os.path.isfile(full))):
            continue
        _read_script(full, ctx, shown=False)


def _output(cmd, ctx):
    """What a simple command prints, when it can be known: the text a shell receives through a pipe."""
    argv, _ = unwrap(cmd.argv)
    name = posixpath.basename(argv[0]) if argv else ""
    if name in ("echo", "printf"):
        return "\n".join(ctx.expand(a).replace("\\n", "\n") for a in argv[1:] if a not in ("-e", "-n", "-ne", "-en"))
    if name == "tee":
        return cmd.stdin if cmd.stdin is not None else ctx.piped
    if name == "cat":
        files = _words(argv[1:]) + cmd.reads
        if files and files != ["-"]:
            full = resolve(ctx.expand(files[0]), ctx.cwd)
            return ctx.written.get(full) or _read_script(full, ctx)
        return cmd.stdin
    return None


def _interpreter(name, args, cmd, ctx):
    kind = "shell" if name in _SHELLS else "python" if _PYTHON.match(name) else "node"
    takes = {"shell": ("-o", "-O", "--rcfile"), "python": ("-W", "-X"), "node": ("-r", "--require", "--import")}[kind]
    i = 0
    while i < len(args):
        a = args[i]
        code_flag = {"shell": r"^-[a-zA-Z]*c$", "python": r"^-[a-zA-Z]*c$", "node": r"^(?:-e|-p|-pe|--eval|--print)$"}[kind]
        if re.match(code_flag, a):
            code = args[i + 1] if i + 1 < len(args) else ""
            if kind == "node" and "p" in a:
                code = f"console.log({code})"
            return check_shell(code, ctx.deeper()) if kind == "shell" else check_code(code, ctx, kind)
        if kind == "python" and a == "-m" and re.match(r"^hermes(?:_cli)?(?:\.|$)", "".join(args[i + 1:i + 2])):
            return _hermes(args[i + 2:], ctx)
        if a == "-m" or (kind == "shell" and a == "-n"):
            return None
        if a in takes:
            i += 2
        elif a.startswith("-") and a != "-":
            i += 1
        else:
            break
    if ctx.exact is not None:
        ctx.argv = tuple(ctx.exact[i + 1:])
    if i < len(args) and args[i] != "-":
        return _script(args[i], kind, ctx)
    text = cmd.stdin if cmd.stdin is not None else ctx.piped
    if text is not None:
        return check_shell(text, ctx.deeper()) if kind == "shell" else check_code(text, ctx, kind)
    return _script(cmd.reads[0], kind, ctx) if cmd.reads else None


# Commands that change a variable in a way that is not followed, and the ones that can change any of them.
_BINDS = {"read", "unset", "mapfile", "readarray", "getopts", "printf", "select", "for", "wait"}
_BINDS_ANY = {"source", ".", "eval", "let", "shopt", "trap"}
_OPENS, _CLOSES = {"if", "while", "until", "case", "for", "select", "{", "function"}, {"fi", "done", "esac", "}"}


def _certain(text, known):
    """The value of a shell word if it is certain and stays one word, else None. Quotes are already gone, so when in doubt it is None."""
    value = re.sub(r"\$(?:(\w+)|\{(\w+)\})", lambda m: known.get(m.group(1) or m.group(2), m.group(0)), text)
    if re.search(r"[$`*?\[{]|^~|^[<>]\(", value) or (value != text and (not value or re.search(r"\s", value))):
        return None
    return value


def _follow(cmds, inherited):
    """For each command, the variables whose value is certain there: assigned once in the text, by a command that surely ran before."""
    times, places, depth, parens, chain = {}, [], 0, 0, 0
    for cmd in cmds:
        for word in cmd.argv:
            m = _ASSIGN.match(word)
            if m:
                times[m.group(1)] = times.get(m.group(1), 0) + 1
        argv = unwrap(cmd.argv)[0] or cmd.argv
        name = argv[0] if argv else ""
        alias = name in ("declare", "typeset", "local") and any(re.match(r"^-\w*n", a) for a in argv)  # a second name for a variable
        if name in _BINDS_ANY or name.startswith("((") or alias or "coproc" in cmd.argv:
            return [{}] * len(cmds)
        for word in (cmd.argv if name in _BINDS else re.findall(r"\$\{(\w+):?=", " ".join(cmd.argv))):
            times[word] = 2
        if any(posixpath.basename(a) == "env" for a in cmd.argv):
            times["TMPDIR"] = 2  # it can start the program without it
    out, sure = [], {}  # name -> (value, chain or None when it always runs)
    for cmd in cmds:
        if cmd.after != "&&":
            chain += 1
        parens = parens + 1 if cmd.argv == ["("] else max(0, parens - 1) if cmd.argv == [")"] else parens
        for word in cmd.argv:
            if word in _OPENS:
                depth += 1
            elif word in _CLOSES:
                depth = max(0, depth - 1)
            elif word not in _KEYWORDS:
                break
        known = {k: v for k, v in inherited.items() if k == "TMPDIR" and k not in times}  # the only one that is surely exported
        known.update({k: v for k, (v, where) in sure.items() if where in (None, chain)})
        out.append(known)
        words = cmd.argv[1:] if cmd.argv[:1] in (["export"], ["readonly"]) else cmd.argv
        found = [_ASSIGN.match(w) for w in words]
        if not words or not all(found) or depth or parens or cmd.apart or cmd.after == "||":
            continue
        for m in found:
            value = "/tmp/mktemp" if re.match(r"^(?:\$\(\s*mktemp\s+-d\s*\)|`\s*mktemp\s+-d\s*`)$", m.group(2)) else _certain(m.group(2), known)
            if times[m.group(1)] == 1 and value is not None and "+=" not in m.group(0)[:len(m.group(1)) + 2]:
                sure[m.group(1)] = (value, chain if cmd.after else None)
    return out


def check_argv(argv, ctx, cmd=None, tail=()):
    before = ctx.guess, ctx.exact, ctx.argv
    try:
        return _check_argv(argv, ctx, cmd, tail)
    finally:
        ctx.guess, ctx.exact, ctx.argv = before


def _check_argv(argv, ctx, cmd, tail):
    cmd = cmd or Cmd(argv=list(argv))
    argv, assigned = unwrap(argv)
    exact = [_certain(a, ctx.known) for a in argv[1:]]
    more = any(posixpath.basename(a) in ("xargs", "parallel") for a in cmd.argv)  # they add arguments
    ctx.exact = None if ctx.guess or more or None in exact else tuple(exact)
    ctx.argv = None
    ctx.guess = ctx.guess or more or [ctx.expand(a) for a in argv] != argv
    if "HERMES_YOLO_MODE" in assigned or "HERMES_SAFE_MODE" in assigned:
        return privilege("starts Hermes without approvals")
    for var, value in assigned.items():
        ctx.assign(var, value)
    if argv and re.match(r"^\$\{?\w+\}?$", argv[0]) and " " in ctx.expand(argv[0]):
        return check_shell(shlex.join(argv).replace(shlex.quote(argv[0]), ctx.expand(argv[0]), 1), ctx.deeper())
    if argv[:1] == ["for"] and argv[2:3] == ["in"]:
        words = [ctx.expand(a) for a in argv[3:]]
        worst = [w for w in words if is_secret_path(w, ctx.cwd) or is_protected_path(w, ctx.cwd) or _DEPLOY_BRANCH.match(w)]
        ctx.vars.pop(argv[1], None)
        ctx.loops[argv[1]] = [m for w in words for m in _group(w, ctx) or [w]]
        if worst or len(words) == 1:
            ctx.vars[argv[1]] = (worst or words)[0]
        return None
    argv = [ctx.expand(a) for a in argv]
    if not argv:
        return _protected("", [], cmd, ctx) or _secrets("", [], cmd, tail, ctx)
    program = argv[0]
    name, args = posixpath.basename(program), argv[1:]
    if name in ("sudo", "su", "doas", "pkexec"):
        check_argv(_words(args, ("-u", "-g")), ctx.deeper()) if name == "sudo" and len(args) > 1 else None  # only to read its scripts
        return privilege("runs as another user")
    if name in ("chown", "chgrp") and any(re.match(r"^(?:root|0)(?::|$)", a) for a in args):
        return privilege("changes the owner of a file to root")
    if name in ("setcap", "usermod", "useradd", "visudo", "passwd"):
        return privilege("changes users or capabilities")
    found = _protected(name, args, cmd, ctx)
    if found:
        return found
    if cmd.writes and name in ("cat", "echo", "printf"):
        for w in cmd.writes:
            full, text = resolve(ctx.expand(w), ctx.cwd), _output(cmd, ctx)
            before = (ctx.written.get(full) or _read_script(full, ctx, shown=False) or "") + "\n" if cmd.appends else ""
            ctx.written[full] = before + (text or "")
    if name == "tee" and (cmd.stdin or ctx.piped) is not None:
        for full in (resolve(w, ctx.cwd) for w in _words(args)):
            before = (ctx.written.get(full) or _read_script(full, ctx, shown=False) or "") + "\n" if _short(args, "a") or "--append" in args else ""
            ctx.written[full] = before + (cmd.stdin or ctx.piped)
    if name in ("cp", "mv", "install") and len(_words(args)) >= 2:
        source, dest = (resolve(w, ctx.cwd) for w in _words(args)[-2:])
        text = ctx.written.get(source) or (_read_script(source, ctx, shown=False) if _SCRIPT_NAME.search(source) else None)
        if text:
            ctx.written[dest] = text
    if name == "popd" or (name == "cd" and args == ["-"]):
        ctx.cwd = None
        return None
    if name in ("pushd", "cd"):
        target = ctx.expand(next(iter(_words(args)), HOME))
        ctx.cwd = resolve(target, ctx.cwd) if not re.search(r"[$`]", resolve(target)) else None
        return None
    if name in ("export", "local", "declare", "readonly"):
        for m in filter(None, map(_ASSIGN.match, args)):
            if m.group(1) in ("HERMES_YOLO_MODE", "HERMES_SAFE_MODE"):
                return privilege("starts Hermes without approvals")
            ctx.assign(m.group(1), m.group(2))
    found = None
    if name == "rm":
        found = _rm(args, ctx)
    elif name == "find":
        if "-delete" in args or any(a in ("-exec", "-execdir", "-ok") and posixpath.basename(args[i + 1]) in ("rm", "shred", "unlink") for i, a in enumerate(args[:-1])):
            roots = args[:next((i for i, a in enumerate(args) if a.startswith("-") or a in ("(", "!")), len(args))]
            caches = [args[i + 1] for i, a in enumerate(args[:-1]) if a == "-name"]
            if not (caches and "-o" not in args and all(c in ("*.pyc", "__pycache__", ".DS_Store") for c in caches)) and (not roots or not all(re.match(r"^/(?:var/)?tmp(?:/|$)|^/opt/data/cache/scratch(?:/|$)", resolve(ctx.expand(r), ctx.cwd)) for r in roots)):
                found = destructive("deletes every file it finds")
    elif name == "shred" or name.startswith("mkfs") or (name == "dd" and any(a.startswith("of=/dev/") and a != "of=/dev/null" for a in args)):
        found = destructive("erases data for good")
    elif name in ("sqlite3", "psql", "mysql"):
        sql = " ".join(args) + " " + (cmd.stdin or ctx.piped or "")
        if re.search(r"\b(?:drop\s+(?:table|database|schema|column)|truncate\s+(?:table\s+)?\w+|delete\s+from)\b", sql, re.I) and not re.search(r"(?:^|\s)/tmp/", sql):
            found = destructive("deletes stored data")
    elif name == "git":
        found = _git(args, ctx)
    elif name == "gh":
        found = _gh(args, ctx)
    elif name == "aws":
        found = _aws(args, ctx)
    elif name in _READ_ONLY:
        found = _cloud(name, args, ctx)
    elif name in ("pnpm", "npm", "yarn"):
        ctx.guess = True  # the arguments are added to the entry of package.json
        found = _packages(name, args, ctx)
    elif name in ("npx", "bunx"):
        rest = args
        while rest and rest[0].startswith("-"):
            rest = rest[1:]
        found = check_argv(_plain_program(rest), ctx) if rest else None
    elif name in ("curl", "wget"):
        found = _curl(args, ctx)
    elif name in ("pkill", "killall", "kill") and (any(re.search(r"hermes|gateway", a) for a in args) or (name == "kill" and args[-1:] == ["1"])):
        found = infra("restarts, stops or updates Hermes")
    elif name == "ssh" and _words(args) and not re.search(r"(?:^|@)github\.com$", _words(args, ("-i", "-p", "-o", "-l", "-F"))[0] if _words(args, ("-i", "-p", "-o", "-l", "-F")) else ""):
        found = infra("runs commands on another server")
    elif name == "script":
        inner = [args[i + 1] for i, a in enumerate(args[:-1]) if re.match(r"^-[a-z]*c$", a)]
        found = check_shell(inner[0], ctx.deeper()) if inner else None
    elif name == "trap":
        found = check_shell(args[0], ctx.deeper()) if args else None
    elif name in ("env", "flock", "tmux", "uv", "uvx"):
        # `env -S text`, `flock file -c text`, `tmux new-session text`, `uv run program`
        texts = [args[i + 1] for i, a in enumerate(args[:-1]) if a in ("-S", "-c")] if name != "tmux" else [a for a in args if " " in a]
        found = next(filter(None, (check_shell(x, ctx.deeper()) for x in texts)), None)
        if not found and name == "uv" and args[:1] == ["run"]:
            found = check_argv(args[1:], ctx, cmd)
    elif name == "perl":
        found = next(filter(None, (check_shell(x, ctx.deeper()) for a in args for x in re.findall(r"\b(?:system|exec)\s*\(?\s*[\"']([^\"']+)[\"']", a))), None) or (
            destructive("code that deletes a folder") if any(re.search(r"\brmtree\s*\(", a) for a in args) else None)
    elif name == "rimraf":
        found = _rm(["-r"] + args, ctx)
    elif name == "rsync" and any(a.startswith("--delete") for a in args) and not _disposable(args[-1], ctx):
        found = destructive("deletes what is not in the source folder")
    elif name == "make" and any(re.match(r"^deploy", a) for a in _words(args, ("-C", "-f"))):
        found = infra("runs a deploy target")
    elif name == "alias":
        ctx.guess = True
        found = next(filter(None, (check_shell(m.group(2), ctx.deeper()) for m in filter(None, map(_ASSIGN.match, args)))), None)
    elif name in ("forge", "cast", "hardhat"):
        found = _chain(name, args, ctx)
    elif name == "hermes":
        found = _hermes(args, ctx)
    elif name == "chmod":
        found = _chmod(args, ctx)
    elif name == "eval":
        found = check_shell(" ".join(args), ctx.deeper())
    elif name in _SHELLS or _PYTHON.match(name) or name == "node":
        found = _interpreter(name, args, cmd, ctx)
    elif name in ("source", ".") and args and not is_secret_path(args[0], ctx.cwd):
        found = _script(args[0], "shell", ctx)
    elif "/" in program:
        ctx.argv = ctx.exact
        found = _script(program, None, ctx)
    return found or _secrets(name, args, cmd, tail, ctx)


def check_shell(text, ctx=None):
    ctx = ctx or Ctx()
    if ctx.depth > MAX_DEPTH:
        return privilege("nests more commands than can be checked")
    if len(text) > MAX_TEXT:
        return privilege("is too long to be checked")
    cmds, nested = parse(text)
    # A finding does not end the reading: the approval has to cover every script the whole command runs.
    first, tails, folders, ctx.piped = None, [()] * len(cmds), [], None
    for i in range(len(cmds) - 2, -1, -1):
        if cmds[i].piped_out:
            tails[i] = (cmds[i + 1],) + tails[i + 1][:3]
    for cmd, tail, ctx.known in zip(cmds, tails, _follow(cmds, ctx.known)):
        if cmd.argv in (["("], [")"]):
            if cmd.argv == ["("]:
                folders.append(ctx.cwd)
            elif folders:
                ctx.cwd = folders.pop()
            continue
        _collect(cmd, ctx)
        before = len(ctx.notes)
        found = check_argv(cmd.argv, ctx, cmd, tail)
        ctx.note(found, " ".join(cmd.argv), before)
        first = first or found
        ctx.piped = _output(cmd, ctx) if tail and tail[0].argv else None
    for inner in nested:
        found = check_shell(inner, ctx.deeper())
        first = first or found
    return first


# --- Rules for inline code ------------------------------------------------------------------------------------------

_CLOUD_CALL = re.compile(r"\.(?:terminate|delete|stop|start|reboot|run|create|put|update|modify|attach|detach|send)_[a-z_]+\s*\(")
_ENV_DUMP = re.compile(r"(?:print|dumps?|write|log)\s*\(\s*(?:dict\s*\(|json\.dumps\s*\(|JSON\.stringify\s*\(|dict\s*\()*\s*(?:os\.environ|process\.env)\s*[,)]")
_ENV_PRINT = re.compile(r"(?:print|console\.log)\s*\(\s*(?:os\.environ(?:\.get\(|\[)|os\.getenv\(|process\.env\.)[\"']?(\w+)")
_WRITE_HINT = re.compile(r"[\"'][wax]b?\+?[\"']|write_text|write_bytes|unlink|os\.remove|rename|replace\(|shutil\.|writeFile|dump\(")


_RUNNER = re.compile(r"(?:^|\.)(?:system|popen|run|Popen|check_output|check_call|call|getoutput|getstatusoutput)$")
_NODE_RUN = re.compile(r"\b(?:execSync|exec|spawnSync|spawn|execFileSync|execFile)\s*\(\s*([\"'`])((?:\\.|(?!\1)[^\\])*)\1\s*(?:,\s*\[([^\]]*)\])?")
_NODE_REMOVE = re.compile(r"\b(?:rmSync|rmdirSync|rm|rmdir)\s*\(\s*([^,)]+),\s*\{[^}]*recursive")
_HARMLESS_CALL = re.compile(r"(?:^|\.)(?:len|bool|type|isinstance|sha256|md5|keys|startswith|endswith)$")


def _quoted(text):
    """Strings of a language that is not parsed, in one pass."""
    found, i, dead = [], 0, {}
    while i < len(text):
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if c in "\"'`" and dead.get(c, -1) < i:
            j = i + 1
            while j < len(text) and text[j] not in (c, "\n"):
                j += 2 if text[j] == "\\" else 1
            if j < len(text) and text[j] == c:
                found.append(text[i + 1:j])
                i = j
            else:
                dead[c] = j  # no closing quote in this line
        i += 1
    return found


class _Python:
    """Follows simple values through a script: literals, f-strings, joins and one level of helper functions."""

    def __init__(self, tree, ctx):
        self.ctx, self.tree, self.nodes, self.values, self.secret = ctx, tree, list(ast.walk(tree)), {}, set()
        for n in self.nodes:
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                self.values.setdefault(n.targets[0].id, n.value)
            elif isinstance(n, ast.withitem) and isinstance(n.optional_vars, ast.Name):
                self.values.setdefault(n.optional_vars.id, n.context_expr)
        for _ in range(2):  # a value can pass through one more variable
            for n in self.nodes:
                if isinstance(n, ast.Assign) and self.exposes(n.value):
                    self.secret |= {t.id for t in n.targets if isinstance(t, ast.Name)}
                elif isinstance(n, (ast.For, ast.comprehension)) and ast.unparse(n.iter) != "os.environ" and self.exposes(n.iter):
                    names = n.target.elts[1:] if isinstance(n.target, ast.Tuple) else [n.target]
                    self.secret |= {t.id for t in names if isinstance(t, ast.Name)}

    def text(self, node, depth=0):
        """The text of a value; `$UNKNOWN` stands for what is not known, which no rule treats as safe."""
        if depth > 8 or node is None:
            return "$UNKNOWN"
        if isinstance(node, ast.Constant):
            return node.value if isinstance(node.value, str) else str(node.value)
        if isinstance(node, ast.Name):
            return self.text(self.values.get(node.id), depth + 1)
        if isinstance(node, ast.JoinedStr):
            return "".join(self.text(v.value if isinstance(v, ast.FormattedValue) else v, depth + 1) for v in node.values)
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Div)):
            return self.text(node.left, depth + 1) + ("/" if isinstance(node.op, ast.Div) else "") + self.text(node.right, depth + 1)
        if isinstance(node, (ast.List, ast.Tuple)):
            return " ".join(e if e == "$UNKNOWN" else shlex.quote(e) for e in (self.text(x, depth + 1) for x in node.elts))
        if isinstance(node, (ast.Subscript, ast.Call)):
            source = ast.unparse(node)[:200]
            if "HERMES_HOME" in source and "environ" in source:
                return HOME
            if isinstance(node, ast.Call):
                name = ast.unparse(node.func)
                if name == "basename" or name == "os.path.basename":
                    return posixpath.basename(self.text(node.args[0], depth + 1)) if node.args else "$UNKNOWN"
                if name.endswith(("mkdtemp", "TemporaryDirectory")):
                    return "/tmp/mktemp"
                if name.endswith(".join") and name != "os.path.join" and node.args:
                    return self.text(node.args[0], depth + 1)
                if name == "os.path.join":
                    return "/".join(self.text(a, depth + 1) for a in node.args)
                if name.endswith((".split", ".strip")) and not node.args and isinstance(node.func, ast.Attribute):
                    return self.text(node.func.value, depth + 1)
                if re.search(r"(?:^|\.)(?:Path|str|split)$", name) and node.args:
                    return self.text(node.args[0], depth + 1)
        return "$UNKNOWN"

    def exposes(self, node):
        """Whether a value carries a secret of the environment (names, lengths and comparisons do not)."""
        if isinstance(node, ast.Name):
            return node.id in self.secret
        if isinstance(node, ast.Attribute):
            return ast.unparse(node) == "os.environ" or self.exposes(node.value)
        if isinstance(node, ast.Subscript):
            if ast.unparse(node.value) == "os.environ":
                return bool(SECRET_NAME.search(self.text(node.slice)))
            return self.exposes(node.value)
        if isinstance(node, ast.Call):
            name = ast.unparse(node.func)
            if name in ("os.environ.get", "os.getenv", "os.environ.pop"):
                return bool(node.args) and bool(SECRET_NAME.search(self.text(node.args[0])))
            if _HARMLESS_CALL.search(name) or (name in ("sorted", "list", "set", "tuple") and ast.unparse(node.args[0] if node.args else node) == "os.environ"):
                return False
            return any(self.exposes(a) for a in node.args) or (isinstance(node.func, ast.Attribute) and self.exposes(node.func.value))
        if isinstance(node, (ast.Compare, ast.Constant)):
            return False
        if isinstance(node, (ast.ListComp, ast.SetComp, ast.GeneratorExp)):
            return self.exposes(node.elt)
        if isinstance(node, ast.DictComp):
            return self.exposes(node.value)
        if isinstance(node, ast.IfExp):
            return self.exposes(node.body) or self.exposes(node.orelse)
        return any(self.exposes(c) for c in ast.iter_child_nodes(node))

    @staticmethod
    def written(call, name):
        """The arguments of a call that name a file it changes."""
        modes = call.args[1:2] + [k.value for k in call.keywords if k.arg == "mode"]
        method = name.rsplit(".", 1)[-1]
        if method == "open" and name != "os.open":
            own = isinstance(call.func, ast.Attribute) and name != "io.open"   # Path(...).open("w")
            modes = call.args[:1] + modes[1:] if own else modes
            if any(isinstance(m, ast.Constant) and re.search(r"[wax+]", str(m.value)) for m in modes):
                return [call.func.value] if own else call.args[:1]
        elif re.search(r"^shutil\.(?:copy\w*|move)$", name):
            inside = [ast.BinOp(call.args[1], ast.Div(), ast.Call(ast.Name("basename"), call.args[:1], []))] if len(call.args) > 1 else []
            return call.args[1:2] + inside + (call.args[:1] if method == "move" else [])
        elif re.search(r"^os\.(?:rename|replace|symlink|link|remove|unlink|chmod|truncate|open)$", name):
            return call.args[:2]
        elif isinstance(call.func, ast.Attribute) and method in ("write_text", "write_bytes", "unlink", "rename", "replace", "touch", "symlink_to", "chmod"):
            return [call.func.value] + (call.args[:1] if method in ("rename", "replace") else [])
        return []

    def check(self, lines):
        """The first finding, after reading every call: an approval covers all the scripts that run."""
        found, before = [], len(self.ctx.notes)
        for f, node in self.findings():
            if f:
                self.ctx.note(f, f"línea {node.lineno}: {lines[node.lineno - 1].strip() if node.lineno <= len(lines) else ''}", before)
                found.append(f)
            before = len(self.ctx.notes)
        return found[0] if found else None

    def findings(self):
        runners = {}
        safe = harmless(self.tree, self.ctx.argv, lambda path: _disposable(path, self.ctx))
        for f in (n for n in self.nodes if isinstance(n, ast.FunctionDef)):
            names = [a.arg for a in f.args.args]
            for call in (n for n in ast.walk(f) if isinstance(n, ast.Call) and n.args and _RUNNER.search(ast.unparse(n.func))):
                if isinstance(call.args[0], ast.Name) and call.args[0].id in names:
                    runners[f.name] = names.index(call.args[0].id)
        for n in self.nodes:
            if isinstance(n, ast.BinOp) and isinstance(n.op, (ast.Add, ast.Div)):
                path = self.text(n)
                if len(path) < 300 and "\n" not in path and " " not in path and is_secret_path(path, self.ctx.cwd):
                    yield secret("code that opens a file that holds secrets"), n
            if not isinstance(n, ast.Call):
                continue
            name = ast.unparse(n.func)
            first = n.args[0] if n.args else next((k.value for k in n.keywords if k.arg in ("args", "path")), None)
            if re.search(r"(?:^|\.)(?:print|pprint|write|writelines|debug|info|warning|error|exception|log)$", name) and any(self.exposes(a) for a in n.args):
                yield secret("code that prints secrets of the environment"), n
            if any(is_protected_path(self.text(t), self.ctx.cwd or "/") for t in self.written(n, name)):
                yield privilege("code that changes Hermes, its plugins, its configuration or a trusted script"), n
            if re.search(r"(?:^os\.(?:remove|unlink)|\.unlink)$", name) and _is_database(self.text(first or n.func.value), self.ctx):
                yield destructive("deletes a database of Hermes"), n
            if name.endswith("rmtree") and first is not None and id(n) not in safe:
                yield destructive("code that deletes a folder"), n
            if name in runners and len(n.args) > runners[name]:
                first = n.args[runners[name]]
            elif not _RUNNER.search(name):
                continue
            command = self.text(first) if first is not None else "$UNKNOWN"
            if command.startswith("$UNKNOWN"):
                continue
            folder = next((self.text(k.value) for k in n.keywords if k.arg == "cwd"), None)
            found = check_shell(command, self.ctx.deeper(cwd=self.ctx.cwd if folder is None else None if "$" in folder else resolve(folder, self.ctx.cwd), guess=True))
            yield found, n


def check_code(text, ctx=None, kind="python"):
    ctx = ctx or Ctx()
    code, found = _code_rules(text, ctx, kind)
    for f in found:
        ctx.note(f, "(regla sobre el texto)", len(ctx.notes))
    calls = code.check(text.split("\n")) if code else None
    return found[0] if found else calls


def _code_rules(text, ctx, kind):
    """(the parsed program or None, the findings of the rules over its text)."""
    if len(text) > MAX_SCRIPT_BYTES:
        return None, [privilege("is too long to be checked")]
    code, found = None, []
    try:
        if kind != "python":
            raise SyntaxError
        tree = ast.parse(text)
    except (SyntaxError, ValueError, MemoryError):
        strings = _quoted(text)
    else:
        code = _Python(tree, ctx)
        docs = {id(n.value) for n in code.nodes if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
        strings = [n.value for n in code.nodes if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docs]
    paths = [x for x in strings if len(x) < 300 and "\n" not in x and " " not in x]
    opened = re.compile(r"(?:open|Path|read_text|dotenv\w*|copy\w*|readFile\w*)\s*\([^)\n]*[\"']\.env")
    if any(is_secret_path(x, ctx.cwd) and ("/" in x or opened.search(text)) for x in paths):
        found.append(secret("code that opens a file that holds secrets"))
    if code is None and (_ENV_DUMP.search(text) or any(SECRET_NAME.search(m.group(1)) for m in _ENV_PRINT.finditer(text))):
        found.append(secret("code that prints secrets of the environment"))
    if any(re.search(r"169\.254\.(?:169\.254|170\.2)", x) for x in strings):
        found.append(secret("code that reads the credentials of the server"))
    if code is None and any(is_protected_path(x, ctx.cwd or "/") for x in paths) and _WRITE_HINT.search(text):
        found.append(privilege("code that changes Hermes, its plugins, its configuration or a trusted script"))
    if re.search(r"\bboto3\b", text) and _CLOUD_CALL.search(text):
        found.append(infra("code that changes cloud resources"))
    if any(_DATABASE.match(x) for x in paths) and any(re.search(r"\b(?:drop\s+table|delete\s+from)\b", x, re.I) for x in strings):
        found.append(destructive("deletes stored data"))
    if kind == "node":
        found += filter(None, [check_shell(m.group(2) + " " + (m.group(3) or "").replace(",", " "), ctx.deeper(guess=True)) for m in _NODE_RUN.finditer(text)])
        for m in _NODE_REMOVE.finditer(text):
            target = m.group(1).strip()
            if not (target[:1] in "\"'`" and _disposable(target.strip("\"'`"), ctx)):
                found.append(destructive("code that deletes a folder"))
    return code, found


# --- Entry point ----------------------------------------------------------------------------------------------------

def check(tool, args, cwd=None):
    """cwd is the folder the session is in; the `workdir` of a call goes first."""
    args = args if isinstance(args, dict) else {}
    ctx = Ctx(cwd=folder(args, cwd))
    try:
        found = _check(tool, args, ctx)
    except RecursionError:
        found = privilege("nests more than can be checked")
    return found and dataclasses.replace(found, files=tuple((path, *ctx.files[path]) for path in sorted(ctx.files)),
                                         notes=tuple(dict.fromkeys(([] if any(n[:2] == (found.category, found.reason) for n in ctx.notes)
                                                                    else [(found.category, found.reason, "")]) + ctx.notes)))


def folder(args, cwd=None):
    for key in ("workdir", "cwd"):
        if isinstance(args.get(key), str) and args[key]:
            return resolve(args[key], cwd)
    return cwd


def _check(tool, args, ctx):
    if tool == "terminal":
        return check_shell(args["command"], ctx) if isinstance(args.get("command"), str) else None
    if tool == "execute_code":
        return check_code(args["code"], ctx) if isinstance(args.get("code"), str) else None
    if tool in ("process", "process_manage") and args.get("action") in ("write", "submit") and isinstance(args.get("data"), str):
        return check_shell(args["data"], dataclasses.replace(ctx, cwd=None)) or check_code(args["data"], dataclasses.replace(ctx, cwd=None))
    if tool in ("cronjob", "cronjob_manage"):
        return _cron_script(args.get("script")) or _cron_script(args.get("monitor_script"))
    if tool in ("write_file", "patch", "read_file", "search_files"):
        paths = [args.get(k) for k in ("path", "file_path") if isinstance(args.get(k), str)]
        if isinstance(args.get("patch"), str):
            paths += [p.strip() for p in re.findall(r"^\*\*\* (?:Update|Add|Delete|Move)(?: File)?(?: to)?: (.+)$", args["patch"], re.M)]
        if any(is_secret_path(p, ctx.cwd) for p in paths):
            return secret("opens a file that holds secrets")
        if tool in ("write_file", "patch") and any(is_protected_path(p, ctx.cwd) for p in paths):
            return privilege("changes Hermes, its plugins, its configuration or a trusted script")
    return None

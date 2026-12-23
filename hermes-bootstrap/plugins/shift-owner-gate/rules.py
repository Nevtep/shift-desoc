"""Fixed rules: which tool calls need the owner. Standard library only, no model, no network.

`check(tool, args)` returns a Finding or None. The shell reader understands quotes, pipes, redirections, here-documents,
substitutions and wrappers (`bash -c`, `timeout`, `env`, `xargs`), and reads a script file when a command runs it.

This is a control against mistakes and injected instructions, not a sandbox: a program that hides what it does (a variable that
builds a command, a compiled binary) is not understood here. docs/hermes-owner-gate.md states the limits.
"""
from __future__ import annotations

import ast
import os
import posixpath
import re
import shlex
from dataclasses import dataclass, field

HOME = "/opt/data"
WORKTREES = "/workspace/shift/.worktrees/"
MAX_SCRIPT_BYTES = 512 * 1024
MAX_DEPTH = 6


@dataclass(frozen=True)
class Finding:
    category: str  # destructive | secrets | infrastructure | privileges
    reason: str


def destructive(why): return Finding("destructive", why)
def secret(why): return Finding("secrets", why)
def infra(why): return Finding("infrastructure", why)
def privilege(why): return Finding("privileges", why)


# --- Paths ----------------------------------------------------------------------------------------------------------

_SECRET_PATH = re.compile(
    r"(?:^|/)\.env(?:[.*?\[][^/]*)?$|(?:^|/)\.meta-app\.env|/\.aws/(?:credentials|login|sso)|(?:^|/)gh/hosts\.yml$|/proc/[^/]+/environ$"
    r"|(?:^|/)(?:\.netrc|\.git-credentials|\.pgpass|\.credentials\.json|auth\.json)$|(?:^|/)id_(?:rsa|dsa|ecdsa|ed25519)$"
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
    r"|^/workspace/shift/(?:hermes-bootstrap/(?:reels/)?)?scripts/[^/]+$")
_DISPOSABLE = {"__pycache__", "node_modules", ".next", ".turbo", ".pytest_cache", ".ruff_cache", ".mypy_cache", "coverage", "dist", "playwright-report", "test-results"}
SECRET_NAME = re.compile(r"(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)", re.I)


def resolve(path, cwd=None):
    """Absolute form when it can be known; `..` is folded so it cannot hide a protected path."""
    path = re.sub(r"\$\{?HERMES_HOME\}?|^~(?=/|$)|\$\{?HOME\}?", HOME, path)
    if not path.startswith(("/", "$", "`")) and cwd:
        path = posixpath.join(cwd, path)
    folded = posixpath.normpath(path) if path else path
    return re.sub(r"^//", "/", folded)


def is_secret_path(path, cwd=None):
    path = resolve(path.lstrip("@"), cwd)
    return bool(_SECRET_PATH.search(path)) and not _EXAMPLE.search(path) and not _SCRATCH.match(path)


def is_protected_path(path, cwd=None):
    return bool(_PROTECTED.search(resolve(path, cwd)))


# --- Shell reader ---------------------------------------------------------------------------------------------------

@dataclass
class Cmd:
    argv: list = field(default_factory=list)
    reads: list = field(default_factory=list)
    writes: list = field(default_factory=list)
    stdin: str | None = None      # body of a here-document or here-string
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
                cur.stdin = value
            else:
                (cur.reads if redirect == "<" else cur.writes).append(value)
            redirect = None
        word, has_word = [], False

    def end_cmd(pipe=False):
        nonlocal cur, redirect
        end_word()
        redirect = None
        if cur.argv or cur.reads or cur.writes:
            cur.piped_out = pipe
            cmds.append(cur)
        cur = Cmd(piped_in=pipe)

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
        elif c == "|":
            end_cmd(pipe=not text.startswith("||", i)); i += 2 if text[i + 1:i + 2] in ("|", "&") else 1
        elif c == "&" and text[i + 1:i + 2] != ">":
            if redirect and not has_word:      # 2>&1
                redirect = None
                i += 1
                while i < n and (text[i].isdigit() or text[i] == "-"):
                    i += 1
                continue
            end_cmd(); i += 2 if text.startswith("&&", i) else 1
        elif c in "<>" or c == "&":
            if has_word and "".join(word).isdigit():
                word, has_word = [], False
            end_word()
            marker = re.match(r"<<(\d+) ", text[i:])
            if text.startswith("<<<", i):
                redirect, i = "<<<", i + 3
            elif marker:
                cur.stdin = bodies[int(marker.group(1))][0] if int(marker.group(1)) < len(bodies) else ""
                i += marker.end()
            else:
                m = re.match(r"&>>?|<>|<|>>|>\||>", text[i:])
                redirect = "<" if m.group(0) == "<" else ">"
                i += m.end()
        else:
            word.append(c); has_word = True
            i += 1
    end_cmd()
    return cmds, nested


_ASSIGN = re.compile(r"^([A-Za-z_]\w*)\+?=(.*)$", re.S)
_KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done", "time", "command", "exec", "builtin", "nohup", "setsid", "coproc"}
# Wrappers and the options of each that take a value.
_WRAPPERS = {"timeout": {"-s", "-k", "--signal", "--kill-after"}, "nice": {"-n"}, "ionice": {"-c", "-n", "-p"}, "stdbuf": {"-i", "-o", "-e"},
             "xargs": {"-I", "-n", "-P", "-L", "-d", "-a", "-s", "-E"}, "env": {"-u", "--unset", "-C", "--chdir", "-S"}, "runuser": {"-u", "-g"}, "flock": {"-w", "-E"}}


def unwrap(argv):
    """Strip assignments, keywords and wrappers; return (argv, assignments, bare_env)."""
    argv, assigned = list(argv), {}
    while argv:
        m = _ASSIGN.match(argv[0])
        name = posixpath.basename(argv[0])
        if m:
            assigned[m.group(1)] = m.group(2)
            argv.pop(0)
        elif argv[0] in _KEYWORDS:
            argv.pop(0)
        elif name in _WRAPPERS:
            values, rest = _WRAPPERS[name], argv[1:]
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
    if _SCRATCH.match(full):
        return True
    return full.startswith(WORKTREES) and full[len(WORKTREES):].count("/") >= 1


def _rm(args, ctx):
    if not (_short(args, "[rR]") or "--recursive" in args):
        return None
    targets = [a for a in args if not a.startswith("-")]
    if targets and all(_disposable(t, ctx) for t in targets):
        return None
    return destructive("recursive delete outside temporary or build folders")


_DEPLOY_BRANCH = re.compile(r"^(?:refs/heads/)?(?:main|master|testnet|staging|production|release)$")


def _git(args, ctx):
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in ("-C", "-c", "--git-dir", "--work-tree") else args[1:]
    if not args:
        return None
    sub, rest = args[0], args[1:]
    if sub == "push":
        words = _words(rest, ("-o", "--push-option", "--repo"))
        refs = words[1:]
        if _short(rest, "f") or any(a.startswith("--force") for a in rest) or "--mirror" in rest or any(r.startswith("+") for r in refs):
            return destructive("force push rewrites the remote history")
        if _short(rest, "d") or "--delete" in rest or "--prune" in rest or any(r.startswith(":") for r in refs):
            return destructive("deletes a remote branch or tag")
        if any(_DEPLOY_BRANCH.match(r.split(":")[-1]) for r in refs):
            return infra("pushes straight to a branch that deploys or releases")
    if sub == "reset" and "--hard" in rest:
        return destructive("git reset --hard loses uncommitted work; `git merge --ff-only` updates a clean checkout without asking")
    if sub == "clean" and (_short(rest, "f") or "--force" in rest):
        return destructive("git clean deletes untracked files")
    if sub == "branch" and (_short(rest, "D") or (("--delete" in rest or _short(rest, "d")) and ("--force" in rest or _short(rest, "f")))):
        return destructive("deletes a local branch even if it is not merged; `git branch -d` deletes a merged one without asking")
    if sub == "worktree" and rest[:1] == ["remove"] and (_short(rest, "f") or "--force" in rest):
        targets = [resolve(ctx.expand(a), ctx.cwd or "/workspace/shift") for a in _words(rest[1:])]
        if not all(re.match(r"^/workspace/shift/\.worktrees/[^/]|^\.worktrees/[^/]", t) or _SCRATCH.match(t) for t in targets):
            return destructive("removes a worktree with its uncommitted work")
    return None


def _gh(args, ctx):
    words = _words(args, ("-R", "--repo", "-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "-q", "--jq", "-t", "--template", "--input", "--hostname"))
    head = words[:2]
    if head[:1] == ["api"]:
        method = "GET"
        for i, a in enumerate(args):
            if a in ("-X", "--method") and i + 1 < len(args):
                method = args[i + 1].upper()
            elif a.startswith("--method="):
                method = a.split("=", 1)[1].upper()
            elif re.match(r"^-X\w", a):
                method = a[2:].upper()
        path = words[1] if len(words) > 1 else ""
        if method == "DELETE" and not re.search(r"/(?:requested_reviewers|labels|assignees|reactions)(?:/|$)", path):
            return destructive("deletes something through the GitHub API")
        if method != "GET" and re.search(r"/(?:merge|merges|dispatches|secrets|variables|protection|collaborators|keys|hooks|environments|rulesets)(?:/|$|\?)|^/?repos/[^/]+/[^/]+/?$", path):
            return infra("changes repository, access or delivery settings through the GitHub API")
        return None
    if head == ["auth", "token"] or (head == ["auth", "status"] and ("--show-token" in args or _short(args, "t"))):
        return secret("prints the GitHub token")
    if head[1:] == ["delete"] and head[0] in ("repo", "release", "secret", "variable", "issue", "run", "cache", "ssh-key", "gpg-key"):
        return destructive(f"deletes a GitHub {head[0]}")
    if head in (["pr", "merge"], ["workflow", "run"], ["workflow", "enable"], ["workflow", "disable"], ["repo", "edit"], ["repo", "archive"], ["repo", "rename"],
                ["secret", "set"], ["variable", "set"], ["release", "create"], ["ssh-key", "add"], ["deploy-key", "add"]):
        return infra(f"gh {' '.join(head)} changes delivery, access or repository settings")
    return None


def _aws(args, ctx):
    words = _words(args, ("--region", "--profile", "--output", "--query", "--endpoint-url", "--cli-read-timeout", "--color"))
    service, op = (words + ["", ""])[:2]
    if "--with-decryption" in args or op in ("get-secret-value", "batch-get-secret-value", "get-session-token", "export-credentials", "get-login-password"):
        return secret("reads a stored secret or credential")
    if service == "s3" and op == "cp" and len(words) >= 4 and not words[3].startswith("s3://"):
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


def _cloud(name, args, ctx):
    words = _words(args)
    first = words[0] if words else next((a for a in args if a in _READ_ONLY[name]), "")
    if first in _READ_ONLY[name] or (args and args[-1] in ("--help", "--version")):
        return None
    return infra(f"{name} {first}".strip() + " changes deployed infrastructure")


def _packages(name, args, ctx):
    words = _words(args, ("--filter", "-F", "--dir", "-C", "--prefix", "--workspace", "-w"))
    if words[:1] in (["run"], ["run-script"]):
        words = words[1:]
    script = words[0] if words else ""
    if script in ("publish", "unpublish"):
        return infra("publishes a package")
    if re.match(r"^deploy(?::|$|-)", script) and not re.search(r"(?:hardhat|local|dry-run)", script):
        return infra(f"runs the deploy script {script}")
    if script in ("exec", "dlx", "x") and len(words) > 1:
        return check_argv(args[args.index(words[1]):], ctx)
    return None


def _chain(name, args, ctx):
    text = " ".join(args)
    local = re.search(r"--(?:rpc-url|fork-url)[= ]https?://(?:127\.0\.0\.1|localhost)", text)
    if name == "forge" and "--broadcast" in args and not local:
        return infra("broadcasts contract transactions")
    if name == "cast" and args[:1] in (["send"], ["publish"]) and not local:
        return infra("sends a contract transaction")
    m = re.search(r"--network[= ](\S+)", text)
    if name == "hardhat" and "run" in args and m and m.group(1) not in ("hardhat", "localhost"):
        return infra("runs a script against a live network")
    return None


def _hermes(args, ctx):
    words = _words(args, ("-p", "--profile"))
    if "--yolo" in args:
        return privilege("starts Hermes without approvals")
    pair = tuple(words[:2])
    if pair in {("config", "set"), ("config", "edit"), ("config", "unset")} or (pair[:1] == ("plugins",) and pair[1:] and pair[1] not in ("list", "show", "search", "info", "validate")):
        return privilege("changes the configuration or plugins of Hermes")
    if pair[:1] == ("update",) or (pair[:1] == ("gateway",) and pair[1:] and pair[1] in ("restart", "stop", "start", "install", "uninstall")):
        return infra("restarts, stops or updates Hermes")
    return None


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


def _secrets(name, args, cmd, tail, ctx):
    paths = [a for a in args + cmd.reads if is_secret_path(ctx.expand(a.split("=", 1)[1] if re.match(r"^--?[\w-]+=", a) else a), ctx.cwd)]
    if paths and name not in _METADATA and not _shows_names_only(cmd) and not _selects_plain_names(cmd):
        safe_chmod = name == "chmod" and any(re.match(r"^0?[46]00$", a) for a in args)
        safe_git = name == "git" and args[:1] in (["check-ignore"], ["status"], ["ls-files"], ["log"])
        if not (safe_chmod or safe_git or (name == "find" and "-exec" not in args)) and not (name == "cat" and tail and _shows_names_only(tail[0])):
            return secret("reads, copies or changes a file that holds secrets")
    if any(is_secret_path(ctx.expand(w), ctx.cwd) for w in cmd.writes):
        return secret("overwrites a file that holds secrets")
    dumps = name == "printenv" and not _words(args) or name == "env" or (name in ("export", "declare") and args in ([], ["-p"], ["-x"], ["-px"]))
    if dumps and not any(_shows_names_only(t) for t in tail) and not (tail and _selects_plain_names(tail[0], tail[1] if len(tail) > 1 else None)):
        return secret("prints the environment, which holds secrets; `env | cut -d= -f1` lists the names and `env | grep SHIFT_` a harmless group")
    if name == "printenv" and any(SECRET_NAME.search(a) for a in args):
        return secret("prints a secret variable")
    if name in ("echo", "printf"):
        for m in re.finditer(r"\$(?:(\w+)|\{(\w+)(?:\}|:[-0-9]))", " ".join(args)):
            if SECRET_NAME.search(m.group(1) or m.group(2)):
                return secret("prints a secret variable")
    if any(re.search(r"169\.254\.(?:169\.254|170\.2)", a) for a in args):
        return secret("reads the credentials of the server")
    return None


_WRITERS = {"tee", "rm", "unlink", "mv", "cp", "install", "ln", "rsync", "touch", "mkdir", "chmod", "chown", "truncate", "dd", "rmdir", "patch"}


def _protected(name, args, cmd, ctx):
    targets = list(cmd.writes)
    words = [a[3:] if name == "dd" and a.startswith("of=") else a for a in args if not a.startswith("-")]
    if name in ("cp", "install", "rsync", "ln"):
        targets += words[-1:]
    elif name in _WRITERS or (name in ("sed", "perl") and any(re.match(r"^-[a-zA-Z]*i", a) or a.startswith("--in-place") for a in args)):
        targets += words
    if any(is_protected_path(ctx.expand(t), ctx.cwd) for t in targets):
        return privilege("changes Hermes, its plugins, its configuration or a trusted script")
    return None


@dataclass
class Ctx:
    cwd: str | None = None
    depth: int = 0
    vars: dict = field(default_factory=dict)  # variables assigned earlier in the same command
    seen: tuple = ()

    def deeper(self):
        return Ctx(self.cwd, self.depth + 1, dict(self.vars), self.seen)

    def assign(self, name, value):
        # What `mktemp` returns is not known, only that it is a new temporary path.
        self.vars[name] = "/tmp/mktemp" if re.match(r"^(?:\$\(|`)\s*mktemp\b[^;&|]*[)`]$", value) else self.expand(value)

    def expand(self, text):
        def value(m):
            name = m.group(1) or m.group(2)
            if name in self.vars and "$" not in self.vars[name] and "`" not in self.vars[name]:
                return self.vars[name]
            return "/opt/data/cache/scratch" if name == "TMPDIR" else m.group(0)
        return re.sub(r"\$(?:(\w+)|\{(\w+)\})", value, text)


_SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
_PYTHON = re.compile(r"^(?:python|pypy)[\d.]*$")


def _script(path, kind, ctx):
    """Check the file a command is about to run. Trusted scripts are versioned and their files are protected."""
    full = resolve(ctx.expand(path), ctx.cwd)
    if re.search(r"/(?:deploy|put-secrets)\.sh$", "/" + full):
        return infra("runs a deploy or secrets script")
    if _TRUSTED_SCRIPT.match(full) or _TEST_SCRIPT.match(full):
        return None
    if full in ctx.seen or not os.path.isabs(full):
        return None
    try:
        if not os.path.isfile(full) or os.path.getsize(full) > MAX_SCRIPT_BYTES:
            return None
        with open(full, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    if b"\0" in data[:1024]:
        return None
    text = data.decode("utf-8", "replace")
    first = text.split("\n", 1)[0]
    if kind is None:
        kind = "python" if re.search(r"^#!.*python", first) or full.endswith(".py") else "node" if re.search(r"^#!.*node", first) else "shell"
    ctx = Ctx(cwd=ctx.cwd, depth=ctx.depth + 1, seen=ctx.seen + (full,))
    return check_shell(text, ctx) if kind == "shell" else check_code(text, ctx, kind)


def _interpreter(name, args, cmd, ctx):
    kind = "shell" if name in _SHELLS else "python" if _PYTHON.match(name) else "node"
    takes = {"shell": ("-o", "-O", "--rcfile"), "python": ("-W", "-X"), "node": ("-r", "--require", "--import")}[kind]
    i = 0
    while i < len(args):
        a = args[i]
        code_flag = {"shell": r"^-[a-zA-Z]*c$", "python": r"^-[a-zA-Z]*c$", "node": r"^(?:-e|-p|-pe|--eval|--print)$"}[kind]
        if re.match(code_flag, a):
            code = args[i + 1] if i + 1 < len(args) else ""
            return check_shell(code, ctx.deeper()) if kind == "shell" else check_code(code, ctx, kind)
        if a == "-m" or (kind == "shell" and a == "-n"):
            return None
        if a in takes:
            i += 2
        elif a.startswith("-") and a != "-":
            i += 1
        else:
            break
    if i < len(args) and args[i] != "-":
        return _script(args[i], kind, ctx)
    if cmd.stdin is not None:
        return check_shell(cmd.stdin, ctx.deeper()) if kind == "shell" else check_code(cmd.stdin, ctx, kind)
    return _script(cmd.reads[0], kind, ctx) if cmd.reads else None


def check_argv(argv, ctx, cmd=None, tail=()):
    cmd = cmd or Cmd(argv=list(argv))
    argv, assigned = unwrap(argv)
    if "HERMES_YOLO_MODE" in assigned:
        return privilege("starts Hermes without approvals")
    for var, value in assigned.items():
        ctx.assign(var, value)
    if not argv:
        return _protected("", [], cmd, ctx) or _secrets("", [], cmd, tail, ctx)
    program = ctx.expand(argv[0])
    name, args = posixpath.basename(program), argv[1:]
    if name in ("sudo", "su", "doas", "pkexec"):
        return privilege("runs as another user")
    if name in ("chown", "chgrp") and any(re.match(r"^(?:root|0)(?::|$)", a) for a in args):
        return privilege("changes the owner of a file to root")
    if name in ("setcap", "usermod", "useradd", "visudo", "passwd"):
        return privilege("changes users or capabilities")
    found = _protected(name, args, cmd, ctx)
    if found:
        return found
    if name == "cd":
        target = ctx.expand(next(iter(_words(args)), HOME))
        ctx.cwd = resolve(target, ctx.cwd) if not re.search(r"[$`]", resolve(target)) else None
        return None
    if name in ("export", "local", "declare", "readonly"):
        for m in filter(None, map(_ASSIGN.match, args)):
            if m.group(1) == "HERMES_YOLO_MODE":
                return privilege("starts Hermes without approvals")
            ctx.assign(m.group(1), m.group(2))
    found = None
    if name == "rm":
        found = _rm(args, ctx)
    elif name == "find":
        if "-delete" in args or any(a in ("-exec", "-execdir", "-ok") and posixpath.basename(args[i + 1]) in ("rm", "shred", "unlink") for i, a in enumerate(args[:-1])):
            roots = [a for a in args[:1] if not a.startswith("-")]
            if not roots or not all(re.match(r"^/(?:var/)?tmp(?:/|$)|^/opt/data/cache/scratch(?:/|$)", resolve(ctx.expand(r), ctx.cwd)) for r in roots):
                found = destructive("deletes every file it finds")
    elif name == "shred" or name.startswith("mkfs") or (name == "dd" and any(a.startswith("of=/dev/") and a != "of=/dev/null" for a in args)):
        found = destructive("erases data for good")
    elif name in ("sqlite3", "psql", "mysql"):
        sql = " ".join(args) + " " + (cmd.stdin or "")
        if re.search(r"\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b", sql, re.I) and not re.search(r"(?:^|\s)/tmp/", sql):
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
        found = _packages(name, args, ctx)
    elif name in ("npx", "bunx"):
        rest = args
        while rest and rest[0].startswith("-"):
            rest = rest[1:]
        found = check_argv(rest, ctx) if rest else None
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
        found = _script(program, None, ctx)
    return found or _secrets(name, args, cmd, tail, ctx)


def check_shell(text, ctx=None):
    ctx = ctx or Ctx()
    if ctx.depth > MAX_DEPTH:
        return privilege("nests more commands than can be checked")
    cmds, nested = parse(text)
    for i, cmd in enumerate(cmds):
        tail, j = [], i
        while cmds[j].piped_out and j + 1 < len(cmds):
            j += 1
            tail.append(cmds[j])
        found = check_argv(cmd.argv, ctx, cmd, tail)
        if found:
            return found
    for inner in nested:
        found = check_shell(inner, ctx.deeper())
        if found:
            return found
    return None


# --- Rules for inline code ------------------------------------------------------------------------------------------

_CLOUD_CALL = re.compile(r"\.(?:terminate|delete|stop|start|reboot|run|create|put|update|modify|attach|detach|send)_[a-z_]+\s*\(")
_ENV_DUMP = re.compile(r"(?:print|dumps?|write|log)\s*\(\s*(?:dict\s*\(|json\.dumps\s*\(|JSON\.stringify\s*\(|dict\s*\()*\s*(?:os\.environ|process\.env)\s*[,)]")
_ENV_PRINT = re.compile(r"(?:print|console\.log)\s*\(\s*(?:os\.environ(?:\.get\(|\[)|os\.getenv\(|process\.env\.)[\"']?(\w+)")
_WRITE_HINT = re.compile(r"[\"'][wax]b?\+?[\"']|write_text|write_bytes|unlink|os\.remove|rename|replace\(|shutil\.|writeFile|dump\(")


def check_code(text, ctx=None, kind="python"):
    ctx = ctx or Ctx()
    strings, calls = [], []
    try:
        if kind != "python":
            raise SyntaxError
        tree = ast.parse(text)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        strings = [m.group(2) for m in re.finditer(r"([\"'`])((?:\\.|(?!\1)[^\\\n])*)\1", text)]
    else:
        docs = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
        strings = [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in docs]
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)]
    paths = [s for s in strings if len(s) < 300 and "\n" not in s and " " not in s]
    if any(is_secret_path(s, ctx.cwd) for s in paths):
        return secret("code that opens a file that holds secrets")
    if _ENV_DUMP.search(text) or any(SECRET_NAME.search(m.group(1)) for m in _ENV_PRINT.finditer(text)):
        return secret("code that prints secrets of the environment")
    if any(re.search(r"169\.254\.(?:169\.254|170\.2)", s) for s in strings):
        return secret("code that reads the credentials of the server")
    if any(is_protected_path(s, ctx.cwd) for s in paths) and _WRITE_HINT.search(text):
        return privilege("code that changes Hermes, its plugins, its configuration or a trusted script")
    if re.search(r"\bboto3\b", text) and _CLOUD_CALL.search(text):
        return infra("code that changes cloud resources")
    temporary = re.search(r"mkdtemp|TemporaryDirectory", text)
    for call in calls:
        name = ast.unparse(call.func)
        first = call.args[0] if call.args else None
        if name.endswith("rmtree"):
            literal = first.value if isinstance(first, ast.Constant) and isinstance(first.value, str) else None
            if not (_disposable(literal, ctx) if literal else temporary):
                return destructive("code that deletes a folder")
        if re.match(r"^(?:os\.(?:system|popen)|(?:subprocess|sp)\.\w+|run|Popen|check_output|check_call|call)$", name) and first is not None:
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                found = check_shell(first.value, ctx.deeper())
            elif isinstance(first, (ast.List, ast.Tuple)):
                argv = [e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else "$UNKNOWN" for e in first.elts]
                found = check_shell(shlex.join(argv), ctx.deeper()) if argv else None
            else:
                found = None
            if found:
                return found
    return None


# --- Entry point ----------------------------------------------------------------------------------------------------

def check(tool, args):
    args = args if isinstance(args, dict) else {}
    cwd = args.get("workdir") or args.get("cwd")
    cwd = resolve(cwd) if isinstance(cwd, str) and cwd else None
    if tool == "terminal":
        command = args.get("command")
        return check_shell(command, Ctx(cwd=cwd)) if isinstance(command, str) else None
    if tool == "execute_code":
        code = args.get("code")
        return check_code(code, Ctx(cwd=cwd)) if isinstance(code, str) else None
    if tool in ("write_file", "patch", "read_file", "search_files"):
        paths = [args.get(k) for k in ("path", "file_path") if isinstance(args.get(k), str)]
        if isinstance(args.get("patch"), str):
            paths += [p.strip() for p in re.findall(r"^\*\*\* (?:Update|Add|Delete|Move)(?: File)?(?: to)?: (.+)$", args["patch"], re.M)]
        if any(is_secret_path(p, cwd) for p in paths):
            return secret("opens a file that holds secrets")
        if tool in ("write_file", "patch") and any(is_protected_path(p, cwd) for p in paths):
            return privilege("changes Hermes, its plugins, its configuration or a trusted script")
    return None

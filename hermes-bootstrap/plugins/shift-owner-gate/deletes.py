"""Which `rmtree` calls of a Python program are harmless when it runs with these exact arguments (SHI-403).

`harmless(tree, argv, disposable)` follows the program from its first line. A call is harmless when it cannot be reached, or when
every path it can receive is a new temporary folder or a disposable one. Whatever is not understood is UNKNOWN: both branches of an
unknown condition are followed, and an unknown path is never harmless. No name, folder or repository is trusted here.

Values: str, int, float, bool, None, PurePosixPath and tuple stand for themselves; the classes below for the rest.
"""
from __future__ import annotations

import argparse
import ast
import os
import posixpath
from collections import Counter
from pathlib import PurePosixPath

UNKNOWN = type("Unknown", (), {"__repr__": lambda self: "UNKNOWN"})()
FRESH = "/\0fresh"  # a folder that `tempfile` has just created; the NUL keeps it apart from every real path
MAX_STEPS = 150_000
MAX_DEPTH = 12
_SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)
_FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
_COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
# A program that can change its own names behind the reader is not followed.
_REFLECTION = {"globals", "locals", "eval", "exec", "setattr", "delattr", "__dict__", "__setattr__", "__builtins__", "builtins", "modules", "_getframe",
               "__code__", "__globals__", "__defaults__", "__kwdefaults__"}
_PATHS = {"pathlib.Path", "pathlib.PosixPath", "pathlib.PurePath", "pathlib.PurePosixPath"}
_MOVES = {"shutil.move", "os.rename", "os.renames", "os.replace"}


class Stop(Exception):
    """The program cannot be followed: nothing is harmless."""


class Module(str):
    """The dotted name of something imported or built in."""


class Function:
    def __init__(self, node): self.node = node


class Mutable:
    known = True
    common = False  # a global name holds it, so any function can read it


class Items(Mutable):
    def __init__(self, values): self.values = list(values)


class Fields(Mutable):
    def __init__(self, values): self.values = values


class Parser(Mutable):
    def __init__(self, real, exits): self.real, self.exits = real, exits


class _Exits(Exception):
    pass


class _RealParser(argparse.ArgumentParser):
    """The parser of the standard library, so options mean what they mean to the program; it never prints or exits."""

    def exit(self, status=0, message=None): raise _Exits
    def error(self, message): raise _Exits
    def print_help(self, file=None): raise _Exits
    def print_usage(self, file=None): raise _Exits


class Frame:
    """One scope. `shared` holds the names that code of an inner scope can reach later; None means all of them."""

    def __init__(self, env, names, outer=frozenset(), shared=frozenset()):
        self.env, self.names, self.outer, self.shared, self.returns = env, names, outer, shared, []


def _bound(nodes):
    """How many times each name is bound in this scope; twice when it happens inside a loop."""
    count, todo = Counter(), [(n, 1) for n in nodes]
    while todo:
        n, times = todo.pop()
        if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load):
            count[n.id] += times
        elif isinstance(n, (*_FUNCTIONS, ast.ClassDef)):
            count[n.name] += times
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            for a in n.names:
                count[a.asname or a.name.split(".")[0]] += times
        elif isinstance(n, ast.ExceptHandler) and n.name:
            count[n.name] += times
        elif isinstance(n, (ast.MatchAs, ast.MatchStar)) and n.name:
            count[n.name] += times
        elif isinstance(n, ast.MatchMapping) and n.rest:
            count[n.rest] += times
        if not isinstance(n, _SCOPES):
            times = 2 if isinstance(n, (ast.For, ast.AsyncFor, ast.While)) else times
            todo += [(c, times) for c in ast.iter_child_nodes(n)]
    return count


def _shared(nodes):
    """Names used by the functions, classes and generators written inside this scope."""
    found, todo = set(), [(n, False) for n in nodes]
    while todo:
        n, inner = todo.pop()
        inner = inner or isinstance(n, (*_SCOPES, ast.GeneratorExp))
        if inner and isinstance(n, ast.Name):
            found.add(n.id)
        todo += [(c, inner) for c in ast.iter_child_nodes(n)]
    return found


def _yields(node):
    todo = list(node.body)
    while todo:
        n = todo.pop()
        if isinstance(n, (ast.Yield, ast.YieldFrom)):
            return True
        if not isinstance(n, _SCOPES):
            todo += ast.iter_child_nodes(n)
    return False


def _plain(v):
    """A value that is known whole. A temporary name, or text the shell may have replaced, is not."""
    if isinstance(v, tuple):
        return all(_plain(x) for x in v)
    if isinstance(v, Module):
        return False
    if isinstance(v, (str, PurePosixPath)):
        return not any(c in str(v) for c in "\0$`")
    return v is None or isinstance(v, (int, float))


def _text(v):
    return isinstance(v, (str, PurePosixPath)) and not isinstance(v, Module)


def _truth(v):
    """True, False, or None when it is not known."""
    if isinstance(v, Items):
        return bool(v.values) if v.known else None
    return bool(v) if _plain(v) or isinstance(v, tuple) or (_text(v) and str(v).startswith(FRESH)) else None


class Reader:
    def __init__(self, tree, argv, disposable):
        self.tree, self.disposable = tree, disposable
        self.argv = UNKNOWN if argv is None else Items([UNKNOWN, *argv])
        if argv is not None:
            self.argv.common = True
        self.steps = self.depth = 0
        self.epoch = 0     # grows when a value that functions share is lost: what they return can change
        self.lost = []
        self.loose = 0     # inside code that may stop halfway or not run
        self.exits = frozenset()  # points passed where this function may have ended already
        self.touched = set()      # global names that a function used before their value was known
        self.dropped = None       # the call whose result the program throws away
        self.visited, self.unsafe, self.cache = set(), set(), {}
        self.later = {}           # code that can also run after the line where it is written, and how to read it
        self.words, self.volatile, self.functions = set(), set(), {}
        for n in ast.walk(tree):
            if isinstance(n, ast.Name):
                self.words.add(n.id)
            elif isinstance(n, ast.Attribute):
                self.words.add(n.attr)
            elif isinstance(n, (ast.Import, ast.ImportFrom)):
                for a in n.names:
                    if a.name == "*":
                        raise Stop
                    self.words.update(a.name.split("."))
            elif isinstance(n, (ast.Global, ast.Nonlocal)):
                self.volatile.update(n.names)
            elif isinstance(n, ast.NamedExpr):
                self.volatile.add(n.target.id)
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "vars" and not n.args:
                raise Stop
        if self.words & _REFLECTION:
            raise Stop
        self.count = _bound(tree.body)
        self.top = Frame({}, set(self.count) | {"__name__"})
        self.count["__name__"] += 1
        self.top.env["__name__"] = "__main__" if self.count["__name__"] == 1 else UNKNOWN
        todo = list(tree.body)
        while todo:
            n = todo.pop()
            if isinstance(n, _FUNCTIONS):
                self.functions.setdefault(n.name, []).append(n)
                if self.fixed(n):
                    self.top.env[n.name] = Function(n)  # its name can only mean this one, also before the line is reached
            elif not isinstance(n, _SCOPES):
                todo += ast.iter_child_nodes(n)

    def run(self):
        self.block(self.tree.body, self.top)
        # What runs later (a thread, `atexit`, a method, a generator) finds the values as the rest of the program left them.
        done = set()
        while todo := self.later.keys() - done:
            for key in todo:
                epoch = self.epoch
                self.later[key]()
                if self.epoch != epoch:
                    raise Stop  # it changes something that the program was already read with
            done |= todo

    def defer(self, key, read):
        self.later[key] = read
        return read()

    def escape(self, node, outer=frozenset()):
        """Anything can call this function, now or later."""
        return self.defer((id(node), outer), lambda: self.enter(node, {}, outer))

    # --- names and values that are lost ---

    def fixed(self, node):
        return self.count[node.name] == 1 and node.name not in self.volatile and not node.decorator_list

    def lose(self, v):
        """The value goes where it is not followed: it can be changed, or called with anything."""
        if isinstance(v, Function):
            self.escape(v.node)
        elif isinstance(v, Mutable) and v.known:
            v.known = False
            self.lost.append(v)
            self.epoch += v.common
        return UNKNOWN

    def settle(self, step, *shown):
        """Repeat a step until it no longer changes a value that existed before it."""
        while True:
            mark, alive = len(self.lost), {id(v) for v in [self.argv, *self.top.env.values(), *shown] if isinstance(v, Mutable) and v.known}
            step()
            if not any(id(v) in alive for v in self.lost[mark:]):
                return

    def forget(self, names, frame):
        for name in names:
            self.lose(frame.env.get(name))
            frame.env[name] = UNKNOWN

    def join(self, a, b):
        if a is b or (type(a) is type(b) and not isinstance(a, (Mutable, Function)) and a == b):
            return a
        self.lose(a)
        return self.lose(b)

    def lookup(self, name, frame):
        if name in self.volatile:
            return UNKNOWN
        if name in frame.names:
            return frame.env.get(name, UNKNOWN)
        if name in frame.outer:
            return UNKNOWN
        if name in self.count:
            v = self.top.env.get(name, UNKNOWN)
            if v is UNKNOWN or self.count[name] > 1:
                self.touched.add(name)
                return self.lose(v)
            return v
        return Module("builtins." + name)

    # --- statements: True when the next one can run ---

    def tick(self):
        self.steps += 1
        if self.steps > MAX_STEPS:
            raise Stop

    def block(self, body, frame):
        return all(self.statement(s, frame) for s in body)

    def may_end(self):
        self.exits |= {object()}

    def loosely(self, body, frame):
        self.loose += 1
        try:
            return self.block(body, frame)
        finally:
            self.loose -= 1

    def branches(self, bodies, frame):
        """Follow each body from the same point and keep only what all of them agree on."""
        start, ends = frame.env, []
        for body in bodies:
            frame.env = dict(start)
            if self.loosely(body, frame):
                ends.append(frame.env)
        if len(ends) < len(bodies):
            self.may_end()
        frame.env = ends[0] if ends else start
        for other in ends[1:]:
            for name in {*frame.env, *other}:
                frame.env[name] = self.join(frame.env.get(name, UNKNOWN), other.get(name, UNKNOWN))
        return bool(ends)

    def statement(self, s, frame):
        self.tick()
        if isinstance(s, ast.Expr):
            self.dropped = s.value
            self.lose_result(s.value, frame)
        elif isinstance(s, ast.Assign):
            v = self.value(s.value, frame)
            for t in s.targets:
                self.assign(t, v, frame)
        elif isinstance(s, ast.AnnAssign):
            self.lose_result(s.annotation, frame)
            if s.value is not None:
                self.assign(s.target, self.value(s.value, frame), frame)
        elif isinstance(s, ast.AugAssign):
            if isinstance(s.target, ast.Name):
                self.lose(self.lookup(s.target.id, frame))
            self.lose_result(s.value, frame)
            self.assign(s.target, UNKNOWN, frame)
        elif isinstance(s, ast.Delete):
            for t in s.targets:
                self.assign(t, UNKNOWN, frame)
        elif isinstance(s, ast.Return):
            v = None if s.value is None else self.value(s.value, frame)
            frame.returns.append(self.lose(v) if isinstance(v, Function) else v)
            return False
        elif isinstance(s, ast.Raise):
            for x in (s.exc, s.cause):
                self.lose_result(x, frame)
            return False
        elif isinstance(s, ast.If):
            known = _truth(self.value(s.test, frame))
            return self.branches([s.body, s.orelse], frame) if known is None else self.block(s.body if known else s.orelse, frame)
        elif isinstance(s, (ast.For, ast.AsyncFor, ast.While)):
            self.loop(s, frame)
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            for item in s.items:
                v = self.value(item.context_expr, frame)
                call = item.context_expr
                fresh = isinstance(call, ast.Call) and self.name(call.func, frame) == "tempfile.TemporaryDirectory"
                self.lose(v)
                if item.optional_vars is not None:
                    self.assign(item.optional_vars, FRESH if fresh else UNKNOWN, frame)
            self.loosely(s.body, frame)  # it can hide an error and go on after the block
            self.forget(_bound(s.body), frame)
            self.may_end()
        elif isinstance(s, (ast.Try, getattr(ast, "TryStar", ast.Try))):
            self.loosely(s.body, frame)
            self.forget(_bound(s.body), frame)
            for part in [[h] for h in s.handlers] + [s.orelse]:
                for h in part:
                    if isinstance(h, ast.ExceptHandler):
                        self.lose_result(h.type, frame)
                        self.forget([h.name] if h.name else [], frame)
                self.loosely(part[0].body if part and isinstance(part[0], ast.ExceptHandler) else part, frame)
                self.forget(_bound(part), frame)
            self.loosely(s.finalbody, frame)
            self.forget(_bound(s.finalbody), frame)
            self.may_end()
        elif isinstance(s, ast.Match):
            self.lose_result(s.subject, frame)
            self.forget(_bound(s.cases), frame)
            for case in s.cases:
                self.lose_result(case.guard, frame)
            return self.branches([c.body for c in s.cases] + [[]], frame)
        elif isinstance(s, _FUNCTIONS):
            for x in ast.iter_child_nodes(s):
                if isinstance(x, (ast.arguments, ast.expr)):
                    self.children(x, frame) if isinstance(x, ast.arguments) else self.lose_result(x, frame)
            if frame is not self.top or not self.fixed(s):
                self.escape(s, self.around(frame))
                frame.env[s.name] = UNKNOWN
        elif isinstance(s, ast.ClassDef):
            for x in [*s.bases, *(k.value for k in s.keywords), *s.decorator_list]:
                self.lose_result(x, frame)
            self.block(s.body, Frame({}, set(_bound(s.body)), self.around(frame), shared=None))
            frame.env[s.name] = UNKNOWN
        elif isinstance(s, ast.Import):
            for a in s.names:
                self.assign_name(a.asname or a.name.split(".")[0], Module(a.name if a.asname else a.name.split(".")[0]), frame)
        elif isinstance(s, ast.ImportFrom):
            for a in s.names:
                self.assign_name(a.asname or a.name, self.imported(f"{'.' * s.level}{s.module or ''}.{a.name}"), frame)
        elif isinstance(s, ast.Assert):
            self.lose_result(s.test, frame)
            self.lose_result(s.msg, frame)
        elif isinstance(s, (ast.Break, ast.Continue)):
            return False
        elif not isinstance(s, (ast.Pass, ast.Global, ast.Nonlocal)):
            raise Stop
        return True

    def imported(self, name):
        return self.argv if name == "sys.argv" else Module(name)

    def around(self, frame):
        return frame.outer if frame is self.top else frame.outer | frame.names

    def loop(self, s, frame):
        values = [UNKNOWN]
        if not isinstance(s, ast.While):
            v = self.value(s.iter, frame)
            if isinstance(v, tuple) or (isinstance(v, Items) and v.known):
                values = list(v if isinstance(v, tuple) else v.values)
                values = values if len(values) <= 64 else [UNKNOWN]
            self.lose(v)
        names = _bound([s])
        self.forget(names, frame)
        self.may_end()

        def turn():
            for v in values:
                if isinstance(s, ast.While):
                    if _truth(self.value(s.test, frame)) is False:
                        break
                else:
                    self.assign(s.target, v, frame)
                self.loosely(s.body, frame)
                self.forget(names, frame)
        self.settle(turn, *frame.env.values())
        self.loosely(s.orelse, frame)
        self.forget(names, frame)

    def assign(self, target, v, frame):
        if isinstance(target, ast.Name):
            self.assign_name(target.id, v, frame)
        elif isinstance(target, (ast.Tuple, ast.List)):
            whole = isinstance(v, tuple) and len(v) == len(target.elts) and not any(isinstance(t, ast.Starred) for t in target.elts)
            self.lose(v)
            for i, t in enumerate(target.elts):
                self.assign(t, v[i] if whole else UNKNOWN, frame)
        elif isinstance(target, ast.Starred):
            self.lose(v)
            self.assign(target.value, UNKNOWN, frame)
        else:  # x.y = v, x[y] = v
            base = self.value(target.value, frame)
            if isinstance(base, Module) and (isinstance(target, ast.Attribute) or base != "os.environ"):
                raise Stop
            self.lose(base)
            self.lose(v)
            if isinstance(target, ast.Subscript):
                self.lose_result(target.slice, frame)

    def assign_name(self, name, v, frame):
        reached = self.touched if frame is self.top else frame.shared
        if isinstance(v, Function) or name in self.volatile or (isinstance(v, Mutable) and (self.loose or reached is None or name in reached)):
            v = self.lose(v)
        if frame is self.top and isinstance(v, Mutable):
            v.common = True
        frame.env[name] = v

    # --- expressions ---

    def lose_result(self, n, frame):
        if n is not None:
            self.lose(self.value(n, frame))

    def children(self, n, frame):
        for c in ast.iter_child_nodes(n):
            if isinstance(c, ast.expr):
                self.lose_result(c, frame)
            elif not isinstance(c, (ast.expr_context, ast.operator, ast.unaryop, ast.boolop, ast.cmpop)):
                self.children(c, frame)
        return UNKNOWN

    def name(self, n, frame):
        """The dotted name of an imported thing, without following any call."""
        if isinstance(n, ast.Name):
            v = self.lookup(n.id, frame)
            return v if isinstance(v, Module) else None
        base = self.name(n.value, frame) if isinstance(n, ast.Attribute) else None
        return Module(f"{base}.{n.attr}") if base else None

    def value(self, n, frame):
        self.tick()
        if isinstance(n, ast.Constant):
            return n.value if n.value is None or isinstance(n.value, (str, int, float)) else UNKNOWN
        if isinstance(n, ast.Name):
            v = self.lookup(n.id, frame)
            if not isinstance(v, Function):
                for node in self.functions.get(n.id, ()):
                    self.escape(node)  # it may be one of these
            return v
        if isinstance(n, ast.Attribute):
            return self.attribute(n, frame)
        if isinstance(n, ast.Call):
            return self.call(n, frame)
        if isinstance(n, (ast.Tuple, ast.List)):
            if any(isinstance(e, ast.Starred) for e in n.elts):
                return self.children(n, frame)
            values = [self.value(e, frame) for e in n.elts]
            values = [self.lose(v) if isinstance(v, (Mutable, Function)) else v for v in values]
            return tuple(values) if isinstance(n, ast.Tuple) else Items(values)
        if isinstance(n, ast.JoinedStr):
            parts = []
            for part in n.values:
                v = self.value(part.value if isinstance(part, ast.FormattedValue) else part, frame)
                exact = not isinstance(part, ast.FormattedValue) or (part.conversion == -1 and part.format_spec is None)
                parts.append(str(v) if exact and (_plain(v) or _text(v)) and not isinstance(v, tuple) else self.lose(v))
                if isinstance(part, ast.FormattedValue) and part.format_spec is not None:
                    self.lose_result(part.format_spec, frame)
            return self.short("".join(parts)) if UNKNOWN not in parts else UNKNOWN
        if isinstance(n, ast.BinOp):
            a, b = self.value(n.left, frame), self.value(n.right, frame)
            if isinstance(n.op, ast.Add) and isinstance(a, str) and isinstance(b, str) and _text(a) and _text(b):
                return self.short(a + b)
            if isinstance(n.op, ast.Div) and _text(a) and _text(b) and not (isinstance(a, str) and isinstance(b, str)):
                return self.short(PurePosixPath(a) / b)
            self.lose(a)
            return self.lose(b)
        if isinstance(n, ast.BoolOp):
            for i, x in enumerate(n.values):
                v = self.value(x, frame)
                known = _truth(v)
                if known is None:
                    self.lose(v)
                    for rest in n.values[i + 1:]:
                        self.lose_result(rest, frame)
                    return UNKNOWN
                if known is isinstance(n.op, ast.Or):
                    return v
            return v
        if isinstance(n, ast.UnaryOp):
            v = self.value(n.operand, frame)
            known = _truth(v) if isinstance(n.op, ast.Not) else None
            if known is not None:
                return not known
            return -v if isinstance(n.op, ast.USub) and isinstance(v, (int, float)) else self.lose(v)
        if isinstance(n, ast.IfExp):
            known = _truth(self.value(n.test, frame))
            if known is None:
                return self.join(self.value(n.body, frame), self.value(n.orelse, frame))
            return self.value(n.body if known else n.orelse, frame)
        if isinstance(n, ast.Compare):
            return self.compare(n, frame)
        if isinstance(n, ast.Subscript):
            return self.subscript(n, frame)
        if isinstance(n, ast.Lambda):
            args = n.args
            self.children(args, frame)
            names = {a.arg for a in [*args.posonlyargs, *args.args, *args.kwonlyargs, *filter(None, (args.vararg, args.kwarg))]}
            outer = self.around(frame)
            self.defer((id(n), outer), lambda: self.lose_result(n.body, Frame({}, names, outer)))
            return UNKNOWN
        if isinstance(n, _COMPREHENSIONS):
            names = set(_bound([g.target for g in n.generators]))
            if isinstance(n, ast.GeneratorExp) or frame.shared is None:  # it runs later, or in another scope
                outer = self.around(frame)
                return self.defer((id(n), outer), lambda: self.children(n, Frame({}, names, outer)))
            inner = Frame({**frame.env, **dict.fromkeys(names, UNKNOWN)}, frame.names | names, frame.outer)
            self.settle(lambda: self.children(n, inner), *inner.env.values())
            return UNKNOWN
        if isinstance(n, ast.NamedExpr):
            return self.lose(self.value(n.value, frame))
        return self.children(n, frame)

    @staticmethod
    def short(v):
        return v if len(str(v)) <= 4096 else UNKNOWN

    def attribute(self, n, frame):
        base = self.value(n.value, frame)
        if isinstance(base, Module):
            return self.imported(f"{base}.{n.attr}")
        if isinstance(base, Fields) and base.known:
            return base.values.get(n.attr, UNKNOWN)
        if isinstance(base, PurePosixPath) and n.attr in ("parent", "name"):
            return getattr(base, n.attr)
        return self.lose(base)

    def compare(self, n, frame):
        values = [self.value(x, frame) for x in [n.left, *n.comparators]]
        if len(values) == 2:
            a, b = values
            if isinstance(n.ops[0], (ast.Is, ast.IsNot)):
                if a is not UNKNOWN and b is None and not isinstance(a, Module):
                    return (a is None) is isinstance(n.ops[0], ast.Is)
            else:
                a, b = (list(v.values) if isinstance(v, Items) and v.known else v for v in values)
                if all(_plain(tuple(v)) if isinstance(v, list) else _plain(v) for v in (a, b)):
                    try:
                        return {ast.Eq: lambda: a == b, ast.NotEq: lambda: a != b, ast.Lt: lambda: a < b, ast.LtE: lambda: a <= b, ast.Gt: lambda: a > b,
                                ast.GtE: lambda: a >= b, ast.In: lambda: a in b, ast.NotIn: lambda: a not in b}[type(n.ops[0])]()
                    except (TypeError, KeyError):
                        return UNKNOWN
        for v in values:
            self.lose(v)
        return UNKNOWN

    def subscript(self, n, frame):
        base = self.value(n.value, frame)
        values = base if isinstance(base, tuple) else base.values if isinstance(base, Items) and base.known else None
        if isinstance(n.slice, ast.Slice):
            ends = [None if x is None else self.value(x, frame) for x in (n.slice.lower, n.slice.upper, n.slice.step)]
            if values is not None and all(e is None or type(e) is int for e in ends) and ends[2] != 0:
                part = values[slice(*ends)]
                return part if isinstance(base, tuple) else Items(part)
        else:
            i = self.value(n.slice, frame)
            if values is not None and type(i) is int and -len(values) <= i < len(values):
                return values[i]
            self.lose(i)
        return self.lose(base)

    # --- calls ---

    def call(self, n, frame):
        method = n.func.attr if isinstance(n.func, ast.Attribute) else None
        base = self.value(n.func.value, frame) if method else None
        f = (Module(f"{base}.{method}") if isinstance(base, Module) else UNKNOWN) if method else self.value(n.func, frame)
        args = [self.value(a.value if isinstance(a, ast.Starred) else a, frame) for a in n.args]
        named = {k.arg: self.value(k.value, frame) for k in n.keywords if k.arg}
        spread = [self.value(k.value, frame) for k in n.keywords if not k.arg]
        exact = not spread and not any(isinstance(a, ast.Starred) for a in n.args)
        everything = [*args, *named.values(), *spread]

        if (method or getattr(n.func, "id", "")).endswith("rmtree"):
            self.visited.add(id(n))
            if not (exact and "dir_fd" not in named and self.safe(args[0] if args else named.get("path", UNKNOWN))):
                self.unsafe.add(id(n))
        self.moved(f, method, base, args, named)

        if isinstance(f, Function):
            return self.inline(f.node, args, named, exact, everything)
        if isinstance(base, Parser) and base.known and exact:
            if method == "add_argument" and self.dropped is n:
                return self.add_argument(base, args, named)
            if method == "parse_args" and len(args) + len(named) <= 1 and set(named) <= {"args"}:
                return self.parse(base, args[0] if args else named.get("args"))
        result = self.library(f, method, base, args, named) if exact else UNKNOWN
        if result is UNKNOWN:
            for v in [f, base, *everything]:
                self.lose(v)
        return result

    def library(self, f, method, base, args, named):
        """The few functions whose result matters to know a path or a condition."""
        texts = bool(args) and all(map(_text, args)) and not named
        if f == "tempfile.mkdtemp":
            return FRESH
        if f == "argparse.ArgumentParser":
            if set(named) - {"description", "epilog", "prog", "usage", "formatter_class", "add_help"} or not isinstance(named.get("add_help", True), bool):
                return UNKNOWN
            return Parser(_RealParser(prog="x", add_help=named.get("add_help", True)), self.exits)
        if f == "builtins.len" and len(args) == 1 and not named:
            v = args[0]
            return len(v.values) if isinstance(v, Items) and v.known else len(v) if isinstance(v, tuple) or (isinstance(v, str) and _plain(v)) else UNKNOWN
        if f in ("builtins.str", "os.fspath") and texts and len(args) == 1:
            return str(args[0])
        if f in _PATHS and texts:
            return self.short(PurePosixPath(*args))
        if f in ("os.path.join", "posixpath.join") and texts:
            return self.short(posixpath.join(*map(str, args)))
        if f == "os.path.realpath" and texts and len(args) == 1:
            return self.real(str(args[0]))
        if f in ("os.path.abspath", "os.path.normpath") and texts and str(args[0]).startswith("/"):
            return posixpath.normpath(str(args[0]))
        if isinstance(base, PurePosixPath) and not named:
            if method == "joinpath" and texts:
                return self.short(base.joinpath(*args))
            if method == "resolve" and not args:
                v = self.real(str(base))
                return v if v is UNKNOWN else PurePosixPath(v)
            if method == "absolute" and not args and base.is_absolute():
                return base
        return UNKNOWN

    def real(self, path):
        """Where the links of a path lead now, if the program makes no links itself."""
        if self.words & {"symlink", "symlink_to"} or not path.startswith("/"):
            return UNKNOWN
        if path.startswith(FRESH):
            return posixpath.normpath(path)
        return os.path.realpath(path) if _plain(path) else UNKNOWN

    def inline(self, node, args, named, exact, everything):
        a = node.args
        names = [x.arg for x in [*a.posonlyargs, *a.args]]
        if not exact or a.vararg or a.kwarg or len(args) > len(names) or set(named) - set(names) - {x.arg for x in a.kwonlyargs}:
            for v in everything:
                self.lose(v)
            return self.enter(node, {})
        defaults = dict(zip(names[len(names) - len(a.defaults):], a.defaults)) | {x.arg: d for x, d in zip(a.kwonlyargs, a.kw_defaults) if d is not None}
        values = {name: d.value for name, d in defaults.items() if isinstance(d, ast.Constant) and (d.value is None or isinstance(d.value, (str, int, float)))}
        values.update(zip(names, args))
        values.update(named)
        return self.enter(node, {k: self.lose(v) if isinstance(v, Function) else v for k, v in values.items()})

    def enter(self, node, values, outer=frozenset()):
        """Follow a function with these parameters; the ones that are missing are unknown."""
        self.tick()
        if self.depth >= MAX_DEPTH and values:
            for v in values.values():
                self.lose(v)
            values = {}
        late = isinstance(node, ast.AsyncFunctionDef) or _yields(node)
        if late:  # the call only prepares it: the body runs when somebody asks for the values
            values = {k: self.lose(v) if isinstance(v, Mutable) else v for k, v in values.items()}
            self.later[id(node), outer, tuple(sorted((k, type(v).__name__, repr(v)) for k, v in values.items()))] = lambda: self.enter(node, values, outer)
        key = None if any(isinstance(v, Mutable) for v in values.values()) else (id(node), self.epoch, tuple(sorted((k, type(v).__name__, repr(v)) for k, v in values.items())))
        if key in self.cache:
            return self.cache[key]
        if key:
            self.cache[key] = UNKNOWN  # while it is being followed
        a = node.args
        params = {x.arg for x in [*a.posonlyargs, *a.args, *a.kwonlyargs, *filter(None, (a.vararg, a.kwarg))]}
        frame = Frame({}, params | set(_bound(node.body)), outer, _shared(node.body))
        before, loose, self.loose = self.exits, self.loose, 0  # loose is about the names of the caller
        for k, v in values.items():
            self.assign_name(k, v, frame)
        self.loose = loose
        self.depth += 1
        try:
            if self.block(node.body, frame):
                frame.returns.append(None)
        finally:
            self.depth -= 1
            self.exits = before
        result = frame.returns[0] if frame.returns else UNKNOWN
        for other in frame.returns[1:]:
            result = self.join(result, other)
        if late:
            result = self.lose(result)
        if key and not isinstance(result, Mutable):
            self.cache[key] = result
        return result

    # --- argparse ---

    def add_argument(self, parser, args, named):
        for k in {"help", "metavar"} & set(named):
            self.lose(named.pop(k))
        options = {k: named[k] for k in ("action", "nargs", "const", "required", "dest") if k in named}
        plain = all(isinstance(a, str) and _plain(a) for a in args) and all(_plain(v) for v in options.values())
        if self.loose or self.exits - parser.exits or not plain or set(named) - set(options) - {"default", "type", "choices"} or options.get("action", "store") not in (
                "store", "store_true", "store_false", "store_const", "append", "count"):
            for v in [parser, *named.values()]:
                self.lose(v)
            return UNKNOWN
        if "default" in named:
            v = named["default"]
            options["default"] = self.lose(v) if isinstance(v, (Mutable, Function, Module)) else v
        kind = named.get("type", Module("builtins.str"))
        real = {"builtins.str": str, "builtins.int": int, "builtins.float": float, "pathlib.Path": PurePosixPath}.get(kind) if isinstance(kind, Module) else None
        if "type" in named:
            self.lose(kind)
            options["type"] = real or (lambda text: UNKNOWN)
        choices = named.get("choices")
        choices = tuple(choices.values) if isinstance(choices, Items) and choices.known else choices
        if real and isinstance(choices, tuple) and _plain(choices):
            options["choices"] = choices
        try:
            parser.real.add_argument(*args, **options)
        except (TypeError, ValueError, argparse.ArgumentError):
            self.lose(parser)
        return UNKNOWN

    def parse(self, parser, given):
        given = Items(self.argv.values[1:]) if given is None and isinstance(self.argv, Items) and self.argv.known else given
        if not (isinstance(given, Items) and given.known and all(isinstance(x, str) and _plain(x) for x in given.values)):
            self.lose(given)
            return UNKNOWN
        try:
            found = vars(parser.real.parse_args(list(given.values)))
        except (_Exits, TypeError, ValueError):
            return UNKNOWN
        return Fields({k: v if v is None or isinstance(v, (str, int, float, PurePosixPath)) else UNKNOWN for k, v in found.items()})

    # --- paths ---

    def safe(self, v):
        if not _text(v) or not str(v):
            return False
        text = str(v)
        if "\0" in text:
            inside = posixpath.normpath(text)
            return inside == FRESH or (inside.startswith(FRESH + "/") and not self.words & {"symlink", "symlink_to"})
        if not text.startswith("/") and self.words & {"chdir", "fchdir"}:
            return False
        return self.disposable(text)

    def moved(self, f, method, base, args, named):
        """Something that is not disposable goes into a disposable folder: deleting the folder would delete it."""
        if isinstance(f, Module) and f in _MOVES:
            source, dest = [*args, UNKNOWN, UNKNOWN][:2]
            source, dest = named.get("src", source), named.get("dst", dest)
        elif not isinstance(base, Module) and method in ("rename", "replace") and len(args) == 1:
            source, dest = base, args[0]
        else:
            return
        if self.safe(dest) and not self.safe(source):
            raise Stop


def harmless(tree, argv, disposable):
    """The ids of the `rmtree` calls that cannot delete anything of value. argv holds the arguments after the script, or None."""
    calls = {id(n) for n in ast.walk(tree) if isinstance(n, ast.Call) and (getattr(n.func, "attr", None) or getattr(n.func, "id", "")).endswith("rmtree")}
    if not calls:
        return calls
    try:
        reader = Reader(tree, argv, disposable)
        reader.run()
    except (Stop, RecursionError):
        return set()
    return calls - reader.unsafe

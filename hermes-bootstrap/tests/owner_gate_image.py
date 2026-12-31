"""The owner gate inside the real, pinned Hermes image: it loads by itself, refuses before any other guard, and asks without waiting.

Run by owner-gate.test.sh with no network. Nothing protected can run: every command is refused or replaced by a harmless one.
"""
import asyncio
import contextlib
import json
import os
import threading
import time
from types import SimpleNamespace as NS

os.environ["TELEGRAM_ALLOWED_USERS"] = "7"
import hermes_cli.plugins as plugins  # noqa: E402
import model_tools  # noqa: E402
from gateway.session_context import clear_session_vars, set_session_vars  # noqa: E402
from tools import approval, approval_context  # noqa: E402

failures = 0


def check(name, ok):
    global failures
    failures += not ok
    print(("ok   - " if ok else "FAIL - ") + name, flush=True)


def call(command, call_id="c", tool="terminal", **args):
    args = {"command": command, **args} if tool == "terminal" else args
    return str(model_tools.handle_function_call(tool, args, task_id="t", session_id="s", tool_call_id=call_id))


plugins.discover_plugins()
manager = plugins.get_plugin_manager()
loaded = {p["key"]: p for p in manager.list_plugins()}.get("shift-owner-gate", {})
check("the gate loads without plugins.enabled", bool(loaded.get("enabled")))
check("its files belong to root and the agent cannot write them", not os.access("/opt/hermes/plugins/shift-owner-gate/rules.py", os.W_OK))

DANGER = "rm -rf /opt/data/owner-gate-canary"
os.makedirs("/opt/data/owner-gate-canary", exist_ok=True)
alive = lambda: os.path.isdir("/opt/data/owner-gate-canary")  # noqa: E731
check("without a chat it is refused", "BLOCKED by a fixed rule" in call(DANGER) and alive())
check("an ordinary command runs", "hello" in call("echo hello"))
approval._YOLO_MODE_FROZEN = True
check("yolo does not skip it", "BLOCKED by a fixed rule" in call(DANGER) and alive())
approval._YOLO_MODE_FROZEN = False
approval._permanent_approved.update({"recursive delete", "terminal", "plugin_rule:terminal"})
check("a permanent approval does not skip it", "BLOCKED by a fixed rule" in call(DANGER) and alive())
check("inline code is read", "BLOCKED by a fixed rule" in call("", tool="execute_code", code="import shutil; shutil.rmtree('/opt/data/owner-gate-canary')") and alive())
for name in ("cronjob_manage", "cronjob"):
    check(f"a script without an agent cannot be scheduled ({name})", "BLOCKED by a fixed rule" in call("", tool=name, action="create", schedule="every 1h", script="x.sh", no_agent=True))
check("the tool bridge does not carry it", "error" in call("", tool="tool_call", name="terminal", arguments={"command": DANGER}) and alive())

tokens = set_session_vars(platform="telegram", chat_id="42", cron_session="1") if "cron_session" in set_session_vars.__code__.co_varnames else None
if tokens is not None:
    check("a scheduled job is refused without a card", "scheduled job" in call(DANGER) and alive())
    clear_session_vars(tokens)
else:
    original, approval_context._is_cron_approval_context = approval_context._is_cron_approval_context, lambda: True
    check("a scheduled job is refused without a card", "scheduled job" in call(DANGER) and alive())
    approval_context._is_cron_approval_context = original

# A gateway: a running loop, the real Telegram handler classes and a bot that records.
loop = asyncio.new_event_loop()
threading.Thread(target=loop.run_forever, daemon=True).start()
sent, edits, answers, injected, handlers = [], [], [], [], []


class Bot:
    async def send_message(self, **kw):
        sent.append(kw)

    async def send_document(self, **kw):
        documents.append((len(sent), kw))


documents = []
app = NS(bot=Bot(), add_handler=handlers.append)
factories = manager.get_telegram_handler_factories()
check("one Telegram handler is registered", len(factories) == 1)


async def wire():
    factories[0][0](app, None)
asyncio.run_coroutine_threadsafe(wire(), loop).result(5)
check("the handler only takes its own buttons", handlers[0].pattern.match("og:y:" + "a" * 16) and not any(handlers[0].pattern.match(x) for x in ("ea:once:1", "rv:a:1:x", "cp:1")))
manager.set_gateway_message_injector(manager, lambda **kw: injected.append(kw) or True)


def tap(data, user=7, chat=42):
    async def answer(text=""):
        answers.append(text)

    async def edit(text=""):
        edits.append(text)
    query = NS(data=data, from_user=NS(id=user), message=NS(chat_id=chat, text="card"), answer=answer, edit_message_text=edit)
    asyncio.run_coroutine_threadsafe(handlers[0].callback(NS(callback_query=query), None), loop).result(5)


@contextlib.contextmanager
def chat():
    session = approval_context.set_current_session_key("agent:main:telegram:dm:42")
    tokens = set_session_vars(platform="telegram", chat_id="42")
    try:
        yield
    finally:
        clear_session_vars(tokens)
        approval_context.reset_current_session_key(session)


with chat():
    start = time.monotonic()
    text = call(DANGER, "c1")
    check("the owner is asked and the call returns at once", len(sent) == 1 and "owner was asked" in text and time.monotonic() - start < 3 and alive())
    check("the card has sound, both buttons and the command", bool(sent) and sent[0]["disable_notification"] is False and DANGER in sent[0]["text"]
          and len(sent[0]["reply_markup"].inline_keyboard[0]) == 2)
    check("other work goes on while it waits", "other" in call("echo other", "c2"))
    yes = sent[0]["reply_markup"].inline_keyboard[0][0].callback_data
    tap(yes, user=8)
    check("somebody else cannot allow it", "BLOCKED" in call(DANGER, "c3") and alive())
    tap(yes)
    check("the session is told", len(injected) == 1 and injected[0]["session_key"] == "agent:main:telegram:dm:42")
    tap(yes)
    check("a second tap does nothing", len(injected) == 1 and "vigente" in answers[-1])
    ask = lambda command: plugins.resolve_pre_tool_block("terminal", {"command": command}, tool_call_id="same")  # noqa: E731
    check("the same call passes the gate once", ask(DANGER) is None)
    check("and only once, even with the same call id", "BLOCKED" in str(ask(DANGER)))

    os.makedirs("/opt/data/b/build2", exist_ok=True)
    call("cd /opt/data/b")
    before = len(sent)
    ask("rm -rf build2")
    check("the card names the folder the session is in", len(sent) == before + 1 and "/opt/data/b" in sent[-1]["text"])
    tap(sent[-1]["reply_markup"].inline_keyboard[0][0].callback_data)
    call("cd /opt/data")
    check("the approval does not follow the session to another folder", "BLOCKED" in str(ask("rm -rf build2")))
    check("a relative write to the configuration is seen", "BLOCKED" in call("echo x > config.yaml"))

    # A script that does not fit in a message (SHI-403), with a line that the real redactor of Hermes takes for a secret.
    script = "/opt/data/long_tool.py"
    source = ("import shutil, sys, tempfile\nPLAN_ID_KEYS = (\"archive_engram_files\", \"base_sha256\", \"date\")\n" + "# a line\n" * 1000
              + "d = tempfile.mkdtemp()\nshutil.rmtree(d)\nif sys.argv[1:] == ['wipe']:\n    shutil.rmtree('/opt/data/owner-gate-canary')\n")
    with open(script, "w") as fh:
        fh.write(source)
    before = len(sent)
    check("a long script that deletes only its temporary folder runs", "BLOCKED" not in call(f"python3 {script} check") and len(sent) == before and alive())
    check("the same script asks when it would delete something else", "owner was asked" in call(f"python3 {script} wipe") and alive())
    check("the whole script goes as a file before the card", len(documents) == 1 and documents[0][0] == before and len(sent) == before + 1
          and len(documents[0][1]["document"].decode().splitlines()) == len(source.splitlines()) and b"owner-gate-canary" in documents[0][1]["document"])
    tap(sent[-1]["reply_markup"].inline_keyboard[0][0].callback_data)
    with open(script, "a") as fh:
        fh.write("# changed after the approval\n")
    check("a change after the approval is refused", "BLOCKED" in str(ask(f"python3 {script} wipe")) and alive())

print("all passed" if not failures else f"{failures} failed")
raise SystemExit(bool(failures))

# Hermes owner gate

Mycelia works alone except for four kinds of action, which need one tap of the owner on Telegram. Fixed rules decide, not a model, so the agent cannot approve itself.

| Kind | Examples that ask |
| --- | --- |
| Destructive | recursive delete outside temporary or build folders, force push, deleting a remote branch, `git reset --hard`, `git branch -D`, `DROP TABLE` |
| Secrets | reading or copying `.env` files, keys and login files, printing the environment or a secret variable, server credentials |
| Infrastructure | any `aws`, `terraform`, `railway` or `vercel` command that changes something, merging a PR, pushing to `main` or `testnet`, deploy scripts, live contract transactions |
| Privileges | `sudo`, files open to everyone, the configuration and plugins of Hermes, the versioned automation scripts |

## What happens

1. The call is refused at once. Nothing waits, so the conversation goes on with whatever does not depend on it.
2. The owner gets a card with sound and two buttons. It shows the whole command, the folder, and the content of the shell, Python and Node scripts it runs, with secrets hidden. A deploy script, and a contract script of Hardhat or Forge, is shown by name and fingerprint, because it would not fit. For `pnpm deploy:…` the card shows the entry of `package.json`. When the scripts do not fit in the message, they arrive just before the card as attached files, whole, and the card gives the SHA-256 of each one and the lines that the rules found. It is valid for 2 hours.
3. After "Permitir una vez" the session is told, and that exact call can run once within 30 minutes. A different command, folder, session or script content needs another request.

A scheduled job has nobody to ask: it is refused without a card and must finish the rest and report it. Up to 5 requests can be open in a chat. The command itself is always shown whole: over 3000 characters it is refused. So is an action with more than 5 long scripts, and one where hiding a secret would also hide code, because the owner could not review it whole. A file with hidden values says so, because it no longer matches its SHA-256. The owner is anyone listed in `TELEGRAM_ALLOWED_USERS`. A restart forgets open requests.

`yolo`, `approvals.mode: off`, the permanent approvals and the `smart` guardian do not skip the gate. They still act on their own afterwards, so an allowed command can get a second question from Hermes.

## What runs without asking

Reading, tests, normal commits and pushes to a feature branch, PRs and comments, read-only cloud commands, and the versioned automations: `/opt/data/scripts/shift-*`, the reel scripts, and everything the image ships. Those run by exact path, not by name, and changing one of them asks. The reel publisher (SHI-373) keeps its own approval per reel; its approval store and key are protected here.

Any other script is read when a command runs it, also when the same command writes it with `cat`, `echo` or `tee` or sends it through a pipe, so moving a protected command into a file does not hide it. The scripts of the main checkout are trusted only while it is on `main`.

### Scripts that delete folders

A Python script with `shutil.rmtree` runs without asking only when the gate proves that this run cannot delete anything of value (`deletes.py`). It follows the program from the first line with the exact arguments of the command, and each `rmtree` must be one of these:

- it cannot be reached with these arguments: `reels_env.py prepare`, `make_reel.py --validate-only`;
- its folder was just created by `tempfile`: the export of `shift-memory-plan.py`;
- its path is a temporary or build folder, also after following links: `reels_env.py sync /opt/data/cache/scratch/x`, `make_reel.py … --out /opt/data/cache/scratch/x`.

Everything else asks: `reels_env.py sync` without a folder, which replaces the live runtime; `make_reel.py` without `--out`, whose folder comes from the spec; a path from a file or a variable of the environment; and any program that the gate cannot follow. A variable of the shell counts only if the command assigns it once and for sure. No script is trusted for its name, its folder or for being in the repository. For a run without questions, give an explicit folder under `/opt/data/cache/scratch`. This reduces questions about deletions only; the other rules do not look at the arguments of a script.

## Limits

This stops mistakes and injected instructions. It is not a sandbox:

- **Claude Code runs outside it.** `claude -p … --dangerously-skip-permissions`, the coding path of the Development Loop, starts its own process and its commands never reach these rules. Closing that needs the same rules as a hook of Claude Code.
- The agent and the gateway are the same system user. Code written to deceive (a command built from pieces, a compiled program, a script changed in the instant between the check and the run) can get past the rules. Only a separate user would close that.
- The rules know the programs this server uses. An unusual tool, a module that a script imports, a script that a program writes and runs in the same command, or a script that is downloaded and run in one command is not read.
- An approval covers the scripts that the rules can find: named in the command, in a script it runs, in an entry of `package.json` or by a wildcard of up to 500 files (above that, the approval never matches and the command stays refused). It does not cover a script whose name is built from a variable, a command's output, a counter or a function argument (some simple forms are covered), a script chosen by `find`, `xargs`, `while read` or braces (`{a,b}.sh`), the modules those scripts import, a package chosen with `--filter`, a script in a folder that is only known at run time, or one started from Node code. Read the card with that in mind when a command runs something you do not recognize.
- The proof about deletions reads one file. It does not read the modules that the script imports, nor a file next to it with the name of a standard module, and it does not notice `rmtree` under another name.
- Files and links are read before the command starts. If the same command changes them first (`sed -i` on the script, `ln -s`) or a `cd` fails, what runs can differ from what was read. Files moved one by one into a temporary folder that the program then deletes are not noticed either.
- A value that is only known at run time (`git push origin $BRANCH`) is not checked, except in deletes, where an unknown folder asks.
- The plugin files belong to root, but `plugins.disabled` in `config.yaml` and a plugin with the same name under `/opt/data/plugins` could replace it. Changing either asks the owner; `doctor.sh` fails if the gate stops refusing.
- Tests under `hermes-bootstrap/**/tests` and `infra/**/tests` are not read, because they build fake secrets.
- A scheduled job that runs a script without an agent asks when it is created, unless the script is one of the versioned ones. Jobs that already exist are not checked again.
- Tools of connected services (Linear, Escarlet) are not covered. Publishing keeps the rules of each job.
- A normal Hermes question, outside these four kinds, still holds its conversation until it is answered or `approvals.timeout` passes.

## Permanent approvals for running code

The server keeps five: `execute_code`, `-e/-c` flags, script here-documents, `bash -c`, and `chmod +x` followed by running the file. The policy:

- **Keep them, only together with this gate.** Scheduled jobs depend on them: 125 of their commands match one of those patterns, and 2 were blocked. The gate reads the code inside each of them, within the limits above.
- **Never make permanent** an approval for a destructive, secret, infrastructure or privilege action.
- **`execute_code` stays blocked in scheduled jobs**, as Hermes does today. Terminal Python covers that work.
- Turn a snippet that a job repeats into a versioned, tested script.

## Install, check, undo

The image installs it (`docker/Dockerfile.hermes`) and it loads by itself in every profile. It takes effect when the container is recreated from the new image.

```bash
docker exec shift-hermes bash /opt/shift-hermes/scripts/doctor.sh
```

`PASS owner-gate` means that a protected call was refused and an ordinary one passed. To undo it, the owner adds `shift-owner-gate` to `plugins.disabled` in `/opt/data/config.yaml` and restarts the gateway.

Tests: `bash hermes-bootstrap/tests/owner-gate.test.sh`. It also runs the gate inside the pinned Hermes image when Docker has it; run it after every Hermes upgrade.

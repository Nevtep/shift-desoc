# SHI-387 Hermes owner gate

Objective: fixed rules that need the owner for destructive, secret, infrastructure and privilege actions, without stalling other work or breaking the automations.
Branch `imp/SHI-387/hermes-owner-gate`, one PR against `main`, one audit. Test runner: `bash hermes-bootstrap/tests/owner-gate.test.sh`.

## Specs
- S1 "Establecer controles determinísticos para operaciones destructivas, exposición de secretos, modificaciones de infraestructura y escalamiento de permisos."
- S2 "Preservar las automatizaciones expresamente autorizadas, incluyendo los cronjobs editoriales y la futura publicación de reels aprobados mediante Telegram."
- S3 "Evitar que una operación pendiente de autorización paralice tareas independientes."
- S4 "No permitir que el modelo pueda autoaprobar acciones protegidas por los controles determinísticos."
- S5 "Incorporar pruebas de regresión para las automatizaciones existentes."
- S6 "Respecto de los 148 rechazos de cronjobs, analizá el historial y clasificá las causas, frecuencia y consecuencias reales. Identificá cuáles son falsos positivos y cuáles son rechazos legítimos. No habilites permisos generales para resolverlos."
- S7 "Revisá también los permisos permanentes de ejecución de código y proponé una política equilibrada entre autonomía y seguridad."

Non-goals: deploy, restart, IAM, infrastructure, editorial cron jobs, Development Loop, the files of PR #275, the branch clean-up of SHI-154, a sandbox or a separate system user.

## Tasks
- [x] T1 (S1, S4) rules and one-use grants, `hermes-bootstrap/plugins/shift-owner-gate`. Inline.
- [x] T2 (S3, S4) card, answer to the session, SOUL rule. Inline.
- [x] T3 (S2, S5) replay of the real history and regression tests. Inline.
- [x] T4 (S6, S7) cron classification and code policy, `docs/hermes-owner-gate.md`. Inline.
- [x] T5 (S1, S4, S5) corrections of the first audit. Inline.
- [ ] T6 independent audit on the final HEAD, then the PR. The verdict and its SHA are recorded in the PR.

## Log
- L1 2026-12-23, owner: the seven quotes above, plus "No implementes cambios adicionales de infraestructura, IAM ni despliegues sin mi autorización. Coordinaremos el reinicio después de SHI-373."
- 2026-12-23 design: a bundled `backend` plugin, because it loads without `config.yaml` and its files belong to root. The hook refuses instead of using the approval of Hermes, which holds the conversation, is skipped by `yolo` and accepts "Always". Grants live in memory: a file could be forged by the agent.
- 2026-12-23 replay over about 11,500 real tool calls, read only: the first version stopped 384, of which 269 were scheduled work. After reading scripts by exact path, following variables and allowing scratch folders it stops 97: 48 in scheduled jobs, 33 of them already blocked by Hermes. The other 15 are `env | grep ESCARLET` (11), which does print a token, editing a versioned reel script (2) and `git branch -D` that Hermes had not caught (2).
- 2026-12-23 first independent audit of `2d9cd828`: not ready. An approved script could be changed after the tap, the folder kept by the terminal was ignored, scripts written or piped in the same command were not read, trusted scripts could be replaced through a folder, and several ordinary commands passed. Corrected: the approval covers the folder and the content of every script, and each reported command has a regression test. Claude Code as a separate process stays as a stated limit, because the Development Loop is out of scope.
- 2026-12-23 second audit of `f99d11ac`: five of seven blockers closed, two open. An approval did not cover a script that came after the first finding, and the cron rule used the old tool name `cronjob` while Hermes registers `cronjob_manage`. Corrected: the whole command is read after a finding, every script it names directly is part of the approval, and the image test schedules a job through Hermes.
- 2026-12-23 third audit of `212ebfee`: the two blockers closed, one variant open: scripts reached through `package.json`, a deploy script or a wildcard. Corrected: they are read and covered. A fourth pass found that wildcards were cut at 50 files; now one fingerprint covers all of them, and loops over scripts are read. A fifth pass found that what those scripts call was left out of the approval; it is covered now, also for a path built with the loop variable. A sixth pass asked for no code change, only for one more stated limit: names built from a variable, an output, a counter or a function argument. Scripts chosen by `find`, `xargs`, `while read` or braces, imported modules, `--filter` packages, folders known only at run time and Node code are stated as limits.
- 2026-12-23 replay after the first corrections, 11,666 calls: 117 stopped, 52 in scheduled jobs, 33 of them already blocked by Hermes. The other 19: `env | grep ESCARLET` (11), deleting local branches with `git update-ref -d` (4) or `git branch -D` (2), and editing a versioned reel script (2). These figures replace the ones above.
- 2026-12-23 final replay: 11,717 calls, 117 stopped, 54 in scheduled jobs. The extra scheduled ones are `git branch -D` of the merge watcher from today.
- 2026-12-23 two skills told the agent to run `git reset --hard origin/main`; they now use `git merge --ff-only`. Branch deletion stays in SHI-154.
- 2026-12-23 cron history: 148 text matches, 33 only quote the message, 115 real blocks in 95 of 295 sessions between October and December.

| Cause | Blocks | Verdict |
| --- | --- | --- |
| `execute_code` in a scheduled job | 38 | false positive: local parsing of JSON |
| writing a helper `.sh` with a here-document | 29 | false positive |
| `git branch -D` after a merge | 23 | legitimate, SHI-154 |
| `git reset --hard origin/main` | 9 | legitimate; `git merge --ff-only` does the job |
| pipe to `python3` | 5 | false positive: local parsing |
| "multiple credential files" on `cp ../run.py` | 4 | false positive |
| `NODE_OPTIONS` | 2 | false positive |
| one each: `-c`, here-document, `pkill` of its own render, URL without scheme | 4 | false positive |
| exporting `GH_TOKEN` read from `.env` | 1 | legitimate |

  82 false positives, 33 legitimate. By job: daily content 56, merge watcher 32, development loop 26, reels 1. Consequence: 92 of the 95 sessions went on after the last block and finished; 3 have no final answer. The cost is retries and local branches that stayed.
- 2026-12-23 the terminals of the agent do receive `ESCARLET_MCP_TOKEN`, `LINEAR_API_KEY`, `META_ACCESS_TOKEN` and the dashboard password; the comment in `managed-keys.yaml` says that Hermes strips them. Follow-up, not part of this change.

Risk: item 2 (security guard on the tools of the agent) and item 5 (image).

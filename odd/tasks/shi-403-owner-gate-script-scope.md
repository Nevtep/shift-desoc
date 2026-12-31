# SHI-403 Owner gate: scope of script deletions and review of long scripts

Objective: Mycelia runs its legitimate tools alone, and the guarantees of SHI-387 stay.
Branch `fix/SHI-403/owner-gate-script-scope`, one PR against `main`, one independent audit. Test runner: `bash hermes-bootstrap/tests/owner-gate.test.sh`.

## Specs
- S1 "Reconocer operaciones legítimas sobre directorios temporales aislados."
- S2 "Diferenciar, cuando sea verificable, operaciones de lectura de operaciones destructivas."
- S3 "Permitir revisiones de scripts extensos mediante una representación segura, verificable y vinculada al contenido exacto cuando corresponda."
- S4 "Mantener las garantías contra modificaciones posteriores a la autorización."
- S5 "Evitar excepciones generales por nombre de archivo, ubicación o pertenencia al repositorio."
- S6 "Mantener protegidos los secretos, archivos de producción, infraestructura, permisos y operaciones destructivas."
- S7 "Fallar de forma segura ante operaciones cuyo alcance no pueda determinarse."
- S8 "Verificar la compatibilidad con los cronjobs existentes, especialmente generación de reels."
- S9 "Incorporá pruebas de regresión con los casos reales de shift-memory-plan.py, reels_env.py y make_reel.py, incluyendo casos negativos que demuestren que las protecciones siguen funcionando." "Utilizá fixtures sintéticos y directorios descartables. Nunca pruebes borrados sobre datos reales de producción."

Non-goals: SHI-402 and its worktrees, deploy, restart, other security issues (SHI-389, SHI-394), the scripts themselves.

## Tasks
- [x] T1 (S1, S2, S5, S6, S7) `deletes.py`: prove a deletion harmless for these exact arguments, or ask. Inline.
- [x] T2 (S3, S4, S7) card with the whole scripts attached and bound by sha256. Inline.
- [x] T3 (S8, S9) regression tests, image test, `docs/hermes-owner-gate.md`. Inline.
- [ ] T4 independent audit of the final HEAD, then the PR. The verdict and its SHA are recorded in the PR.

## Log
- L1 2026-12-24, owner: "Objetivo: permitir que Mycelia ejecute sus herramientas legítimas de forma autónoma, conservando las garantías de seguridad de SHI-387. Investigá y corregí la causa estructural." plus the quotes above, and "No despliegues ni reinicies Hermes todavía. No amplíes el alcance hacia otros issues de seguridad." Closing criterion (2026-12-23): agreed scope done, tests pass, audit without blockers; secondary findings go to the backlog.
- 2026-12-24 causes, reproduced on `3b1cb118` for the three scripts: (a) the rule looks at every `rmtree` of the file without the arguments, the scope of a name or the branch that runs, so a path that is not a literal always asks; it also took the first value of a name, so `d = mkdtemp(); d = "/opt/data/x"; rmtree(d)` passed. (b) The card needed the whole script inside one message, so over 3000 characters there was no way to ask.
- 2026-12-24 design: `deletes.py` follows the program from its first line with the real arguments and clears a call only if it cannot be reached or every path it can receive is disposable. Whatever it does not understand is unknown, and unknown asks. No file name, folder or repository is trusted by it. The hash of the content was already part of an approval; now long scripts travel as attached files, so the owner can read all of what the hash covers.
- 2026-12-24 RED: with the rules of `main` the three real scripts asked for every argument, and `test_a_command_too_long_to_review_is_refused` was the only outcome for a long script. GREEN: 49 unit tests (15 new) and the image test, which now sends a long script with the real redactor of Hermes.
- 2026-12-24 found in the image: the redactor takes `PLAN_ID_KEYS = ("a", "b")` for a secret and hides code. The attached file hides what is between quotes on such a line and keeps the code; if a value could stay visible or code hidden, the request is refused as before.
- 2026-12-24 compatibility: old and new rules over 505 commands (every script of the repository and the lists of SHI-387) differ only in `reels_env.py` and `shift-memory-plan.py` without arguments, which stop asking. Scheduled jobs run the versioned scripts by exact path, which this change does not touch; they still have nobody to ask. The history of the server was not replayed, because that needs access to it.
- 2026-12-24 also stricter: a link inside a temporary folder that leads out of it now asks, for `rm -rf` too. `reels_env_test.py` has one failure on macOS that `main` has as well (`/var` and `/private/var`).
- 2026-12-24 independent audit of `b17204bb`: BLOCKED. B1 code that runs later (`atexit`, a thread, a method, a generator) was read only with the values of the line where it is written. B2 a program that resolves a link itself, or a path that ends in `/`, got out of the temporary folder. B3 a finding of the card was cut before its secrets were masked, so half a secret could show.
- 2026-12-24 corrections, each with a test seen RED first: deferred code is read again when the program ends, and if it changes something already used, nothing is cleared; `resolve` and `realpath` follow the real links; findings, captions and file names are masked before they are cut. Same root, also closed: a `TMPDIR` that the command changes, `declare -n`, `coproc`, `wait`. GREEN: 53 unit tests, 97 of `memory_plan_test.py`, the image test, and the same two differences over 506 commands.
- 2026-12-24 accepted as limits, for the backlog: the files are read before the command starts (`sed -i` or `ln -s` in the same command, a `cd` that fails), files moved one by one into a temporary folder that is then deleted, and attachments left in the chat when the card fails afterwards.

Risk: item 2 (security guard on the tools of the agent).

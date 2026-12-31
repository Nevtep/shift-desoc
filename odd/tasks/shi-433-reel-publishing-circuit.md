# SHI-433 Close the reel publishing circuit

Objective: Mycelia prepares a reel, the owner sees it in Telegram and approves it, and it is published at its slot without help.
Branch `imp/SHI-433/reel-publishing-circuit`, one PR against `main`, one commit per task. Runner: `python3 -m unittest <file>` and `bash <file>`; Linux through the Hermes image.

## Specs

- S1 Upload. "Preservar el detalle diagnóstico del error de Meta, sanitizando credenciales y datos sensibles." "Diferenciar errores definitivos de errores de procesamiento potencialmente recuperables." "Ante un rechazo recuperable, consultar el estado del contenedor con esperas acotadas antes de declarar el fallo." "No considerar FINISHED suficiente cuando existan señales contradictorias de transferencia fallida." "No repetir subidas ni publicaciones ante resultados inciertos sin reconciliar previamente el estado remoto." "Mantener todos los controles de aprobación, identidad del archivo, horario e idempotencia."
- S2 Configuration. `META_PUBLISH_ENABLED` through `.env.hermes`, `.env.hermes.example`, `put-secrets.sh`, `docker-compose.hermes.yml`, `bootstrap.sh`. "Valor predeterminado false. Debe admitir activación y desactivación explícitas mediante el procedimiento habitual de despliegue." "Documentar activación y rollback."
- S3 Telegram. "Cuando el original supere los 50 MB, generar o reutilizar automáticamente una copia comprimida de revisión compatible con Telegram y adjuntarla a la solicitud oficial de aprobación." "Conservar el original de máxima calidad como archivo publicable y su hash como referencia de aprobación. Verificar la correspondencia entre ambas versiones." "Mantener los botones oficiales de aprobación." Details agreed in SHI-408: `<name>.review.mp4` next to the original, under 45 MB, same duration (0.1 s) and resolution, audio kept, reused by sha256, refused by the store and the publisher, degraded message when it cannot be made.
- S4 Verification. Tests first, with regressions of the real failure, contradictory answers, duplicates and the existing circuit; relevant suites on Linux; one independent audit of the final commit; PR Ready with CI green.
- S5 Limits. "No desplegar, publicar, activar el cron ni modificar secretos todavía." "Conservar Taller de tres V3 y su caption sin regenerarlos." "Sin funcionalidades adicionales ni auditorías generales."

## Tasks

- [x] T1 (S1) upload reconciliation, inline
- [x] T2 (S2) configuration path, inline
- [x] T3 (S3) review copy, inline
- [ ] T4 (S4) Linux run, audit, PR

## Log

- L1 2026-12-25, owner: the request is quoted by section in S1 to S5.
- Evidence of the failure: container `FINISHED` with `bytes_transferred: 0`, `source_file_size: 0`, error 1363008. Meta documents a finished upload as `uploading_phase.status: complete` with `bytes_transferred` equal to the file size.
- T1: 13 of the new tests failed before the change; all pass after it.
- Found, not changed (outside S1 to S3): after a `failed` publication `tick` proposes the same key again when the slot passes, and that approval can never publish because the key is closed in the ledger.
- T2: 23 checks of the new wiring test, 3 of put-secrets and 1 of meta-secret-wiring failed before the change; all pass after it. The cron reads `/opt/data/.env` again on every run, checked on the server with the flag off, which settles item 2 of SHI-391.
- T3: the copy is made by the plugin at delivery, not by a pipeline step as SHI-408 first proposed, so requests, renewals and automatic re-proposals are all covered. The copy tests passed with ffmpeg 7.1.5 in the Hermes image.
- T4, Linux (Hermes image v2026.9.24, ffmpeg 7.1.5): 55 test files pass. Four do not (`mycelia_voice_test`, `owner_gate_test`, `owner-gate.test.sh`, `reels_qwen_narrator_test`) and fail with the same cases on `main` in the same container.
- The outcome of the audit and of CI is recorded in Linear SHI-433 and in the PR.
- Audit of 2894fb14: nothing blocking, 2 Medium and 7 Low. Fixed with a failing test first: a refused upload always ends in an answer inside its own run (M1); diagnostic fields of any type are redacted and bounded (M2); more contradictions under `FINISHED` (L1); only credential and permission codes are definitive (L3); odd answers stop cleanly, and an unreadable 200 is an unknown outcome (L4); non-UTF-8 metadata (L5); the degraded message no longer announces the copy (L6); tests for the event loop and the header redaction (L7). Accepted: after a crash that loses the confirmation of an upload, a container without `video_status` ends in `failed` (L2), because nothing proves the transfer.
- L2 2026-12-25, owner: "yo haria el reintento cuando estemos atrapando y registrando detalladdamente los errores, no antes". The ledger now keeps the whole answer of Meta, the seconds, the bytes and each state of the container; the next attempt waits for the deploy of this change.

Risk: items 2, 3 and 6 (the last gate before a public write, a configuration contract of the deploy, and the real answers of Meta, which no test can reach). An independent audit covers them.

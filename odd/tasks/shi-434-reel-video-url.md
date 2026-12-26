# SHI-434 Meta downloads the reel from a private bucket

Objective: the first successful publication through the official engine, with the transfer solved for good and the original quality.
Branch `imp/SHI-434/reel-video-url`, one PR against `main`. Runner: `python3 -m unittest <file>` and `bash <file>`; Linux through the Hermes image.

## Specs

- S1 Transfer. "Evaluá implementar el método oficial de Meta mediante video_url, para que Meta descargue el archivo en lugar de enviarlo mediante rupload." "evaluá utilizar S3 con objetos privados y URLs prefirmadas temporales, aprovechando la infraestructura AWS existente si es adecuada."
- S2 Safety. "Sin abrir puertos del servidor. Sin buckets públicos. Sin exponer credenciales ni registrar URLs firmadas completas. Permisos mínimos y acotados. Eliminación automática de los archivos temporales mediante lifecycle."
- S3 Controls. "Preservar el archivo original, su hash y todos los controles de aprobación. Mantener la prevención de duplicados y la reconciliación con Meta. No degradar la calidad del video para solucionar un problema de transporte."
- S4 Waiting. "Revisá también la espera actual de 20 consultas. Diferenciá errores definitivos de estados realmente recuperables para evitar esperas innecesarias."
- S5 Limits. "Antes de crear infraestructura AWS o modificar permisos IAM, presentame la propuesta concreta y el costo estimado para autorizarla." "No publiques nuevamente hasta resolver la transferencia." "No abras otros frentes."

## Tasks

- [x] T1 (S1, S2, S3, S4) publisher with `video_url`, inline
- [x] T2 (S2) bucket, permission and setting as code, inline, not applied
- [ ] T3 Linux run, audit, PR
- [ ] T4 (S5) after the authorization: apply, prove the transfer with an unpublished container

## Log

- L1 2026-12-25, owner: the request is quoted by section in S1 to S5.
- Evidence: the reel (61,876,699 bytes) refused by rupload after 36 s, 36.8 s and, without edit lists, 37.4 s; a synthetic 3.1 MB clip accepted after 22.0 s with the same token and request. The 36 s limit is an inference from these times.
- Decision: rupload is removed, not kept as a second path.
- Decision: a stack of its own for the bucket. Updating `shift-hermes` can replace the instance, because its AMI parameter follows the latest one.
- Decision: the 20 readings are gone. In the second failure the container already listed the error in `video_status` in the first reading.
- T1: the tests were rewritten first and failed (104 errors); one more was written for a finished container of the old transfer and failed before its fix.
- T2: the check of the wiring failed before the change. The template passed `validate-template`; nothing was created.
- Not proven yet: that Meta accepts this file through `video_url`. T4 proves it.
- T3, audit of `fb19fcef` by an independent agent: mergeable, no blockers, six smaller findings. All fixed, six new tests failed before: missing AWS credentials no longer look like an outage; at most 5 files per approval; a try-again code counts wherever the container says it; a refusal Meta calls transient waits; the signed address is removed in any encoding; the object is deleted in every ending.
- T3, Linux (Hermes image v2026.9.24, boto3 1.42.89, nothing skipped in the publisher tests): 14 related test files pass.
- Checked on the server, read only: boto3 inside the container gets the role of the instance.

Risk: items 2 and 5 (IAM permission, new cloud resource, delivery path of the publisher), audited independently.

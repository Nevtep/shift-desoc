# SHI-372 Instagram Meta API phase 1: token health, read media and insights, 24 h / 72 h / 7 d / 30 d tracking

## Objective
A read-only adapter for @shiftdesoc that proves who the token is, reads media and insights and fills the existing analytics store at four windows, never turning a missing value into a zero.

## Spec
- S1b identity and gating (owner, 2026-12-22): the account is never chosen with `targets[0]`; the token must reach exactly one Instagram account and its username must be `shiftdesoc` and its id the one asked, otherwise `check` fails and `account` is null (ambiguous and wrong accounts are rejected). `media`, `insights` and `track` run `check` with the scopes the operation needs and refuse on any problem (invalid or expired token, expired data access, identity, scopes).
- S1 `check`: type, application, scopes against the five required, `expires_at` (0 = does not expire), `days_left`, `data_access_expires_at`, the account from `granular_scopes`; exit 1 naming each problem; never prints the token or the app secret.
- S2 `media` and `insights`: reel metrics `reach, views, likes, comments, shares, saved, ig_reels_avg_watch_time`, feed metrics without the last; a metric Meta does not return is `null` and listed; a returned 0 stays 0; if Meta refuses the set, each metric is asked alone; watch time ms to s.
- S3 `track`: the 24h, 72h and 7d windows of the store plus `30d` (`_best_snapshot` prefers the latest); a window is never overwritten; a snapshot records its source (`insights`) and the unavailable metrics; unmatched posts are reported.
- S4b secret mechanism (owner, 2026-12-22): the token rides the existing secrets mechanism only. `META_ACCESS_TOKEN` is an allowed key of `infra/aws/hermes/put-secrets.sh` (SSM SecureString under `/shift/hermes`), listed in `.env.hermes.example`, given to the `init` service only in `docker-compose.hermes.yml` (not to the shared anchor, not to the gateway) and persisted by `scripts/bootstrap.sh` `write_secret` into the 0600 `$HERMES_HOME/.env`. No second mechanism, no AWS access, no deploy or restart from this PR. `write_secret` now creates its replacement file 0600 under any umask (it used to inherit the umask and the `mv` loosened the file). No dry run, output, argv or error prints the value.
- S4c app credentials (owner, 2026-12-22: "incorporá `META_APP_ID` y `META_APP_SECRET` al mecanismo existente de secretos. Verificá que sean las credenciales correctas para el token de Unified Login y que ningún secreto quede expuesto en logs, argumentos, tests o GitHub"): both keys ride the S4b mechanism (allow list, env example, `init` only) but `write_secret` puts them in the 0600 `$HERMES_HOME/.meta-app.env`, because Hermes loads `.env` into its process and its terminals. The adapter refuses (exit 2, no request, no value echoed) half a pair, a non-numeric App ID or a value that cannot be a header; `check` fails when Meta names another app or names none, and reports `app_id`.
- S4 secret: `META_ACCESS_TOKEN` from the environment or `$HERMES_HOME/.env` and the app pair from the environment or `$HERMES_HOME/.meta-app.env`; refuses to run without the token, naming the variable; the token travels in an `Authorization` header (the one exception is Meta's `debug_token` call, which takes `input_token`); error messages are redacted.
- S5 read only: `Meta.request` refuses non-GET; the source contains no publish, comment or message endpoint.

## Non-goals
Publishing, scheduling, replies, any change to the Facebook links, a cron for `track`, anything that writes to Instagram.

## Tasks
- T1 (S1 to S5): `tests/instagram_meta_test.py` first (21 tests, red: the adapter did not exist), then `scripts/shift-instagram-meta.py`.
- T2 (S3): `30d` window and `unavailable` in `shift-social-analytics.py`; the existing analytics suite stays green.
- T3 (S4, S4b): `docs/instagram-meta.md` with the install procedure through `put-secrets.sh`; `infra/aws/hermes/tests/put-secrets.test.sh` (stub `aws`, sentinel values) and `hermes-bootstrap/tests/meta-secret-wiring.test.sh`.
- T4 (S4c): the same three test files, red first; allow list, compose, bootstrap, adapter, docs.

## Checks
`python3 -m unittest hermes-bootstrap/tests/instagram_meta_test.py`; `bash hermes-bootstrap/tests/social-analytics.test.sh`.

## Open questions
1. Add a cron for `track` once the first real `check` passes? Not added: it would change operational automations.
2. Closed 2026-12-22 (owner): install the app pair. A Unified Login token cannot inspect itself, so self-inspection never passes.

## Log
- 2026-12-22, T4: the first real `check` failed: Meta answered `(#100) You must provide an app access token, or a user access token that is an owner or developer of the app`. Read on the server with GET only: the token was issued by the app "Mycelia for Shift" and the five scopes are granted. Checked with fake values that `debug_token` reads an app token from the Authorization header. Checked in the image that Hermes loads `.env` and not `.meta-app.env`. Red first: 6 adapter tests, 2 put-secrets and 13 wiring checks. Audit 1 of c7fdd52c: incomplete; fixed red first (an answer without `app_id` no longer passes, values that cannot be a header are refused without a traceback, two wiring mutations now caught, this document updated). Native review is off in this clone. No SSM write, no deploy. The Engram mirror was not updated: the owner paused Engram writes.
- 2026-12-22, owner correction: integrate the token into the existing SSM mechanism. Red first (9 red in the wiring test; the put-secrets stub test red on the allow list). Infra files touched: put-secrets.sh, docker-compose.hermes.yml, scripts/bootstrap.sh, .env.hermes.example, infra README. Claudio is to be told before merge. Not run: aws, update.sh, docker compose, any restart.
- 2026-12-22, owner review before marking ready: two changes in this PR, tests red first (13 red, 50 tests): identity validation instead of `targets[0]`, and operations that obey the whole `check` result.
- 2026-12-21, audit 2 of a05b9549: not mergeable. HTTP 400 code 100 is also what Meta answers for data not ready, a deleted media or a media from before the account conversion, so a 24 h window could still be locked with every metric null. Fixed red first (3 red): a window is recorded only when at least one metric came back; otherwise the post is reported as an error and stays due. The dead `TRANSIENT_CODES` clause was removed. Accepted: a partial refusal still locks the window with those nulls (at least one metric is real), and the exact Meta subcodes were not checked against a live account.
- 2026-12-21, audit 1 of ba0fbee6: not mergeable. A transient Meta error (429, 5xx, network, expired token) was recorded as a permanently null snapshot and the window locked. Fixed red first (7 red): only an HTTP 400 with code 100 is a metric refusal; anything else aborts that post without writing and the window stays due. Also fixed: redirects are not followed (the Authorization header cannot leave graph.facebook.com), URL-encoded tokens and `input_token=` are redacted, `export` prefix in `.env`, scopes fall back to `granular_scopes`, newline guard in the install step, the analytics skill names the 30 d window. Accepted limits: newest 100 media, exact permalink match, `check` runs before each command, `insights` of a media outside the first 100 uses feed metrics.
- 2026-12-21: official documentation read (Unified Login, content publishing, insights, refresh); adapter and tests written red first; 3 test mistakes and one real bug found (the store rejects `None`, so `track` passes only returned metrics). Not run against Meta: no token on the server.

Risk: medium. New external credential; read only; fails closed without the variable.

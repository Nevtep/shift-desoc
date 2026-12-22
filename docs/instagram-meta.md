# Instagram read-only adapter (Meta Graph API, Unified Login)

`hermes-bootstrap/scripts/shift-instagram-meta.py` reads @shiftdesoc. It cannot write: `Meta.request` refuses every method but GET, and the file holds no publish, comment or message call. Phase 2 (reels) is a separate change with human approval.

## Install the token (the owner, from their own machine, never through Telegram or chat)

The token uses the secrets mechanism Shift already has; there is no second one. Path: your local `.env.hermes` -> `infra/aws/hermes/put-secrets.sh` (AWS SSM Parameter Store, SecureString under `/shift/hermes/META_ACCESS_TOKEN`) -> `update.sh` renders the root-only `.env.hermes` on the host -> `docker-compose.hermes.yml` gives it to the `init` service only -> `scripts/bootstrap.sh` writes it to the 0600 `/opt/data/.env`, which is where the adapter reads it. The gateway container does not receive it as an environment variable.

1. In your local `.env.hermes` (mode 600, never committed) set the line `META_ACCESS_TOKEN=<token>`. Paste it with your editor; do not type it in a shell command, a chat or a ticket.
2. `infra/aws/hermes/put-secrets.sh --dry-run` shows `would create  META_ACCESS_TOKEN` (or `would update`) and writes nothing. The value is never printed, not even on update.
3. `infra/aws/hermes/put-secrets.sh` writes only the new or changed key.
4. `infra/aws/hermes/update.sh` pulls, re-renders `.env.hermes` from SSM and restarts the stack. That is an infrastructure operation: it is yours or Claudio's to run, not the agent's.
5. Verify, which prints no secret: `python3 /workspace/shift/hermes-bootstrap/scripts/shift-instagram-meta.py check`.

Rotation is the same: change the line, `put-secrets.sh`, `update.sh`.

Optional, for the stronger check: `META_APP_ID` and `META_APP_SECRET`. They are NOT in the `put-secrets.sh` allow list, so they are not uploaded; without them the token inspects itself and `check` says so (`debug_with: token itself`). Adding them is a separate change.

Expected from `check`: `ok: true`, the five scopes, `account.username: shiftdesoc`, the expiry and the days left. Any missing scope, an invalid or expired token, expired data access, a token that reaches no account, more than one account (ambiguous, none is picked) or an account whose username is not `shiftdesoc` is named and the exit code is 1.

Until the stack is updated the adapter fails closed: without the variable it refuses to run and names it.

## Commands

| Command | What it does |
| --- | --- |
| `check` | token type, application, effective scopes against the five required, expiry, data-access expiry, the account reached |
| `media [--limit N]` | recent media: permalink, `media_product_type`, timestamp, caption, `is_shared_to_feed` (null when Meta does not return it) |
| `insights MEDIA_ID` | the metrics of one media; `null` = Meta refused that metric (HTTP 400, code 100) or did not return it, `0` = a real zero. A rate limit, server error, network failure or token problem is never recorded as a missing metric, and neither is a media for which Meta returned no metric at all (data not ready, deleted media, media from before the account conversion): `track` reports the error, exits 1 and the window stays due. A window is recorded only when at least one metric came back |
| `track [--now ISO]` | records the due 24 h, 72 h, 7 d and 30 d snapshots in the analytics store, for the posts whose `url` matches an Instagram permalink |

`media`, `insights` and `track` run `check` first and refuse (exit 1, nothing requested, nothing written) when it fails: a healthy token and the @shiftdesoc account are always required, plus `instagram_basic` for `media` and `instagram_basic` and `instagram_manage_insights` for `insights` and `track`. The other three scopes are only required by `check` itself.

`track` does not run by itself: no cron was added. Posts without an Instagram permalink in the store are reported as `unmatched`, never guessed.

Limits: `track` matches posts to the newest 100 media by exact permalink, so older posts or a different URL form are reported `unmatched` (never guessed). `check` reports the publish, comments and messages scopes but this adapter never uses them.

## What was verified and what was not

Checked against Meta's current documentation (2026-12-21): Unified Login uses a Business Integration System User token on `graph.facebook.com`; the token is inspected with `GET /debug_token` (`is_valid`, `type`, `expires_at` where 0 means it does not expire, `data_access_expires_at`, `scopes`); there is no `ig_refresh_token` for that token type (it belongs to Instagram Login on `graph.instagram.com`); reel metrics include `views`, `reach`, `saved`, `shares`, `comments`, `likes`, `ig_reels_avg_watch_time` (milliseconds); data can lag up to 48 hours.

Not verified, because there is no token on the server: the real scopes and expiry of the owner's token, that `granular_scopes` lists the account for this token type, that `media_product_type` and `is_shared_to_feed` come back for it (Meta's field table marks `media_product_type` as available for Facebook Login), and which reel metrics Meta returns for this account. The unit tests use a fake HTTP layer. The first real `check` is the QA of SHI-372.

# Instagram read-only adapter (Meta Graph API, Unified Login)

`hermes-bootstrap/scripts/shift-instagram-meta.py` reads @shiftdesoc. It cannot write: `Meta.request` refuses every method but GET, and the file holds no publish, comment or message call. Phase 2 (reels) is a separate change with human approval.

## Install the token (the owner, from their own machine, never through Telegram or chat)

The token uses the secrets mechanism Shift already has; there is no second one. Path: your local `.env.hermes` -> `infra/aws/hermes/put-secrets.sh` (AWS SSM Parameter Store, SecureString under `/shift/hermes/META_ACCESS_TOKEN`) -> `update.sh` renders the root-only `.env.hermes` on the host -> `docker-compose.hermes.yml` gives it to the `init` service only -> `scripts/bootstrap.sh` writes it to the 0600 `/opt/data/.env`, which is where the adapter reads it. Compose does not give it to the gateway container, but Hermes itself loads `/opt/data/.env` into its process and passes it to the agent's terminals, so the agent can use the token.

`META_APP_ID` and `META_APP_SECRET` follow the same path with one difference at the end: bootstrap writes them to `/opt/data/.meta-app.env` (0600), which Hermes does not load; only the adapter reads it. The app secret can act for the whole Meta app, so it must not sit in the environment of every agent terminal. The limit of this: the agent runs as the same Linux user and could open the file; on the host, root can see the values with `docker inspect shift-hermes-init`.

1. In your local `.env.hermes` (mode 600, never committed) set the lines `META_ACCESS_TOKEN=<token>`, `META_APP_ID=<App ID>` and `META_APP_SECRET=<App secret>`, without quotes. Paste them with your editor; do not type them in a shell command, a chat or a ticket.
2. `infra/aws/hermes/put-secrets.sh --dry-run` shows `would create` (or `would update`, `unchanged`) for each of the three keys and writes nothing. No value is ever printed, not even on update.
3. `infra/aws/hermes/put-secrets.sh` writes only the new or changed key.
4. `infra/aws/hermes/update.sh` pulls, re-renders `.env.hermes` from SSM and restarts the stack. That is an infrastructure operation: it is yours or Claudio's to run, not the agent's.
5. Verify, which prints no secret: `python3 /workspace/shift/hermes-bootstrap/scripts/shift-instagram-meta.py check`.

Rotation is the same: change the line, `put-secrets.sh`, `update.sh`.

### Which app credentials

They must be those of the app that issued the token, "Mycelia for Shift": Meta App Dashboard > that app > App settings > Basic > App ID and App secret. The "Instagram app ID" and "Instagram app secret" of the Instagram Login setup are a different pair for a different kind of token; do not use them.

They are required in practice: a Unified Login token cannot inspect itself (on 2026-12-22 Meta answered `(#100) You must provide an app access token, or a user access token that is an owner or developer of the app`). The adapter sends `APP_ID|APP_SECRET` in the Authorization header, never in the URL.

The adapter refuses (exit 2, no call to Meta) when only one of the two is set, when the App ID is not a number or when a value has a space or a line break. `check` fails when Meta says the token belongs to another app or does not say which one, and reports `app_id`, `application` and `debug_with: app token` when it is right.

Expected from `check`: `ok: true`, the five scopes, `account.username: shiftdesoc`, the expiry and the days left. Any missing scope, an invalid or expired token, expired data access, a token that reaches no account, a list of accounts that cannot be read whole, more than one account (ambiguous, none is picked) or an account whose username is not `shiftdesoc` is named and the exit code is 1.

Where the account comes from (`account_source`): Meta lists the account in `granular_scopes[].target_ids` of `debug_token`, but leaves that list out when the scope covers every asset shared with the app. Only then, and only for a valid token with `instagram_basic`, `check` asks `GET /me/assigned_instagram_accounts`. Both ways go through the same rules: exactly one account, read back by its id, with username `shiftdesoc`.

Until the stack is updated the adapter fails closed: without the variable it refuses to run and names it.

## Commands

| Command | What it does |
| --- | --- |
| `check` | token type, application, effective scopes against the five required, expiry, data-access expiry, the account reached |
| `media [--limit N]` | recent media: permalink, `media_product_type`, timestamp, caption, `is_shared_to_feed` (null when Meta does not return it) |
| `insights MEDIA_ID` | the metrics of one media; `null` = Meta refused that metric (HTTP 400, code 100) or did not return it, `0` = a real zero. A rate limit, server error, network failure or token problem is never recorded as a missing metric, and neither is a media for which Meta returned no metric at all (data not ready, deleted media, media from before the account conversion): `track` reports the error, exits 1 and the window stays due. A window is recorded only when at least one metric came back |
| `link --post <store key> --media-id <id>` | binds one store post to one media id found in the newest 100 media Meta returns: stores the permalink and Meta's real time (the original time is kept once in `scheduled_at`); refuses an unknown id, an X post or a media already bound to another post |
| `track` | records the due 24 h, 72 h, 7 d and 30 d snapshots in the analytics store, for the posts whose `url` matches an Instagram permalink |

`media`, `insights` and `track` run `check` first and refuse (exit 1, nothing requested, nothing written) when it fails: a healthy token and the @shiftdesoc account are always required, plus `instagram_basic` for `media` and `instagram_basic` and `instagram_manage_insights` for `insights` and `track`. The other three scopes are only required by `check` itself.

`track` does not run by itself: no cron was added. A post without an Instagram permalink is matched only by its `caption_start` (at least 12 normalized characters, first 40 compared), a publication time within 6 hours and a compatible format (carousel/image: FEED; reel: REELS). Matching is one-to-one over all unlinked posts: ambiguity on either side leaves both unmatched, with the reason in `reasons`. A post without `caption_start` is never matched (`sin caption_start`); bind it with `link`. The permalink and Meta's real time are then stored and the original time is kept once in `scheduled_at`. X posts are never read. A window read more than 30 h after it ended is stored with `late: true` and reported as `lectura tardía` (the cron runs daily at 10:00, so a normal read is within 24 h of the window end). `--now` is refused unless `SHIFT_ANALYTICS_TEST_CLOCK=1` (tests only). The versioned cron text is `hermes-bootstrap/cron/shift-daily-measurements.prompt.md`.

Limits: `track` matches posts to the newest 100 media by exact permalink, so older posts or a different URL form are reported `unmatched` (never guessed). `check` reports the publish, comments and messages scopes but this adapter never uses them.

## What was verified and what was not

Checked against Meta's current documentation (2026-12-21): Unified Login uses a Business Integration System User token on `graph.facebook.com`; the token is inspected with `GET /debug_token` (`is_valid`, `type`, `expires_at` where 0 means it does not expire, `data_access_expires_at`, `scopes`); there is no `ig_refresh_token` for that token type (it belongs to Instagram Login on `graph.instagram.com`); reel metrics include `views`, `reach`, `saved`, `shares`, `comments`, `likes`, `ig_reels_avg_watch_time` (milliseconds); data can lag up to 48 hours.

Checked on the server with the owner's token on 2026-12-22 (GET only): Meta accepts it, the issuing app is "Mycelia for Shift" and the five scopes are granted (`me/permissions`).

Checked on the server with the app credentials on 2026-12-22 (GET only): `debug_token` returns `app_id` for this token type, the token does not expire, `granular_scopes` comes back without `target_ids`, `/me/assigned_instagram_accounts` returns only @shiftdesoc, `media_product_type` comes back, `is_shared_to_feed` does not (it stays null for the feed posts read), and the feed metrics come back with real values.

Not verified: which reel metrics Meta returns for this account. The unit tests use a fake HTTP layer. The QA of SHI-372 is a real `check`, `media` and `insights` on the server.

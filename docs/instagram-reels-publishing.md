# Instagram reel publishing (SHI-373)

Reels are published to @shiftdesoc by `hermes-bootstrap/scripts/shift-instagram-publish.py`. The read adapter (`shift-instagram-meta.py`) stays read-only and untouched. Nothing is sent unless `META_PUBLISH_ENABLED` is exactly `true`; the default is off.

## The circuit

1. The reel is rendered and passes the quality control.
2. `shift-reel-approval.py request --key <key> --video <mp4> --caption-file <txt> --title ... --series ... --duration <s> --slot <ISO with zone> --qc-ok` stores a request. The Telegram plugin `reel-approval` sends the owner the video, the full caption, title, series, duration, the proposed slot and three buttons: Aprobar, Solicitar cambios, Rechazar.
3. Aprobar authorizes that exact version at that slot. Solicitar cambios asks what to change: the owner's next message is kept with the request version when it is a Telegram reply to the request message, or when it is the only request waiting for changes and it was asked less than 24 h ago (the plugin then answers "Anotado, preparo una nueva versión"). Nothing waits for an LLM: the daily agent runs `shift-reel-approval.py changes` first, which prints the requests in `changes_received` (key, version, the owner's text) as JSON, regenerates the reel and calls `request` again; the new request supersedes the old one. Requests waiting for changes expire after the same 7 days as a pending one. Rechazar cancels and keeps the material and history; nothing is regenerated.
4. At the slot, `shift-instagram-publish.py advance` publishes, inside a grace window (2 h). Before the slot it does nothing; after the window it does not publish and a new slot must be proposed (`shift-reel-approval.py renew --key <key> --slot <ISO>`).
5. After a publication the owner receives the permalink, the state and the distribution check, and the media id is stored in the analytics store for the metrics windows.

## The Community Manager identity

One variable, `SHIFT_COMMUNITY_MANAGER_ID`, is the only id allowed to decide editorial and community matters: approve, reject or ask for changes on reels, save or discard Community Discovery recommendations, record their reasons, and later any other editorial or community decision. The `reel-approval` plugin (callbacks `rv:`) and the `community-discovery` plugin (callbacks `cd:`) and the scripts behind them read it through one resolver, `scripts/shift-community-manager.py`, so they cannot disagree; each plugin keeps its own tables, callbacks and responsibilities.

Transition: `SHIFT_REEL_APPROVER_ID`, the previous name, is still read when the new one is not set. The resolver refuses (nobody is authorised, and the plugins stay inactive with a warning that names the variables and never the values) when: the new variable is set but is not a plain positive number (the old one is not used instead); both are set and differ; or neither is set. `python3 /opt/shift-hermes/bootstrap/scripts/shift-community-manager.py check` prints the state without the id and exits 1 when nobody would be authorised.

Requests already made keep working: an approval is sealed with the id and the database is not touched, so a request created under the old name is decided under the new one as long as it is the same id. Changing the id itself is not covered here and would invalidate the live approvals.

## What an approval is bound to

The owner's Telegram id, the publication key, the SHA-256 of the video, the SHA-256 of the caption and the expiry. It is sealed with an HMAC key kept in the data directory. Any change of video or caption invalidates it, and buttons that are expired, used or from an older version do nothing. A request lives 7 days (`SHIFT_REEL_APPROVAL_DAYS`), sends one reminder at 24 hours and expires without ever counting as approval. Waiting is a database row and a one minute timer: no process waits and no LLM tokens are spent.

### The honest limit

The agent and the Telegram gateway run as the same system user, so the approval cannot be made unforgeable against a compromised agent. What it does protect against: mistakes, prompt injection, stale buttons, double taps and any decision that does not come from the owner's Telegram id through the gateway. A separate system user for the publisher would close the gap; it is tracked as an improvement. The first real publication is made with the owner present.

## Gates before any write

`META_PUBLISH_ENABLED=true`, a live approval whose files still hash to what was approved, and the full `check` of the read adapter for @shiftdesoc with the publishing permission. The quota is read from `content_publishing_limit` before every publication, never assumed (Meta's own pages disagree: 50 and 100 per 24 hours).

## Idempotence and recovery

Each external step writes its intent to `ledger.jsonl` (append-only) before it is sent and its result after. `media_publish` is sent **at most once per key, ever**. The approval is consumed before the first external step and checked again (still claimed, inside its expiry and slot window) right before `media_publish`; if it was superseded, renewed, retired or expired in between, nothing is sent. If the response is lost or Meta answers 5xx, the container status and the recent media are polled for 90 s every 10 s: if the media appears it is recorded as published, otherwise the reel goes to `needs_human` with a message and is never sent again (the owner checks Instagram; a new attempt needs a new request with a different `--key`, because a new approval of identical content never sends it again). A definite Meta refusal is recorded as `failed`, also without a resend. The `failed` notice says the same: a new key is required. A restart resumes from the ledger; a half-written last ledger line is ignored when reading, the next record starts on its own line, and a key whose last event cannot be decided is `needs_human`.

**How Meta gets the video (SHI-434).** Meta downloads it: the container is created with `video_url`, the address of a private S3 bucket signed for that one object and valid for at most one hour. The first design sent the bytes to `rupload.facebook.com`. On 2026-12-25 Meta refused the same 62 MB reel there three times, after 36 to 37 s, while a 3 MB clip was accepted after 22 s: that request includes the processing, so it cannot be used for a reel at full quality. The same file through `video_url` was `FINISHED` after 93 s, in a container that was not published. Such a container has no `video_status`: asking for that field is refused (100/2207065), so only `status_code` and `status` are read.

1. The approved bytes are stored as `reels/<random name>.mp4`. S3 compares them with the approved SHA-256 and refuses a difference.
2. The container is created and read, up to 5 times per run, 60 s apart. While it says `IN_PROGRESS` the next runs go on reading, inside the approval window, without a second file or container.
3. The object is deleted when Meta has the video or the attempt ended. A crash or a failed delete can leave one behind; the bucket deletes it by itself (one day, S3 applies it with some delay).

| What happens | What the publisher does |
| --- | --- |
| `FINISHED` | Publishes, if the approval window is still open |
| `IN_PROGRESS` | Waits. It is the only state that is waited for |
| `ERROR` with a code Meta documents as "try again" or "generate a new container" (2207001, 2207003, 2207032, 2207053), or the same codes when the container is created | One new file and container, once per approval. A second error is final |
| Any other `ERROR`, or `EXPIRED` | `failed` at once, with Meta's code and text |
| `PUBLISHED` before this publisher sent `media_publish` | `needs_human` |
| The bucket does not answer, or Meta answers 5xx, a rate limit or a refusal it calls transient | Waits; the next run repeats that step. After 5 files with no confirmed container it is `failed` |
| The bucket refuses (permission, name) or the server has no AWS credentials | `needs_human` with one notice; the approval stays valid and the next run tries again |
| `SHIFT_REEL_MEDIA_BUCKET` is not set | `refused` with one notice, before anything is consumed or sent |

The signed address is never written: the ledger keeps only the random name, and any `X-Amz-*` value in an answer of Meta is removed. The ledger has the events `intent` and `result` of the step `host` (name, hash, bytes, seconds), `container_state` (each different answer of the container, up to 1500 characters), `container_unknown` and `container_retry`. A `failed` reel is not retried by itself: it needs a new request with a different `--key`.

**After `media_publish` (permalink and metrics).** `media_publish` returns only an id, so the permalink, Meta's timestamp and `is_shared_to_feed` come from a readback (`GET <media id>`). A reel is finished only when a `verified` event with a permalink exists: until then it stays in the publisher's unfinished list and every `advance` run retries the readback, for up to 48 h (injectable clock); after 48 h it goes to `needs_human` with a Telegram notice and is not registered (no second `media_publish`, ever). The owner gets one notice when the media is published with the permalink still pending (it says only that: published, id, permalink pending) and a second one when it is verified and registered. `notified` and `registered` are logged only once a permalink exists. With `META_PUBLISH_ENABLED` off, a reel that is already published is still read back, registered and noticed (readback and registration are read-only GETs plus a local store write; the 48 h window applies the same); the flag only gates new writes to Meta (container, upload, `media_publish`) and a flag-off run sends no POST. `scheduled_at` is not stored in the analytics post: `try_add` of `shift-social-analytics.py` keeps a fixed set of fields and that script is not changed here. Registration in the analytics store is idempotent (key = media id, with the permalink from Meta, `published_at` from Meta's timestamp and `caption_start` from the caption), so a re-run or a crash between the store write and the ledger line adds nothing twice.

**Crash window around the claim.** The `content` ledger line (what was approved) is written before `consumed`, so a consume always has its content. If an older or damaged ledger has `consumed` without `content`, the publisher rebuilds the row from the approval database; if the database has nothing either, the key ends in `needs_human`. A crash at any ledger append resumes or ends in `needs_human`, and `media_publish` still goes out at most once.

The video is read once into memory, hashed, compared with the approved hash and stored for Meta from those same bytes (the ledger records the hash of what was sent); a file over 300 MB, a video outside `/opt/data/outputs`, `/opt/data/instagram-publish` or `SHIFT_REEL_ALLOWED_DIRS` (symlinks and `..` resolved) is refused.

Telegram delivery: each outbox item has its own try counter (1, 5, 15 min, at most 5 tries); the video part and the message part are marked sent separately, so a failed message never uploads the video again. A video over Telegram's 50 MB bot limit goes as a review copy (next paragraph). When the copy cannot be made, or the video keeps failing, the request degrades to a text message with the key, title, series, slot, the video's path on the server and the same three buttons, plus a notice. When a request is retired the plugin removes the keyboard of its original message.

Review copy: over 50 MB the plugin makes `<name>.review.mp4` next to the original with `shift-reel-review-copy.py` (at most 45 MB, same resolution, frames, duration and audio) and attaches it to the official request, with the same three buttons and a line that gives both sizes. The original is never changed: it is what gets published and its SHA-256 is what the approval binds. The copy is made from the file whose hash the request holds, compared with it (picture size, frames, duration, audio and image similarity of at least 0.95) and reused while both hashes stay the same. The store and the publisher refuse any file with `.review.` in its name.

## What Meta guarantees about the main grid, and what it does not

The reels are created with `share_to_feed=false`. Meta documents it as: when `false`, the reel can only appear in the Reels tab. The same page warns that neither value determines whether the reel actually appears in the Reels tab, because it may not be eligible or may not be selected. So `false` is a request, not a promise about the profile grid: Instagram decides where a reel is shown, and a reel may still be visible on the profile. After the first publication the owner looks at the profile once and, if it shows in the grid, that is a platform behavior to accept or to handle with the app, not something this code can force.

## AI disclosure

`is_ai_generated=true` is sent on every reel (Meta documents it as an optional self-disclosure parameter, not available for carousel children).

## Escarlet

No Escarlet tool registers a video published outside Escarlet, so the local ledger is the source of truth for reels and Escarlet is not touched.

## Graph version

The publisher uses its own version constant; the read adapter keeps the version it was validated with. Moving the reader is a separate change.

## Environment

`META_PUBLISH_ENABLED` (default off), `SHIFT_REEL_MEDIA_BUCKET` (`<region>/<bucket>`, set by `deploy-reel-media.sh`), `SHIFT_COMMUNITY_MANAGER_ID` (the numeric Telegram id of the Community Manager, who decides on reels and on Community Discovery; see below), `SHIFT_REEL_APPROVAL_DAYS` (default 7), `SHIFT_DATA_DIR` (default `/opt/data/instagram-publish`), `SHIFT_REEL_ALLOWED_DIRS` (extra colon separated directories a reel may live in). Slots must be in the future and before the approval would expire; when a slot passes, the re-proposal is the next Monday, Wednesday or Friday at 16:00 America/Argentina/Cordoba strictly after now + 3 h. The token is the one of the read adapter, installed through the existing SSM mechanism; this change adds no secret and no second mechanism.

### Turning it on (owner or Claudio, after the merge; this change does not do it)

The numbered runbook below is the exact procedure. Nothing in it runs from this repository, from CI or from the agent.

- `bootstrap.sh` copies the plugin to a temporary directory and swaps it into `$HERMES_HOME/plugins/reel-approval` and enables it on every boot; every step warns instead of aborting the boot and a failure leaves the previous plugin. The gateway loads it at start, so it takes effect after the next restart that Claudio already runs for the image rebuild.

## Runbook 1. Enable (after the image rebuild)

Who: the owner or Claudio. Not the agent. Where the values live, from `scripts/bootstrap.sh`: `/opt/data/.env` (0600) is on the persistent data volume; `bootstrap.sh` only touches the keys it is given by Compose (`write_secret` deletes that one `KEY=` line and appends the new one) and never truncates the file, and `update.sh` renders the host's `.env.hermes` from SSM, a different file. So a line added by hand to `/opt/data/.env` survives a reboot and an `update.sh`. `SHIFT_COMMUNITY_MANAGER_ID` comes from SSM (`infra/aws/hermes/README.md`): `bootstrap.sh` copies it to `/opt/data/.env` as it is, so a hand-edited value of that name is replaced by the one in SSM. `META_PUBLISH_ENABLED` uses the same path and is written on every boot, `false` when nobody set it, so a hand-edited value does not survive a deploy. The old name of the id is not in `bootstrap.sh`, `docker-compose.hermes.yml` or SSM: it stays a hand-edited line on the volume.

1. Rebuild and restart the stack the way Claudio already does for the image rebuild (`infra/aws/hermes/update.sh`, which pulls, re-renders `.env.hermes` and restarts the stack). That boot installs the `reel-approval` plugin and enables it. There is no other restart command in this repository docs; Claudio restarts the stack as in the image rebuild.
2. Set the owner's numeric Telegram id (not a secret) as `SHIFT_COMMUNITY_MANAGER_ID` in the local `.env.hermes` and run `infra/aws/hermes/put-secrets.sh --dry-run`, then `put-secrets.sh`. Keep `META_PUBLISH_ENABLED=false` in the same file; anything other than the exact word `true` is off. Do not put a token in that command line or in a chat.
3. Restart the stack again as in step 1 so the gateway loads the plugin with the id (the gateway reads the environment at start).
4. `META_PUBLISH_ENABLED` stays `false` until Runbook 5.
5. The cron takes the flag from `/opt/data/.env`: the Hermes scheduler reads that file again before every run and passes it to the script (verified on the server on 2026-12-25), so no extra restart is needed after the deploy that writes it. A command started by hand with `docker exec` does not receive it.

## Runbook 2. Install the publisher cron (created paused)

Who: the owner or Claudio. The versioned definition is `hermes-bootstrap/cron/shift-reel-publisher.cron.md`; the script it runs is `hermes-bootstrap/scripts/shift-reel-publisher-tick.sh` (installed to `/opt/data/scripts` on boot), which runs `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance` and prints nothing only for a clean tick that waits or says the flag is off. Any non-zero exit of `advance` (including a crash with no output, or a refusal with a reel due) is printed and keeps its exit code.

```
hermes cron create '*/5 * * * *' --name 'Shift reel publisher' --no-agent --script shift-reel-publisher-tick.sh --deliver telegram --paused --paused-reason 'until the first controlled publication (SHI-373)'
hermes cron list
```

- `--no-agent` is the real flag in `hermes cron create --help`: no LLM, no tokens, the script's stdout is delivered verbatim and empty stdout is silent.
- Every 5 minutes is `*/5 * * * *`. `hermes cron create` has no timezone option; the container runs with `TZ=America/Argentina/Cordoba` (`docker-compose.hermes.yml`) and this expression does not depend on the zone.
- `--paused` creates it disabled. It stays paused until Runbook 4. Verify `hermes cron list` shows it paused and note its job id.

## Runbook 3. Verify after the rebuild (no secret is printed by any step)

1. `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py check`. Expected: `"ok": true`, the account is `shiftdesoc`, `missing_scopes` is empty. The five scopes this check requires are `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`, `instagram_manage_messages`; the publisher requires `instagram_basic` and `instagram_content_publish` (`PUBLISH_SCOPES`). The permission is `instagram_content_publish`: this token is a Business Integration System User token on `graph.facebook.com` (Unified Login, `docs/instagram-meta.md`), `debug_token` reports that name, and the five scopes were verified on the server with Claudio on 2026-12-22. `instagram_business_content_publish` belongs to Instagram Login on `graph.instagram.com`, a different token type that this system does not use; do not ask for it and do not rename the check. If `check` shows it missing, this is a BLOCKER: do not go further. The owner regenerates the token with that permission and Claudio reinstalls it through the existing SSM path of `docs/instagram-meta.md`.
2. `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py check`. Expected: JSON with `"ok": true` and no `problems`; exit code 0. Read-only.
3. `python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py list`. Expected: runs without error (an empty list on a clean install).
4. `hermes plugins list`. Expected: `reel-approval` shown as enabled. If it is not: `hermes plugins enable reel-approval` and restart as in Runbook 1.
5. Make a throwaway video under `/opt/data/outputs` (any short mp4, for example `/opt/data/outputs/test-reel-runbook.mp4`) and a caption file `/opt/data/outputs/test-reel-runbook.txt`, then request approval with a test key and a slot in the future (for example one day ahead; the slot must have a zone and be before the approval would expire):
   ```
   python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py request --key runbook-test-1 --video /opt/data/outputs/test-reel-runbook.mp4 --caption-file /opt/data/outputs/test-reel-runbook.txt --title 'Prueba de runbook' --series 'prueba' --duration 15 --slot 2026-12-30T16:00:00-03:00 --qc-ok
   ```
   Expected: the owner gets the Telegram message from the plugin with the video (or the text fallback), the caption, title, series, duration, slot and the three buttons Aprobar, Solicitar cambios, Rechazar. If it does not arrive within a few minutes, check `hermes plugins list` and `SHIFT_COMMUNITY_MANAGER_ID`.
6. Tap **Rechazar**. Expected: the keyboard disappears and the request is cancelled.
7. `python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py list` shows `runbook-test-1` with status `rejected` (the status is the 4th column: `id key version status slot expires_at`). Do NOT tap Aprobar on a test request. If a test request was ever approved by mistake or its status is anything but `rejected`, `superseded`, `expired` or `slot_passed`, it is not safe: stop and ask the owner to reject or retire it before any flag change.
8. With the flag `false`: `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance`. Expected: it prints that `META_PUBLISH_ENABLED is not true` and nothing is sent. Nothing was published: `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py status` lists no `runbook-test-1` published event (it prints `key version last-event` per line).

## Runbook 4. First controlled publication (owner present)

0. Once per server: `infra/aws/hermes/deploy-reel-media.sh --dry-run`, then `infra/aws/hermes/deploy-reel-media.sh` (it creates the private bucket, the permission of the host and the setting) and `infra/aws/hermes/update.sh`. Check: `docker exec -u hermes shift-hermes grep '^SHIFT_REEL_MEDIA_BUCKET=' /opt/data/.env` prints `<region>/<bucket>`.

1. The owner is at the phone, the prerequisites of Runbook 3 are all green, the real reel has passed the quality control and the cron from Runbook 2 is still paused.
   **Gate: no test request may be live.** Run `python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py list` and check every row whose key starts with `runbook-test` (or any other throwaway key): its status (4th column) must be `rejected`, `superseded`, `expired` or `slot_passed`. If one is `pending`, `approved`, `consumed`, `awaiting_changes` or `changes_received`, do not set `META_PUBLISH_ENABLED=true`: reject it from its Telegram message or let it expire, then list again. Only then continue.
2. Request approval for the real reel (`shift-reel-approval.py request ...` as in Runbook 3 step 5, with the real key, video, caption and a slot a few minutes ahead, inside the 2 h window). The owner reads the video and caption in Telegram and taps **Aprobar**.
3. The flag is given to this one process only, on the host, and nothing is written: the file keeps `META_PUBLISH_ENABLED=false` and the cron stays paused.
4. Run once and watch it: `docker exec -u hermes -e HOME=/opt/data -e META_PUBLISH_ENABLED=true shift-hermes python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance`. Before the slot it prints a `wait` state and sends nothing; at the slot it publishes. Note the quota number printed in the ledger/`status` output and the Telegram notice (the quota is read from `content_publishing_limit` before the publication; the exact place the number is printed is to confirm). Only after this manual run works, continue with Runbook 5.
5. Check on the profile: the owner opens @shiftdesoc and looks at the Reels tab and the main grid. The reel is created with `share_to_feed=false`: it should be in the Reels tab, but Meta does not guarantee its absence from the grid (see above). The AI label ("AI info") must be visible, since `is_ai_generated=true` is sent on every reel; whether the label really appears is to confirm. Open the permalink from the Telegram notice.
6. Check the registration for metrics: `python3 /opt/shift-hermes/bootstrap/scripts/shift-social-analytics.py due` lists the new post's windows (the id is the media id). Then, as the daily job does, `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py track` (read-only) and report `registered`, `unmatched`, `not_yet`.
7. `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py status` shows the key ending in `verified` / `registered`.

## Runbook 5. Activate automatic publishing (after a successful Runbook 4)

Two switches, both needed: the flag allows writes to Meta and the cron starts the runs. Every reel still needs its own approval in Telegram.

1. In the local `.env.hermes` set `META_PUBLISH_ENABLED=true`. Run `infra/aws/hermes/put-secrets.sh --dry-run`: the only publisher line must be `would create META_PUBLISH_ENABLED (= true)` or `would update META_PUBLISH_ENABLED (false -> true)`. Then `infra/aws/hermes/put-secrets.sh` and `infra/aws/hermes/update.sh`.
2. Check it: `docker exec -u hermes shift-hermes grep '^META_PUBLISH_ENABLED=' /opt/data/.env` prints `true`.
3. `shift-reel-approval.py list`: the only `approved` rows are reels that must go out (same gate as Runbook 4 step 1).
4. `hermes cron resume <job id>` and `hermes cron list`.

## Runbook 6. Rollback

1. Stop the runs now, with no deploy: `hermes cron pause <job id>` (find the id with `hermes cron list`; to remove it entirely, `hermes cron remove <job id>`). A run already in progress finishes.
2. Take the permission away: `META_PUBLISH_ENABLED=false` in the local `.env.hermes`, then `put-secrets.sh --dry-run`, `put-secrets.sh` and `update.sh` as in Runbook 5. Write `false`: an empty value or a removed line is not uploaded and SSM keeps `true`. The code then sends no POST; a reel already published is still read back and registered.
3. Delete nothing: keep `/opt/data/instagram-publish/ledger.jsonl` and `/opt/data/instagram-publish/approvals.db` as they are. They are the only record of what was sent and approved; `media_publish` is sent at most once per key because of them.
4. Read the state with `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py status` (one line per key and version: key, first 8 characters of the version, last event) and `shift-reel-approval.py list`.
5. `needs_human` means the publisher could not decide what happened (the outcome of `media_publish` is unknown, the permalink could not be read in 48 h, the quota could not be read or is used up, or the ledger is damaged). It never resends. A person looks at Instagram and the ledger. To ask for a new attempt, request approval again with a **new** `--key`; a new approval of identical content under the same key never sends it again. A `failed` reel (definite Meta refusal) needs a new key too.

## What was not verified yet

The real behavior of `share_to_feed=false` on the profile, the real quota number and the real response of `is_ai_generated` need the first controlled publication with the owner present. The tests use a stand-in for Meta; none of them calls it.

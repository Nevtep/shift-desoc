# Instagram reel publishing (SHI-373)

Reels are published to @shiftdesoc by `hermes-bootstrap/scripts/shift-instagram-publish.py`. The read adapter (`shift-instagram-meta.py`) stays read-only and untouched. Nothing is sent unless `META_PUBLISH_ENABLED` is exactly `true`; the default is off.

## The circuit

1. The reel is rendered and passes the quality control.
2. `shift-reel-approval.py request --key <key> --video <mp4> --caption-file <txt> --title ... --series ... --duration <s> --slot <ISO with zone> --qc-ok` stores a request. The Telegram plugin `reel-approval` sends the owner the video, the full caption, title, series, duration, the proposed slot and three buttons: Aprobar, Solicitar cambios, Rechazar.
3. Aprobar authorizes that exact version at that slot. Solicitar cambios asks what to change: the owner's next message is kept with the request version when it is a Telegram reply to the request message, or when it is the only request waiting for changes and it was asked less than 24 h ago (the plugin then answers "Anotado, preparo una nueva versión"). Nothing waits for an LLM: the daily agent runs `shift-reel-approval.py changes` first, which prints the requests in `changes_received` (key, version, the owner's text) as JSON, regenerates the reel and calls `request` again; the new request supersedes the old one. Requests waiting for changes expire after the same 7 days as a pending one. Rechazar cancels and keeps the material and history; nothing is regenerated.
4. At the slot, `shift-instagram-publish.py advance` publishes, inside a grace window (2 h). Before the slot it does nothing; after the window it does not publish and a new slot must be proposed (`shift-reel-approval.py renew --key <key> --slot <ISO>`).
5. After a publication the owner receives the permalink, the state and the distribution check, and the media id is stored in the analytics store for the metrics windows.

## What an approval is bound to

The owner's Telegram id, the publication key, the SHA-256 of the video, the SHA-256 of the caption and the expiry. It is sealed with an HMAC key kept in the data directory. Any change of video or caption invalidates it, and buttons that are expired, used or from an older version do nothing. A request lives 7 days (`SHIFT_REEL_APPROVAL_DAYS`), sends one reminder at 24 hours and expires without ever counting as approval. Waiting is a database row and a one minute timer: no process waits and no LLM tokens are spent.

### The honest limit

The agent and the Telegram gateway run as the same system user, so the approval cannot be made unforgeable against a compromised agent. What it does protect against: mistakes, prompt injection, stale buttons, double taps and any decision that does not come from the owner's Telegram id through the gateway. A separate system user for the publisher would close the gap; it is tracked as an improvement. The first real publication is made with the owner present.

## Gates before any write

`META_PUBLISH_ENABLED=true`, a live approval whose files still hash to what was approved, and the full `check` of the read adapter for @shiftdesoc with the publishing permission. The quota is read from `content_publishing_limit` before every publication, never assumed (Meta's own pages disagree: 50 and 100 per 24 hours).

## Idempotence and recovery

Each external step writes its intent to `ledger.jsonl` (append-only) before it is sent and its result after. `media_publish` is sent **at most once per key, ever**. The approval is consumed before the first external step and checked again (still claimed, inside its expiry and slot window) right before `media_publish`; if it was superseded, renewed, retired or expired in between, nothing is sent. If the response is lost or Meta answers 5xx, the container status and the recent media are polled for 90 s every 10 s: if the media appears it is recorded as published, otherwise the reel goes to `needs_human` with a message and is never sent again (the owner checks Instagram; a new attempt needs a new request with a different `--key`, because a new approval of identical content never sends it again). A definite Meta refusal is recorded as `failed`, also without a resend. The `failed` notice says the same: a new key is required. A restart resumes from the ledger; a half-written last ledger line is ignored when reading, the next record starts on its own line, and a key whose last event cannot be decided is `needs_human`.

**After `media_publish` (permalink and metrics).** `media_publish` returns only an id, so the permalink, Meta's timestamp and `is_shared_to_feed` come from a readback (`GET <media id>`). A reel is finished only when a `verified` event with a permalink exists: until then it stays in the publisher's unfinished list and every `advance` run retries the readback, for up to 48 h (injectable clock); after 48 h it goes to `needs_human` with a Telegram notice and is not registered (no second `media_publish`, ever). The owner gets one notice when the media is published with the permalink still pending (it says only that: published, id, permalink pending) and a second one when it is verified and registered. `notified` and `registered` are logged only once a permalink exists. With `META_PUBLISH_ENABLED` off, a reel that is already published is still read back, registered and noticed (readback and registration are read-only GETs plus a local store write; the 48 h window applies the same); the flag only gates new writes to Meta (container, upload, `media_publish`) and a flag-off run sends no POST. `scheduled_at` is not stored in the analytics post: `try_add` of `shift-social-analytics.py` keeps a fixed set of fields and that script is not changed here. Registration in the analytics store is idempotent (key = media id, with the permalink from Meta, `published_at` from Meta's timestamp and `caption_start` from the caption), so a re-run or a crash between the store write and the ledger line adds nothing twice.

**Crash window around the claim.** The `content` ledger line (what was approved) is written before `consumed`, so a consume always has its content. If an older or damaged ledger has `consumed` without `content`, the publisher rebuilds the row from the approval database; if the database has nothing either, the key ends in `needs_human`. A crash at any ledger append resumes or ends in `needs_human`, and `media_publish` still goes out at most once.

The video is read once into memory, hashed, compared with the approved hash and uploaded from those same bytes (the ledger records the hash of what was sent); a file over 300 MB, a video outside `/opt/data/outputs`, `/opt/data/instagram-publish` or `SHIFT_REEL_ALLOWED_DIRS` (symlinks and `..` resolved), or an upload address that is not `https://rupload.facebook.com` is refused.

Telegram delivery: each outbox item has its own try counter (1, 5, 15 min, at most 5 tries); the video part and the message part are marked sent separately, so a failed message never uploads the video again. A video over Telegram's 50 MB bot limit, or one that keeps failing, degrades to a text message with the key, title, series, slot, the video's path on the server and the same three buttons, plus a notice. When a request is retired the plugin removes the keyboard of its original message.

## What Meta guarantees about the main grid, and what it does not

The reels are created with `share_to_feed=false`. Meta documents it as: when `false`, the reel can only appear in the Reels tab. The same page warns that neither value determines whether the reel actually appears in the Reels tab, because it may not be eligible or may not be selected. So `false` is a request, not a promise about the profile grid: Instagram decides where a reel is shown, and a reel may still be visible on the profile. After the first publication the owner looks at the profile once and, if it shows in the grid, that is a platform behavior to accept or to handle with the app, not something this code can force.

## AI disclosure

`is_ai_generated=true` is sent on every reel (Meta documents it as an optional self-disclosure parameter, not available for carousel children).

## Escarlet

No Escarlet tool registers a video published outside Escarlet, so the local ledger is the source of truth for reels and Escarlet is not touched.

## Graph version

The publisher uses its own version constant; the read adapter keeps the version it was validated with. Moving the reader is a separate change.

## Environment

`META_PUBLISH_ENABLED` (default off), `SHIFT_REEL_APPROVER_ID` (the owner's numeric Telegram id), `SHIFT_REEL_APPROVAL_DAYS` (default 7), `SHIFT_DATA_DIR` (default `/opt/data/instagram-publish`), `SHIFT_REEL_ALLOWED_DIRS` (extra colon separated directories a reel may live in). Slots must be in the future and before the approval would expire; when a slot passes, the re-proposal is the next Monday, Wednesday or Friday at 16:00 America/Argentina/Cordoba strictly after now + 3 h. The token is the one of the read adapter, installed through the existing SSM mechanism; this change adds no secret and no second mechanism.

### Turning it on (owner or Claudio, after the merge; this change does not do it)

- `SHIFT_REEL_APPROVER_ID` is not a secret: add it to `/opt/data/.env` (Hermes loads that file for the gateway and for the scripts). Without it the plugin stays inactive and `advance` refuses.
- `META_PUBLISH_ENABLED=true` goes in the same file only for the first controlled publication, with the owner present, and goes back to `false` afterwards unless the owner decides otherwise.
- The publisher has no cron in this change. After the first controlled publication the owner decides whether to schedule `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance` every few minutes; it is a no-op while the flag is off.
- `bootstrap.sh` copies the plugin to a temporary directory and swaps it into `$HERMES_HOME/plugins/reel-approval` and enables it on every boot; every step warns instead of aborting the boot and a failure leaves the previous plugin. The gateway loads it at start, so it takes effect after the next restart that Claudio already runs for the image rebuild.

## What was not verified yet

Resuming an interrupted upload, the real behavior of `share_to_feed=false` on the profile, the real quota number and the real response of `is_ai_generated` need the first controlled publication with the owner present. The tests use a stand-in for Meta; none of them calls it.

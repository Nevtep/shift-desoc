# Instagram reel publishing (SHI-373)

Reels are published to @shiftdesoc by `hermes-bootstrap/scripts/shift-instagram-publish.py`. The read adapter (`shift-instagram-meta.py`) stays read-only and untouched. Nothing is sent unless `META_PUBLISH_ENABLED` is exactly `true`; the default is off.

## The circuit

1. The reel is rendered and passes the quality control.
2. `shift-reel-approval.py request --key <key> --video <mp4> --caption-file <txt> --title ... --series ... --duration <s> --slot <ISO with zone> --qc-ok` stores a request. The Telegram plugin `reel-approval` sends the owner the video, the full caption, title, series, duration, the proposed slot and three buttons: Aprobar, Solicitar cambios, Rechazar.
3. Aprobar authorizes that exact version at that slot. Solicitar cambios asks what to change and the next version is a new request. Rechazar cancels and keeps the material and history; nothing is regenerated.
4. At the slot, `shift-instagram-publish.py advance` publishes, inside a grace window (2 h). Before the slot it does nothing; after the window it does not publish and a new slot must be proposed (`shift-reel-approval.py renew --key <key> --slot <ISO>`).
5. After a publication the owner receives the permalink, the state and the distribution check, and the media id is stored in the analytics store for the metrics windows.

## What an approval is bound to

The owner's Telegram id, the publication key, the SHA-256 of the video, the SHA-256 of the caption and the expiry. It is sealed with an HMAC key kept in the data directory. Any change of video or caption invalidates it, and buttons that are expired, used or from an older version do nothing. A request lives 7 days (`SHIFT_REEL_APPROVAL_DAYS`), sends one reminder at 24 hours and expires without ever counting as approval. Waiting is a database row and a one minute timer: no process waits and no LLM tokens are spent.

### The honest limit

The agent and the Telegram gateway run as the same system user, so the approval cannot be made unforgeable against a compromised agent. What it does protect against: mistakes, prompt injection, stale buttons, double taps and any decision that does not come from the owner's Telegram id through the gateway. A separate system user for the publisher would close the gap; it is tracked as an improvement. The first real publication is made with the owner present.

## Gates before any write

`META_PUBLISH_ENABLED=true`, a live approval whose files still hash to what was approved, and the full `check` of the read adapter for @shiftdesoc with the publishing permission. The quota is read from `content_publishing_limit` before every publication, never assumed (Meta's own pages disagree: 50 and 100 per 24 hours).

## Idempotence and recovery

Each external step writes its intent to `ledger.jsonl` (append-only) before it is sent and its result after. `media_publish` is sent at most once per key. If the response is lost, the container and the recent media are read to decide; if it cannot be decided the reel goes to `needs_human` and nothing is retried blindly. A restart resumes from the ledger.

## What Meta guarantees about the main grid, and what it does not

The reels are created with `share_to_feed=false`. Meta documents it as: when `false`, the reel can only appear in the Reels tab. The same page warns that neither value determines whether the reel actually appears in the Reels tab, because it may not be eligible or may not be selected. So `false` is a request, not a promise about the profile grid: Instagram decides where a reel is shown, and a reel may still be visible on the profile. After the first publication the owner looks at the profile once and, if it shows in the grid, that is a platform behavior to accept or to handle with the app, not something this code can force.

## AI disclosure

`is_ai_generated=true` is sent on every reel (Meta documents it as an optional self-disclosure parameter, not available for carousel children).

## Escarlet

No Escarlet tool registers a video published outside Escarlet, so the local ledger is the source of truth for reels and Escarlet is not touched.

## Graph version

The publisher uses its own version constant; the read adapter keeps the version it was validated with. Moving the reader is a separate change.

## Environment

`META_PUBLISH_ENABLED` (default off), `SHIFT_REEL_APPROVER_ID` (the owner's numeric Telegram id), `SHIFT_REEL_APPROVAL_DAYS` (default 7), `SHIFT_DATA_DIR` (default `/opt/data/instagram-publish`). The token is the one of the read adapter, installed through the existing SSM mechanism; this change adds no secret and no second mechanism.

### Turning it on (owner or Claudio, after the merge; this change does not do it)

- `SHIFT_REEL_APPROVER_ID` is not a secret: add it to `/opt/data/.env` (Hermes loads that file for the gateway and for the scripts). Without it the plugin stays inactive and `advance` refuses.
- `META_PUBLISH_ENABLED=true` goes in the same file only for the first controlled publication, with the owner present, and goes back to `false` afterwards unless the owner decides otherwise.
- The publisher has no cron in this change. After the first controlled publication the owner decides whether to schedule `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance` every few minutes; it is a no-op while the flag is off.
- `bootstrap.sh` copies the plugin to `$HERMES_HOME/plugins/reel-approval` and enables it on every boot. The gateway loads it at start, so it takes effect after the next restart that Claudio already runs for the image rebuild.

## What was not verified yet

Resuming an interrupted upload, the real behavior of `share_to_feed=false` on the profile, the real quota number and the real response of `is_ai_generated` need the first controlled publication with the owner present. The tests use a stand-in for Meta; none of them calls it.

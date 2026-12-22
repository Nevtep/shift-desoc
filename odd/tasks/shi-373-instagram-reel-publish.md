# SHI-373 Instagram Meta API phase 2: direct reel publishing with duplicate prevention, traceability and recovery

Status: ODD only. No code yet. The owner decides the open questions below before any test is written.

## Objective
Publish one approved reel to @shiftdesoc through the Meta Graph API from a local file, at most once, with every external step recorded before it happens, and a recovery path that never publishes twice. Ships disabled. Nothing is published, scheduled or retried without an explicit approval of that exact reel.

## Problem
Escarlet cannot publish video to Instagram (`autonomous_channel_unsupported`), so reels are approved and then published by hand. Phase 1 (#273) gave a read-only adapter and the token health check. Publishing is the first write to a public account, and `media_publish` is not idempotent: a lost response followed by a blind retry posts the reel twice.

## Documentation checked (2026-12-22, developers.facebook.com, API v27.0 pages)
- Create container: `POST /{ig-user-id}/media` with `media_type=REELS`, `caption`, `share_to_feed`, `thumb_offset`, `is_ai_generated`, `upload_type=resumable` (no `video_url`). The answer is `id` and `uri` (`https://rupload.facebook.com/ig-api-upload/<version>/<container>`).
- Upload: `POST` to that uri with `Authorization: OAuth <token>`, `offset: 0`, `file_size: <bytes>`, the file as the body. Success is `{"success":true}`. Resumable upload is documented for Facebook Login for Business, which is what Unified Login uses.
- Processing is asynchronous: `GET /{container}?fields=status_code` returns `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED` or `PUBLISHED`. Meta recommends once per minute for at most 5 minutes. A container expires after 24 h.
- Publish: `POST /{ig-user-id}/media_publish?creation_id=<container>` returns `id`, and may add `config_issue` (`CAPTION_NOT_ATTACHED`, `USER_TAGGING_FAILURE`). Meta calls both a partial success: the media is published, reconcile, do not retry.
- Limits: 50 published posts per 24 h on the `media_publish` and `content_publishing_limit` pages (the guide page says 100; the contradiction is open), 400 containers per 24 h. Read the real number from `GET /{ig-user-id}/content_publishing_limit?fields=quota_usage,config`.
- Reel file: MP4 or MOV, moov atom first, H.264 or HEVC, closed GOP, 4:2:0, AAC at most 48 kHz mono or stereo, 23 to 60 fps, at most 1920 px wide, 3 s to 15 min, at most 300 MB.
- Caption: at most 2200 characters, 30 hashtags, 20 @ mentions. A mention notifies the user when the reel is published.
- `share_to_feed=false`: the reel can appear only in the Reels tab, but Meta states that neither value guarantees where it appears. `cover_url` needs a public URL; with a local file the cover comes from `thumb_offset` (ms).
- Published reels read back as `media_type=VIDEO`; `media_product_type=REELS` identifies them.

Not verified (needs the first real run): that a second upload to the same container is accepted after an interruption (the pages describe no way to ask how many bytes arrived), the real grid behavior, and the real publishing quota.

## Design
- Module: a new `hermes-bootstrap/scripts/shift-instagram-publish.py`. The phase 1 adapter stays read-only (its S5 test keeps proving that file has no write call). The new module imports `check`, `Meta` redaction and the identity rule from phase 1 and adds nothing it already owns.
- Gate for every command that can write: `META_PUBLISH_ENABLED=true` in the environment, a valid approval for this exact reel (S2), and a `check` that passes with `instagram_basic` and `instagram_content_publish` and the verified `@shiftdesoc` identity (S1b of SHI-372). Any other state exits 1 before any request.
- Transport: GET and POST only, hosts allowlisted to `graph.facebook.com` and `rupload.facebook.com`, no redirects, token in a header, errors redacted (same rules as phase 1). The upload streams the file with `Content-Length`.
- Ledger: append-only JSON lines under `$SHIFT_DATA_DIR/instagram-publish/ledger.jsonl` with a file lock, one writer at a time, `fsync` after each line. Each external step writes an `intent` line first and a `result` line after. State is derived by replaying the ledger, never from a mutable field.
- Idempotency key: `reel:<date>:instagram_reel:<series>`. The first ledger line binds the key to the SHA-256 of the video, the SHA-256 of the caption and the parameters. A second request with the same key and different content is refused (`needs_human`), never published.

## Spec
- S1 Preflight (no write, no network write): local checks of the file against the reel specification with `ffprobe` (container, codecs, fps, width, duration, size, moov first), the caption limits, hashtag and mention counts (a mention must be listed by the owner in the approval), and `content_publishing_limit` read from Meta. Any failure exits 1 naming each cause.
- S2 Approval: publishing requires a record bound to the key, the video SHA-256 and the caption SHA-256, made by the owner, valid for a limited time. A record for another file, another caption or another key does not unlock anything. The mechanism is open question 1.
- S3 Disabled by default: without `META_PUBLISH_ENABLED=true`, `publish` refuses and says so; `preflight` and `status` still work.
- S4 Duplicate prevention: the key is written before the first external step. The ledger decides the next step; the code never calls `media_publish` twice for one key. `publish_requested` without a result is an unknown state and goes through S6, never a retry.
- S5 Traceability: the ledger records the container id, every status poll (time and `status_code`), the upload result, the media id, the permalink, `media_product_type`, `is_shared_to_feed`, `config_issue`, and the quota before and after. Tokens and signed URLs are never written.
- S6 Recovery by step: after a crash or timeout the next `publish` with the same key resumes at the failed step. A finished container is never re-created. `ERROR` or `EXPIRED` stops and reports; it does not create a new container for the owner's reel without a new approval. An ambiguous `media_publish` (timeout, 5xx, lost response) is resolved first by reading the container (`PUBLISHED` means it went out) and the recent media (`GET /{ig-user-id}/media` matching permalink-less fields: `media_product_type=REELS`, timestamp after the intent and the caption), and only a clear "not published" allows one more attempt. If it cannot be decided, the command stops with `needs_human`.
- S7 Read-back: after publishing, read the media and record `media_product_type`, `is_shared_to_feed` and the permalink. A `share_to_feed` that differs from the request, or a `config_issue`, is reported to the owner and never silently accepted or retried.
- S8 Escarlet reconciliation: before publishing, the reel's Escarlet post must not already show Instagram as published; after publishing, the permalink is written back where Escarlet allows it (open question 4). Escarlet keeps carousels and X.
- S9 Real limits of grid control: after the first approved reel, a short document of what `share_to_feed=false` really did, written from the read-back and the owner's screenshot.
- S10 No secret in any output, ledger, error or dry run (same sentinel tests as SHI-372).

## Non-goals
Carousels, X, comment or message replies, scheduling by the agent, trial reels, collaborators, user tags, location, any change to the Facebook links, publishing without a per-reel approval, a cron that publishes.

## Open questions (the owner decides; none is assumed)
1. Approval mechanism. A file the agent could write proves nothing. Option A (recommended): the owner signs `key|video-sha256|caption-sha256|expiry` with an SSH key on their own machine (`ssh-keygen -Y sign`) and the server verifies it against a public `allowed_signers` file with `ssh-keygen -Y verify`; no secret on the server. Option B: the gateway attests that the approval came from the owner's Telegram id in a message that quotes the hashes; simpler, but trusts the agent runtime. Whether `ssh-keygen` exists in the container is not verified yet.
2. AI disclosure: set `is_ai_generated=true` on every reel? The images are generated and the narration is synthetic; recommended yes, but it changes how Instagram labels the post.
3. Publishing quota: trust `content_publishing_limit` (50 per Meta's reference page) over the guide's 100; confirm at the first run.
4. Escarlet: is there a way to record an externally published video (post state or metadata)? If not, the ledger is the only source and Escarlet keeps showing the reel as approved.
5. Graph version: phase 1 pins `v22.0` while the pages show `v27.0`. Align both in one change, after the first `check` works with the real token.

## Tasks
- T1 (S1): `tests/instagram_publish_test.py` red first for preflight, then the local file and caption checks and the quota read.
- T2 (S2, S3): tests for the gate (disabled, no approval, approval for another file or caption, expired approval, failed `check`, wrong identity), then the gate.
- T3 (S4, S5): tests for the ledger (intent before every call, lock, replay, key bound to hashes, same key with different content refused), then the ledger.
- T4 (S6): crash injection at each step with the fake transport (after the intent, after the container, mid upload, after `FINISHED`, after the `media_publish` request, after the response, after the read-back); `ERROR`, `EXPIRED`, 429, 5xx; `media_publish` is called at most once in every case. Then the state machine.
- T5 (S7, S8): read-back, `config_issue`, `share_to_feed` mismatch, Escarlet check.
- T6 (S10): secret sentinels in every path.
- T7: `docs/instagram-publish.md` (what the owner approves, how to read the ledger, how to stop) and the S9 document after the first real reel.

## Checks
`python3 -m unittest hermes-bootstrap/tests/instagram_publish_test.py`; `python3 -m unittest hermes-bootstrap/tests/instagram_meta_test.py` (phase 1 stays read-only); `bash hermes-bootstrap/tests/social-analytics.test.sh`.

## Delivery
Draft PR after the owner closes the open questions, independent audit on the final head, ready for review on the owner's order. The live test happens only when the owner approves a real reel and installs the token. This work does not touch `deploy.sh`, AWS or any running service.

## Log
- 2026-12-22: ODD written from Linear SHI-373 and the Meta pages above. Engram mirror not written yet (owner: do not update Engram for now); it must be created together with the first code commit so file and mirror agree.

Risk: high. First write to a public account; non-idempotent publish call; approval and ledger are the control.

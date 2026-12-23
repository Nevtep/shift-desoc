# SHI-373 Instagram Meta API phase 2: reel publishing with Telegram approval, duplicate prevention, traceability and recovery

## Objective
Close the circuit production, review, approval, publication and verification for reels on @shiftdesoc, with the tools that already exist. A finished reel that passed QC is sent to the owner on Telegram with three buttons. Only a tap of the owner on that exact version authorizes one publication, at most once, recorded step by step. Ships disabled (`META_PUBLISH_ENABLED=false`). Nothing real is published or scheduled by this change.

## Problem
Escarlet cannot publish video to Instagram (`autonomous_channel_unsupported`), so reels were approved and then left for a human. Phase 1 (SHI-372, merged and validated by Claudio against Meta) reads and tracks. Publishing is the first write to a public account and `media_publish` is not idempotent: a lost answer followed by a blind retry posts the reel twice.

## Decisions (owner, 2026-12-22 and 2026-12-23)
1. Approval by Telegram, option B: the owner reviews and approves from the phone. The approval is bound to the owner's Telegram id, the publication key, the SHA-256 of the video, the SHA-256 of the caption and an expiry.
2. Honest limit of B, confirmed by the owner: the agent and the gateway run as the same system user (`hermes`), `ptrace_scope=0`, no other user and no sudo (checked on the server). Anything the gateway can sign or store, the agent can read or write. B therefore defends against mistakes, wrong versions, double taps, stale buttons and prompt injection that never touches the files, and it does NOT defend against a compromised agent. A separate system user for the approval store and the publisher is the fix and is registered as an improvement in Automation; the verifier is an interface so it can change without touching the rest. The first real publication happens only with the owner present and confirming.
3. Validity 7 days (`SHIFT_REEL_APPROVAL_DAYS`), one reminder after 24 h (`SHIFT_REEL_REMINDER_HOURS`), silence is never approval, an expired reel can be asked again without regenerating it, any change of video or caption invalidates the previous approval, used, expired and old-version buttons are dead, requests survive restarts, the wait is asynchronous and persistent (no process waits, no LLM tokens are spent while waiting), pressing a button many times can never publish twice.
4. `is_ai_generated=true` on every reel. If Meta refuses the parameter the publication stops (`needs_human`); it is never retried without the disclosure.
5. Quota read dynamically from `content_publishing_limit` before each container; no number is hard coded.
6. Escarlet: tool schemas checked on 2026-12-23. `content.post.variant.upsert` accepts a `video` variant with a free `body` and `publication.status.get` reads a run or publication, but no tool records an externally published video. The local ledger is the source of truth and prevents duplicates; the confirmation goes to Telegram and the media id to the analytics store. Escarlet keeps showing the reel as approved (registered as an improvement).
7. Graph version: the publisher has its own `META_PUBLISH_GRAPH_VERSION`, default `v27.0` (the latest per Meta's versioning page and the one every publishing example uses). The read adapter keeps `v22.0`, untouched.
8. `share_to_feed=false` on every reel. Per Meta: false means the reel can appear only in the Reels tab, and neither value guarantees where it appears or whether the reel is eligible. Meta does not document the profile grid. So the guarantee is: the request carries false, the answer is read back (`is_shared_to_feed`) and reported to the owner, and the grid behaviour is observed on the first real reel and written down (S13). It is not assumed.
9. Editorial: three reels a week with their own calendar (series Mon/Wed/Fri), content different from the carousels. Existing automatic carousel posts on Instagram and X are not touched. No change to voice models or to the audiovisual pipeline.
10. Limits of this stage: no real publication, no schedule, `META_PUBLISH_ENABLED=false`, no AWS, no secrets, no deploy, no change to Claudio's work, Development Loop paused.

## Documentation checked (2026-12-22 and 2026-12-23, developers.facebook.com)
- Container: `POST /{ig-user-id}/media` with `media_type=REELS`, `upload_type=resumable`, `caption`, `share_to_feed`, `thumb_offset`, `is_ai_generated`. Answer: `id` and `uri` (`https://rupload.facebook.com/ig-api-upload/<version>/<container>`).
- Upload: `POST` to that uri with `Authorization: OAuth <token>`, `offset: 0`, `file_size: <bytes>` and the file as the body. Success `{"success":true}`.
- Processing is asynchronous: `GET /{container}?fields=status_code` gives `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED`, `PUBLISHED`. Meta recommends once a minute for at most 5 minutes. A container expires after 24 h.
- Publish: `POST /{ig-user-id}/media_publish?creation_id=<container>` returns `id`, and possibly `config_issue` (`CAPTION_NOT_ATTACHED`, `USER_TAGGING_FAILURE`), which Meta calls a partial success: reconcile, do not retry.
- Limits: `content_publishing_limit` returns `quota_usage` and `config.quota_total`; the reference page says 50 per 24 h, the guide says 100 (read the live value, S1). 400 containers per 24 h.
- Reel file: MP4 or MOV, moov atom first, H.264 or HEVC, closed GOP, 4:2:0, AAC at most 48 kHz mono or stereo, 23 to 60 fps, at most 1920 px wide, 3 s to 15 min, at most 300 MB. Caption at most 2200 characters, 30 hashtags, 20 mentions.
- A published reel reads back as `media_type=VIDEO`; `media_product_type=REELS` identifies it.
- Telegram: `callback_data` is limited to 64 bytes; the gateway's core `CallbackQueryHandler` is a catch-all, so a plugin handler must be scoped by `pattern` (Hermes `ctx.register_telegram_handler`).

Not verified (needs the first real run): that `is_ai_generated` is accepted for Unified Login tokens (the page lists it for Facebook Login and Instagram Login), that an interrupted upload can be repeated on the same container, the real quota, and the grid behaviour.

## Design
- `hermes-bootstrap/scripts/shift-reel-approval.py`: the approval store (SQLite, WAL) and the callback logic. Pure functions over a clock and a store; no network.
- `hermes-bootstrap/scripts/shift-instagram-publish.py`: preflight, gate, ledger, state machine, Meta calls (GET and POST only, hosts allowlisted to `graph.facebook.com` and `rupload.facebook.com`, no redirects, token in a header, redacted errors). It reuses the identity and credential rules of the read adapter and adds no write to that file (its read-only test keeps proving it).
- `hermes-bootstrap/plugins/reel-approval/`: a Hermes plugin that registers the Telegram handler (pattern `^rv:`), an observer of the owner's text and a ticker. It only calls the store; it holds no policy. `scripts/bootstrap.sh` is modified to install it (temp dir, swap, every step guarded so the boot never aborts); no change to Hermes core or to `managed-keys.yaml`.
- Request message: video (a Telegram video, playable), caption in full, title, series, duration, proposed date and time, three buttons (`✅ Aprobar`, `✏️ Solicitar cambios`, `❌ Rechazar`). Buttons carry `rv:<a|c|r>:<request id>:<nonce>` (under 64 bytes).
- Approval record: a row sealed with HMAC-SHA256 over request id, key, video sha, caption sha, approver id, chat id, slot, expiry, decision, decision time, Telegram update id and nonce. The sealing key is a 0600 file created on first use. The publisher verifies the seal, the hashes of the files on disk now, the expiry and the slot. A row edited to `approved` without the key fails verification.
- Gate for every command that writes to Meta: `META_PUBLISH_ENABLED=true`, a valid sealed approval for this exact version, and a read adapter `check` that passes with `instagram_basic` and `instagram_content_publish` and the verified `@shiftdesoc` identity.
- Ledger: append-only JSON lines under `$SHIFT_DATA_DIR/instagram-publish/ledger.jsonl`, one exclusive lock held during a whole advance, `fsync` after each line. An `intent` line is written before every external step and a `result` line after. State is replayed from the ledger.
- Idempotency key `reel:<yyyy-mm-dd>:instagram_reel:<series>`: the first line binds it to both hashes and the parameters; the same key with other content is refused.

## Spec
- S1 Preflight (no Meta write): `ffprobe` checks of the file against the reel specification, caption limits (length, hashtags, mentions), and the live `content_publishing_limit`. Any failure names each cause and exits 1.
- S2 Approval request: created only for a finished reel with a passing QC record; persisted before sending; sent to `SHIFT_REEL_APPROVER_ID` (the owner's Telegram id); delivery is retried from an outbox until Telegram accepts it.
- S3 Approve: the sealed row is created only if the request is pending, not expired, the nonce matches, the user is the approver and the chat is the approver's chat, and the proposed slot is still in the future; if the slot passed, nothing is authorized and a new proposal with a new slot and new buttons is sent.
- S4 Request changes: asks what to change, keeps the context, stores the text with the request version (only a reply to the request message, or the single request waiting and asked within 24 h), the plugin confirms only then, `shift-reel-approval.py changes` hands it to the daily agent as JSON (no LLM wait), awaiting and received requests expire like pending ones, and the new version supersedes the old request (old buttons dead). Reject is terminal, keeps material and history, and never regenerates.
- S5 Validity and reminders: 7 days, one reminder at 24 h with the same buttons, none after a decision, expiry removes the buttons and says so, `renew` asks again for the same content without regenerating.
- S6 Invalidation: a different video or caption hash, a superseded version, an expired, used or decided request, a different user or chat: every button of those answers "no longer valid" and changes nothing.
- S7 Persistence: the store survives restarts, updates and session changes; waiting is a row and a timer, not a process; the ticker spends no LLM tokens.
- S8 No duplicates: one transaction moves `pending` to `approved` (compare and set); the publisher moves `approved` to `consumed` under the ledger lock; the ledger decides the next step; `media_publish` is sent at most once per key, ever (no retry constant exists); an unknown outcome is watched for 90 s (container status and recent media, every 10 s) and otherwise ends in `needs_human`, never resent. The approval is consumed before the first external step that matters and required again (`commit`: still claimed, inside expiry and slot window) right before `media_publish`; the video is read once and the same bytes are hashed, compared and uploaded.
- S9 Disabled by default: without `META_PUBLISH_ENABLED=true` publishing refuses and says so; `preflight`, `status` and the approval flow still work.
- S10 Traceability: the ledger records the approval id, container id, upload result, every poll (time and status), quota before and after, media id, permalink, `media_product_type`, `is_shared_to_feed`, `config_issue`. No token or signed URL is written.
- S11 Recovery by step: after a crash the next advance resumes at the failed step; a finished container is never re-created; `ERROR` or `EXPIRED` stops and reports; a refused `is_ai_generated` stops.
- S12 Read-back and confirmation: after publishing, read the media and send the owner a short Telegram message with permalink, status, whether Meta reports the reel as shared to the feed or not, and the media id; register the id in the analytics store so `track` follows its metrics.
- S13 Grid limits document: after the first real reel, `docs/instagram-publish.md` states what `share_to_feed=false` really did.
- S14 No secret in any output, ledger, error or database row (sentinel tests).

## Non-goals
Carousels, X, comment or message replies, trial reels, collaborators, tags, location, any change to the read adapter, to Escarlet, to the voice models or the render pipeline, to AWS or secrets, an autonomous cron that publishes.

## Tasks (strict TDD, red first)
- T1 (S2 to S7): `tests/reel_approval_test.py`: send, approve, reject, request changes, new version supersedes, expiry, reminder once, renew, hash change invalidates, wrong user, wrong chat, stale and used buttons, forged row without the key, restart (a new store on the same file), double tap and concurrent taps. Then `shift-reel-approval.py`.
- T2 (S1, S9): `tests/reel_publish_test.py` preflight and gate. Then the gate.
- T3 (S8, S10, S11): ledger and crash injection at each step with a fake transport (after intent, after container, mid upload, after FINISHED, after the publish request, after the answer, after read-back), `ERROR`, `EXPIRED`, 429, 5xx, partial success, refused `is_ai_generated`; `media_publish` is sent at most once in every case, including a 5xx and a crash before the answer. Then the state machine.
- T4 (S12): confirmation text, analytics registration, read-back mismatch reported.
- T5 (S2, S3): the plugin with a fake PTB: pattern scoped to `rv:`, callbacks reach the store, outbox delivery and ticker.
- T6 (S14): sentinels over every path.
- T7: `docs/instagram-publish.md` (what the owner approves, the honest limit, how to read the ledger, how to stop, S13 to fill after the first real reel) and `scripts/shift-reels-inventory.py` (read only inventory of pending reels).

## Checks
`python3 -m unittest hermes-bootstrap/tests/reel_approval_test.py hermes-bootstrap/tests/reel_publish_test.py hermes-bootstrap/tests/instagram_meta_test.py`; `bash hermes-bootstrap/tests/social-analytics.test.sh`.

## Delivery
PR against `main`, independent audit on the final head, ready for review on the owner's order, then the owner merges; a first controlled publication only with the owner's explicit authorization and presence. No `deploy.sh`, no AWS, no restart of services by this work.

## Improvements registered in Automation (not part of this PR)
1. A separate system user for the approval store and the publisher, so B becomes unforgeable by the agent (infra, Claudio).
2. A way to record an externally published video in Escarlet.
3. Align the read adapter's Graph version with the publisher once the owner decides.

## Log
- 2026-12-22: first ODD, five open questions.
- 2026-12-23: owner decisions applied; server check of the approval limit; Escarlet schemas checked; Meta pages re-read (`is_ai_generated`, `share_to_feed`, versioning). Engram mirror to be created with the first code commit.
- 2026-12-23: independent audit of f751a750 and fixes (strict TDD, red then green per item). Blocking: (1) `media_publish` could be sent twice after a timeout or 5xx (`MAX_PUBLISH_ATTEMPTS=2`): removed; at most once per key, an unknown outcome is watched 90 s every 10 s and then `needs_human`; (2) `consume()` returning False was ignored: the approval is consumed first and `commit` re-checks it and the window right before `media_publish`; (3) TOCTOU between hashing and upload: one read, same bytes hashed, compared and uploaded, 300 MB cap, ledger records the sent hash. Medium: M1 crash after `consumed` resumes from the ledger and one row's exception no longer aborts the loop; M2 partial last ledger line tolerated; M3 seal key written atomically (temp 0600, fsync, link), under 32 bytes refused; M4 changes handoff (`changes` CLI, reply or single-request capture, confirmation, expiry); M5 delivery backoff 1/5/15 min max 5, video and message marked separately, text fallback; M6 slot validation and Mon/Wed/Fri 16:00 Córdoba re-proposal; M7 bootstrap plugin install guarded (`reel-approval-wiring.test.sh`). Low: https-only upload address, allowed video directories, off-loop hashing in callbacks (`asyncio.to_thread`), keyboard edited away on retirement, `seen_updates` pruned at 30 days and recorded only after authorization. Decision recorded: a definite Meta refusal of `media_publish` is `failed` without resend; the owner re-requests approval.
- 2026-12-23: final audit, two Medium and one Low fixed (strict TDD, red then green). (A) a failed readback after `media_publish` left the reel unregistered with a false notice and `notified` closing it: now it stays unfinished until a `verified` event with a permalink, the readback is retried on later `advance` runs for 48 h then `needs_human` with a notice, one honest notice (published, permalink pending) and a second only when verified, `registered`/`notified` only with a permalink, idempotent registration by media id (permalink, Meta timestamp, caption_start). (B) `content` is written before `consumed`, and `unfinished()` rebuilds a row from the database when the ledger has `consumed` without `content` (`needs_human` when the database has nothing); crash-at-each-append test. Low: skill wording (`shift-reels-publishing`, `shift-reels-series`) now points to `shift-reel-approval.py` and `shift-instagram-publish.py`, contract test extended; the `failed` notice asks for a new key, not a new approval.

Risk: high. First write to a public account; non-idempotent publish call; the approval store and the ledger are the controls.

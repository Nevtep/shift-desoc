# SHI-363 Mycelia voice: identity C on ZONOS3, provider and installer

## Objective
One vocal identity (C) for every channel on ZONOS3-Mini, with swappable providers, independent profiles, persistent assets, rollback and Piper as the Telegram fallback.

## Problem
Piper is the only production voice and it is not Mycelia's. Earlier samples changed speaker between sentences (separate inference, no persistent speaker). The owner chose identity C: Telegram C-Z3, reels C-Z4 (alternative C-Z5), after listening to the round-3 samples.

## Scope
Provider, oral adaptation, profiles, resident server lifecycle, installer, managed `tts.provider`, backup and restore, rollback, docs.

## Non-goals
Reel narration pipeline (SHI-365, separate PR). Regenerating the identity. New benchmarks. Qwen3 as a service. Reference-audio conditioning (not evaluated).

## Spec
- S1 Profiles `telegram_conversational` (C-Z3) and `reels_narrative` (C-Z4, alt C-Z5) are independent and keep the exact measured controls, `language=es`, seed 7, embedding mode.
- S2 Whole text is one inference. A second concurrent synthesis waits.
- S3 Telegram falls back to Piper and logs the incident; reels never substitute the voice (error to the caller).
- S4 Oral adaptation: no Markdown, URL, code, path, hash or issue id read literally; numbers, dates, times, units and abbreviations spelled; the written reply is untouched.
- S5 The server starts on demand, stops when idle or over the memory cap.
- S6 The installer is idempotent, never fails a boot, verifies the manifest and never overwrites a live identity.
- S7 Rollback to Piper in one command and in one managed key.
- S8 ZONOS3 has its own pronunciation dictionary; Piper's is unchanged.

## Tasks
- T1 oral adapter and tests (S4, S8). T2 provider, profiles, lock, timings and tests (S1-S3). T3 watchdog (S5). T4 installer, rollback and say script (S6, S7). T5 managed config and bootstrap hook (S7). T6 docs and backups.

## Checks
`python3 -m unittest hermes-bootstrap/tests/voice_oral_test.py hermes-bootstrap/tests/mycelia_voice_test.py`; `bash hermes-bootstrap/tests/mycelia-voice-setup.test.sh`; `bash hermes-bootstrap/tests/voice-piper.test.sh`; `bash hermes-bootstrap/tests/voice-compose.test.sh`.

## Open questions
None blocking. Whether the gateway can send the text before the audio (the base adapter plays TTS before text) is tracked as a follow-up; it is a Hermes behaviour, not repo code.

## Log
- 2026-12-21 T1-T6 done test-first. 41 Python tests, 8 installer tests, Piper suites unchanged. E2E on the real server: cold 29.6 s (includes server start), warm 17 s of speech in 21 s, 1.7 s reply in 2.4 s, RSS 1.9 GB, concurrent requests serialised, fallback to Piper verified with incident line. STT of the warm sample read the text correctly except "CI" ("centésimo primero"), fixed with the ZONOS3 dictionary.
- Not done: gateway text-before-audio ordering.

- 2026-12-21 owner decision: Telegram stays ZONOS3 C-Z3 with Piper fallback; reels are narrated by Qwen3 narrative-D (SHI-367). The `reels_*` profiles in `voice/mycelia-voice.json` are kept as recorded history of the ZONOS3 reel experiments and are not used by any channel.
- 2026-12-21 independent audit: the Hermes timeout (120 s) was shorter than the worst case, so Piper could be skipped. The say script now gives the voice an 85 s budget (`timeout`), uses a private error file, and Hermes allows 180 s (budget plus Piper's 90 s). Restore now verifies identity.tgz and zonos3-runtime.tgz against SHA256SUMS before extracting and refuses without it. `voice-piper.test.sh` now uses a private TMPDIR.

Risk: Medium. Changes `tts.provider` in managed config and adds a boot hook; both fail soft to Piper.

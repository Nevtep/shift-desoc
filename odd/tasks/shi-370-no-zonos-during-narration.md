# SHI-370 Telegram voice never starts ZONOS3 while a reel narration holds the memory

## Objective
No OOM risk when a Telegram reply needs a voice while a reel is being narrated (owner request 2026-12-21).

## Problem
The Qwen3 narrator (about 12.4 GB peak, 3.8 GB of memory left at the minimum measured) stops ZONOS3 before it starts. Nothing stopped the Telegram voice from starting ZONOS3 again (about 2 GB) if a reply arrived during the narration.

## Spec
- S1: `start_server` raises `VoiceError` without launching anything while the narrator lock (`voices/state/qwen-narrator.lock`) is held.
- S2: Telegram then answers with Piper and logs the incident (the existing fallback path), so the reply never goes without audio.
- S3: with no narration the server starts as before; an already healthy server is never touched.

## Tasks
- T1 (S1 to S3): four tests first in `mycelia_voice_test.py` (`NarrationExclusionTest`), then `NARRATOR_LOCK`, `narration_running` and the guard in `shift-mycelia-voice.py`.

## Non-goals
No change to the voices, their parameters, budgets or the narrator itself (it already waits for a running Telegram synthesis before stopping ZONOS3).

## Checks
`python3 -m unittest hermes-bootstrap/tests/mycelia_voice_test.py` and the voice shell tests.

## Log
- Red first (4 errors), green after the guard: 23 tests in `mycelia_voice_test.py`.
- The two sides of the exclusion: the narrator waits for a running Telegram synthesis and stops ZONOS3; the Telegram voice refuses to start ZONOS3 while a narration runs.

Risk: medium. It touches the voice provider's start path, and it fails toward Piper, the existing fallback; Telegram behaviour is unchanged when no narration is running.

# SHI-402 — Mycelia Soul: Gemini TTS integration and Taller de tres preview

Linear: SHI-402 (Automation). Branch: `feat/SHI-402/mycelia-soul-gemini-tts`. Infrastructure and the key path are Claudio's (#290, merged): `docs/gemini-tts-config.md`.

## Objective
Mycelia Soul is the definitive voice. Gemini (`gemini-3.8-flash-tts`) becomes the reels provider and the target provider for Telegram, with the same voice id on both channels, without removing Qwen3, ZONOS3 or Piper (transition and rollback).

## Problem
Reels were narrated only by Qwen3 (profile narrative-D) and Telegram only by ZONOS3 with a Piper fallback. The quality gate assumed Qwen3. A narration produced by hand in Gemini AI Studio could not enter the pipeline with honest provenance.

## Scope
- Adapter for the Gemini Interactions API (v1beta), standard library only.
- Reels: a delivered WAV is used byte for byte; with `MYCELIA_REELS_TTS_PROVIDER=gemini` the narration is synthesised.
- Telegram: with `MYCELIA_TELEGRAM_TTS_PROVIDER=gemini` the `mycelia-voice` command answers with Gemini and falls back to Piper.
- Quality gate by provider: provenance, identity, duration.
- Direction document: `docs/mycelia-soul-direction.md`.

## Non-goals
Activating Gemini in production, changing infrastructure, secrets or the publisher, replacing the approval of the current Taller de tres, a second voice for Telegram, a Gemini transcription step.

## Spec
- S1. A delivered WAV is copied unchanged; the source file is never modified; any failure is `needs_human` and leaves no `narration.wav`.
- S2. Provenance is real and complete: provider `gemini`, profile `mycelia-soul`, origin `ai_studio_manual` or `api`, model `gemini-3.8-flash-tts`, voice label, sha256 of the exact file. It is never recorded as narrative-D.
- S3. The voice receives the script with inline tags; subtitles, transcript check and caption receive the clean text.
- S4. The adapter parses `/opt/data/.env.gemini-tts` as plain `KEY=value` (no quotes, no shell). A missing file, key or voice id is a synthesis error of that channel. The key travels only in `x-goog-api-key`, never in a URL, argument, log, result or error.
- S5. Request follows the documented shape: `input[].content[]` text with a `speech_metadata` annotation for `style`, `response_format` audio WAV 24 kHz, `generation_config.structured_speech_config[].voice`, `store=false`.
- S6. Transient errors (429, 5xx, timeouts) are retried at most twice with 1 s and 2 s back-off, once in Telegram; permanent errors (4xx) are not.
- S7. Selector values other than the two documented ones fall back to the current provider. Reels never use the Telegram selector and the reverse.
- S8. Telegram with Gemini: the oral adaptation still applies, ZONOS never starts, a failure falls back to Piper and is logged as `provider=gemini` without the key.
- S9. The quality gate keeps its Qwen3 rules and adds Gemini rules; a reel lasts 40 to 60 s and its video is the audio, its lead and tail (1.3 s) and the closing with the logo (`logoSec`, 2.8 s by default).
- S10. Individual approval and idempotency of reels are untouched.

## Tasks
- T1 (S1, S2, S3, S9): `narration.narrate_wav`, `gemini_provenance`, `clean_text`, `reel_qc.check_provenance_for`, `check_identity_gemini`, `check_duration`; `make_reel --narration-wav --voice-origin`. Commit `21abd572`.
- T2 (S4, S5, S6, S7): `reels/scripts/gemini_tts.py`; `narration.narrate_gemini`; `make_reel` selects it by `MYCELIA_REELS_TTS_PROVIDER`. Commit `45380ce5`.
- T3 (S4): data paths declared in `reels_env.py`. Commit `761f1e20`.
- T4 (S8): `shift-mycelia-voice.py` `gemini_synth` and `synthesize(gemini=)`.
- T5: direction document. Commit `761f1e20`.
- T6: Taller de tres preview with the delivered WAV (separate from the PR; see Log).
- T7: measurement plan below, run after activation by the owner.

## Measurement plan (T7)
`gemini_tts.synthesize` returns `latency_s`, `attempts`, `chars` and Google's `usage`, never the text. The numbers are recorded per channel in `/opt/data/voices/state/` by the caller once Gemini is selected. Nothing was measured against the real API: no key is loaded, and Gemini is not active.
- Latency: p50 and p95 per channel. Telegram must fit in the command's time budget (85 s with the Piper fallback inside Hermes' own timeout).
- Worst case: Telegram makes two attempts of 25 s with a 1 s pause, so Gemini takes at most about 51 s of the 85 s budget of the command and Piper still answers. Reels keep three attempts of 90 s. Adjust 25 s from the measured p95.
- Quota and consumption: tokens by modality from `usage`; the quota is read in Google AI Studio, not guessed.
- Recovery: the retry count, the share of Piper fallbacks, and the incident log lines `provider=gemini`.
- Decision rule for Telegram: stay on ZONOS3 until a week of measured latency and consumption is reviewed by the owner.

## Checks
```
python3 -W error::ResourceWarning -m unittest hermes-bootstrap/tests/reels_soul_test.py hermes-bootstrap/tests/gemini_tts_test.py hermes-bootstrap/tests/mycelia_voice_test.py hermes-bootstrap/tests/reels_env_test.py hermes-bootstrap/tests/reels_qc_test.py hermes-bootstrap/tests/reels_narration_test.py
bash hermes-bootstrap/tests/mycelia-voice-say.test.sh
bash hermes-bootstrap/tests/gemini-tts-wiring.test.sh
```

## Open questions
- Whether the `voice_...` id returned by Voice design needs `language` in each call (the adapter sends `es`). To confirm in the first live call.
- The Telegram voice-note limit of 40 s was set for ZONOS; Gemini has no known limit, so the rule stays.

## Log
- 2026-12-24. Official docs read: `gemini-3.8-flash-tts` is served by the Interactions API (`POST /v1beta/interactions`), not `generateContent`; the SDK default API version `v1` returns 404, so `v1beta` is pinned in the URL. Google advises against long style blocks: the persona belongs in Voice design.
- 2026-12-24. The delivered WAV is 24 kHz mono PCM, 52.25 s; the local recogniser matches the script except small recognition errors.
- 2026-12-24. T1 to T3 committed with tests written first (red before green). Risk: medium (quality gate and voice command); nothing is activated.
- 2026-12-24. Independent audit of a816a38e: mergeable, 0 Blocking, 2 Medium (test gaps on the retry set, the back-off and the reels selector), closed with 3 tests; 13 mutations, 10 caught before and the 3 survivors now caught.
- 2026-12-24. The Taller de tres preview is blocked until Claudio prepares the isolated runtime (`reels_env.py sync` is refused by the owner gate; evidence in SHI-403). The original reel and its approval are untouched.
- 2026-12-24. Pre-deploy check of `ba86b2c3`, four defects, nothing deployed. (a) The installed voice script looked for the adapter in `/opt/data/reels`, which does not exist: every voice note would fall to Piper, also with ZONOS3 selected. (b) The duration check ignored the closing with the logo: the Taller de tres preview (56.4 s for 52.25 s of audio) was refused with every other check green. (c) `reels_env.py` named the key file, so the owner gate of SHI-403 asked for every reel tool, while `gemini_tts.py`, which opens it, ran free; the paths moved to `gemini_tts.py` and the gate rules did not change. (d) Three attempts of 90 s did not fit in the Telegram budget. Each has a test seen RED first. Risk: item 2 (what the owner gate asks for).
- 2026-12-24. Independent audit of `23c0529e`: PASS. Added from it: the selectors no longer depend on the other lines of `/opt/data/.env` (a list with commas made both silently keep the current provider), two test gaps, and one wrong sentence in the docs. Backlog, same on `main`: the gate does not see a module imported with `python3 -c`.

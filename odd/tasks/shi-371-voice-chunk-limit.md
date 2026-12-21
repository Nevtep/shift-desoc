# SHI-371 Telegram voice: split long replies into chunks that fit the ZONOS3 and Piper budgets

## Objective
A long Telegram reply must never end without audio because one chunk outlasted the voice budget.

## Problem
Controlled deployment of 2026-12-21: with `tts.provider: mycelia-voice`, two long replies failed (exit 124; `voice timed out after 85 s`, then Piper stopped at 60 s). Hermes splits text into chunks of at most `max_text_length` characters; a command provider defaults to 5000, so one chunk needed more than 200 s. The provider was rolled back to `piper-es`.

## Measured on this host (4 ARM cores)
- ZONOS3 (Telegram profile): 240 characters in 27 s (12 s of it the server start), 960 characters in 64 s.
- Piper: 240 characters in 13 s, 960 in 41 s, 2160 killed at 60 s.

## Spec
- S1: `mycelia-voice` declares `max_text_length: 900`, so a chunk takes about 60 s at worst, inside the 85 s voice budget.
- S2: `piper-es` declares the same limit, so the Piper fallback reads a chunk in about 40 s, inside its 60 s budget.
- S3: a shell test pins both values; Hermes resolves the same cap from the managed file.

## Tasks
- T1 (S1 to S3): checks first in `voice-piper.test.sh` (4 red), then the two keys in `managed-keys.yaml`.

## Non-goals
No change to the voices, the budgets (85 s, 60 s) or the Hermes timeouts (180 s, 90 s).

## Checks
`voice-piper`, `mycelia-voice-say`, `mycelia-voice-setup`, `voice-compose` shell tests; Hermes `_resolve_max_text_length` returns 900 for both providers.

## Log
- Red first (4 checks), green after the change.
- Re-activation: `tts.provider` goes back to `mycelia-voice` only after this is merged and a long reply is tested.

Risk: medium. It changes how long replies are chunked for every voice reply; shorter chunks mean more audio messages for a very long reply, never a lost one.

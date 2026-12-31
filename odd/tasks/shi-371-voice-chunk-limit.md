# SHI-371 Telegram voice: split long replies into chunks that fit the ZONOS3 and Piper budgets

## Objective
A long Telegram reply must never end without audio because one chunk outlasted the voice budget.

## Problem
Controlled deployment of 2026-12-21: with `tts.provider: mycelia-voice`, two long replies failed (exit 124; `voice timed out after 85 s`, then Piper stopped at 60 s). Hermes splits text into chunks of at most `max_text_length` characters; a command provider defaults to 5000, so one chunk needed more than 200 s. The provider was rolled back to `piper-es`.

## Measured on this host (4 ARM cores)
- ZONOS3 (Telegram profile): 240 characters in 27 s (12 s of it the server start), 960 characters in 64 s.
- Piper: 240 characters in 13 s, 960 in 41 s, 2160 killed at 60 s.

## Spec
- S1: `mycelia-voice` declares `max_text_length: 600`: about 40 s warm and 52 s cold, and about 80 s even with 30 percent load and a 1.3x oral expansion, inside the 85 s voice budget.
- S2: `piper-es` declares `max_text_length: 900`, so the Piper fallback reads a chunk in about 38 s, inside its 60 s budget.
- S3: a shell test pins a ceiling per provider (600 and 900); Hermes resolves the same cap from the managed file.

## Tasks
- T1 (S1 to S3): checks first in `voice-piper.test.sh` (4 red), then the two keys in `managed-keys.yaml`.

## Chunking facts (read from Hermes, audit of the PR)
- Chunks are cut at sentence marks and packed greedily; a chunk never exceeds the cap. Timeouts apply per chunk, in sequence, and one failed chunk fails the whole reply. Hermes may pack several chunks into one audio file.
- A reply of N chunks takes about N times 40 s warm: a long reply is slow, not lost. Whether the gateway has its own limit on the whole call was not checked.
- Oral adaptation runs after the chunking, so digits and abbreviations can double the text ZONOS3 receives (then Piper answers); Piper receives the raw chunk.

## Limits of the evidence
- 600 is safe because of the Piper fallback, not because ZONOS3 always finishes. With a 2x oral expansion a 600 character chunk becomes 1200 characters for ZONOS3 (about 82 s warm, 94 s cold by the fitted rate, an inference and not a measurement), over its 85 s budget; the script then answers with Piper, which reads the raw 600 character chunk in about 26 s. A reply still ends with audio.
- The gateway may limit a whole multi-chunk call; that was not checked.

## Non-goals
No change to the voices, the budgets (85 s, 60 s) or the Hermes timeouts (180 s, 90 s).

## Checks
`voice-piper`, `mycelia-voice-say`, `mycelia-voice-setup`, `voice-compose` shell tests; Hermes `_resolve_max_text_length` returns 600 for `mycelia-voice` and 900 for `piper-es`.

## Log
- Red first (4 checks), green after the change. The audit measured the margin at 900 as too thin for ZONOS3 (cold start 12 s, load, oral expansion up to 2x): lowered to 600 with a red check first.
- Re-activation: `tts.provider` goes back to `mycelia-voice` only after this is merged and a long reply is tested.

Risk: medium. It changes how long replies are chunked for every voice reply; shorter chunks mean a slower, longer reply; in the cases measured it still ends with audio.

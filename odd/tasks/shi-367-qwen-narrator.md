# SHI-367 Reels: Qwen3 narrator narrative-D (approved sample D), isolated on-demand runner and international Spanish

## Objective
Narrate reels with the voice the owner approved (sample D: Qwen3-TTS, identity C, configuration C-Q2), reproducibly, without
making Hermes depend on a 12 GB model. Make international Spanish the language of every public text.

## Problem
Reels used ZONOS3 C-Z4 (warm variant). The owner listened to five samples on the exact script of the approved reel and chose D.
Qwen3 needs about 12 GB and 306 s per reel, so it cannot be resident. Carlos asked for one Spanish for all of Latin America and Spain.

## Scope
- `voice/narrator-D.json`: id, version, model, reference (sha256), seed, temperature, top_p, language, line format, approved sample hashes, environment, runner limits.
- `reels/scripts/generate_d.py`: the method of sample D (one clone prompt, one inference, one sentence per line, no post processing).
- `reels/scripts/qwen_narrator.py`: isolated on-demand runner.
- `narration.py` expects provider `qwen3` and profile `narrative-D`. Any other provider is `needs_human`.
- `make_reel.py` refuses voseo and regionalisms in every narration, story or not.
- Content skills (in #254) declare the language rule; a contract test fails on voseo or local words.

## Non-goals
- No change to Telegram (ZONOS3 C-Z3, Piper fallback). No change to speed, pitch or pauses of any audio. No new voices or comparisons.
- Experimental variants need their own id and the owner's approval before they replace `narrative-D`.

## Spec
- S1 The configuration of D is versioned and verifiable: reference and reference-text hashes, approved sample hash, seed 7, temperature 0.7, subtalker 0.7, top_p 0.95, language Spanish, float32 cpu.
- S2 The text goes in as one sentence per line (an ellipsis stays inside its sentence), in one inference. The lines of sample D are reproduced exactly.
- S3 One narration at a time (file lock). ZONOS3 is stopped first. The process runs at low priority, pinned to CPUs 0-2, with a timeout, a memory watchdog (13 GB, 700 MB free) and refuses to start under 7000 MB available.
- S4 Weights load from the local snapshot, never from the network.
- S5 Any failure raises, the reel is `needs_human`, nothing is rendered with another voice. The process group is killed and the lock released in every case.
- S6 Narration is international Spanish with tuteo: the validator rejects voseo and regionalisms.
- S7 Content skills and the reels cron prompt carry the rule; the approved creative direction is recorded in `shift-reels-series`.

## Tasks
- T1 (S1, S2) configuration and line format, tests first.
- T2 (S3, S4, S5) runner with lock, limits, local model, tests with fake commands.
- T3 (S5) `narration.py` provider switch and its tests.
- T4 (S6) language validator, tests first.
- T5 (S7) skills, contract test and cron prompt (in #254).
- T6 real run: reel regenerated with D under monitored load.

## Checks
`python3 -m unittest hermes-bootstrap/tests/reels_qwen_narrator_test.py hermes-bootstrap/tests/reels_narration_test.py hermes-bootstrap/tests/reels_make_test.py hermes-bootstrap/tests/reels_story_test.py hermes-bootstrap/tests/reels_logo_test.py hermes-bootstrap/tests/mycelia_voice_test.py`
`python3 hermes-bootstrap/reels/scripts/qwen_narrator.py check` (hashes of the reference and the approved sample)

## Recovery and rollback
Assets outside git: `/opt/data/voices/mycelia/v3/narrative-D/` (approved sample, script, parameters, original generator, MANIFEST.sha256, read only). Reference `v1/qwen/ref/C-s11.wav`.
Rollback: revert this PR (reels return to the ZONOS3 path of #259/#260). Nothing resident to stop: the process exists only while a reel is narrated.

## Log
- 2026-12-21 owner chose D. Real run: reel "Vecinos que florecen" regenerated, voice 37.0 s, generation about 5 min, Qwen3 peak 11.8 GB, available memory never below 3.8 GB, Hermes 743 to 882 MB, command latency median 17 ms (max 44 ms), load 3.0 of 4 CPUs. Model released afterwards (no process left, 12.6 GB free).
- First attempt failed on purpose-built safety: offline mode blocked a Hugging Face lookup, the reel was `needs_human` with no other voice. Fixed with the local snapshot path (S4).

- 2026-12-21 owner approval of the voice is definitive and independent of the script (recorded in `narrator-D.json` under `approval`); this resolves the open question about the tuteo script. The closing music was cut dead from 38.4 s (the side-chain branch ended early because the voice was padded after loudnorm); fixed by padding before loudnorm, with a test that reproduces it. Added `reel_qc.py` (seven checks) wired into `make_reel.py --narrate`, with tests.

Risk: medium. Runs a heavy model on the host that runs Hermes; contained by lock, pinning, priority, timeout and watchdog, and proven with one real run. No contracts, authority wiring or treasury touched.

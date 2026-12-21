# SHI-368 Reels quality gate requires Qwen3 and narrative-D; Piper fallback gets its own timeout

## Objective
Two findings from the final audit of the reels stack, fixed before the new Telegram voice is activated (owner decision 2026-12-21).

## Spec
- S1: `reel_qc.check_provenance` passes only when the narration state has `status == ok`, `provider == qwen3` and `profile == narrative-D`. A missing, null or different profile fails.
- S2: `narration.py` records `profile` (the approved `PROFILE`) in the narration state, so S1 can be satisfied by a real reel.
- S3: `shift-piper-say.sh` runs the synthesis under `timeout --kill-after=5` with a default budget of 60 s (`SHIFT_PIPER_BUDGET_S`), so a hung Piper is stopped.
- S4: voice budget (85 s + 5) plus Piper budget (60 s + 5) leave at least 20 s inside the Hermes TTS timeout (180 s): 155 s used, 25 s of margin. A test fails if any of the three numbers drifts.

## Tasks
- T1 (S1, S2): tests first in `reels_qc_test.py` and `reels_narration_test.py`, then `reel_qc.py` and `narration.py`.
- T2 (S3, S4): tests first in `voice-piper.test.sh` (a hung Piper stub, the default budget, the margin), then `shift-piper-say.sh`; comments in `shift-mycelia-voice-say.sh` and `managed-keys.yaml`.

## Non-goals
No change to the approved voice, its parameters, Telegram's profile or the Hermes timeout (180 s).

## Checks
`bash hermes-bootstrap/tests/voice-piper.test.sh`, `mycelia-voice-say`, `mycelia-voice-setup`, `voice-compose`, and the reels Python suites (167 tests).

## Log
- Red first: 3 shell checks, 1 error and 1 failure in Python. Green after the change: all of the above pass.
- Reels rendered before this change (for example the approved r2 render) carry no `profile` in their narration state; their stored `qc.json` is not regenerated.

Risk: medium. It touches the voice fallback path and the quality gate, and both fail closed: a missing profile fails the reel and a hung Piper is killed with the Mycelia voice budget unchanged.

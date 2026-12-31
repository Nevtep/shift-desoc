# SHI-365 Reels: narration with the Mycelia voice

## Objective
Narrated reels: one continuous voice (identity C, C-Z4), scenes and subtitles that follow the real audio, music ducked under the voice, quality control, and `needs_human` when the voice fails.

## Problem
The reels engine renders silent video plus music. Narration needs the voice, timing from the audio, subtitles and a mix. The engine lived only on the volume (`/opt/data/shift-reels`), outside git.

## Scope
Version the engine as it runs today (first commit, unchanged). Add narration, timing, subtitles, mix, validation, QC.

## Non-goals
Publishing narrated reels (needs the owner's approval of the test reel; Meta integration is SHI-364). Changing Carlos's visual rules. Changing the music source.

## Depends on
SHI-363 (voice provider). The branch is based on it; merge SHI-363 first.

## Spec
- S1 One synthesis for the whole narration with the `reels_narrative` profile; no other provider is accepted.
- S2 Scene durations come from the audio length, weighted by text; a narration too short or too long is rejected.
- S3 Subtitles are text only (no bars or lines), inside the margins, hidden on the logo screen, no long dashes.
- S4 Music is ducked under the voice with side-chain compression; voice and music are loudness-normalised.
- S5 Any voice failure, wrong provider or failed audio check writes `needs_human` and stops before rendering.
- S6 The spec validator requires one narration line per step, no long dashes and no voseo.
- S7 Existing silent reels keep rendering the same way.

## Tasks
T1 version the engine. T2 `narration.py` (timing, srt, mix, QC, narrate). T3 spec types, subtitle component, Reel wiring. T4 `make_reel.py --narrate`. T5 test reel.

## Checks
`python3 -m unittest hermes-bootstrap/tests/reels_narration_test.py hermes-bootstrap/tests/reels_make_test.py`; `python3 hermes-bootstrap/reels/scripts/make_reel.py <spec> --validate-only`; one full narrated render.

## Log
- T1-T4 test-first: 32 tests. The three example specs still validate.
- T5 in progress.
- 2026-12-21 superseded by SHI-367: reels are narrated by Qwen3 narrative-D (approved sample D) instead of ZONOS3 C-Z4. The pipeline described here (one continuous voice, timings from the real audio, ducking, needs_human) is unchanged; only the voice provider moved.

Risk: Medium. Changes the render pipeline used by the reels cron; silent reels are unchanged and narration is opt-in with `--narrate`.

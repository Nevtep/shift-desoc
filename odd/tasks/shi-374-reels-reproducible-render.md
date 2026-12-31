# SHI-374 Reels: remove the manual render dependencies and verify reproducibility from a clean install

## Objective
A reel is produced by `make_reel.py <spec>` after `reels_env.py sync` and `reels_env.py prepare`. Everything the render needs outside git is declared in one module and checked with an exact fix for each missing item.

## Problem (read from the code and the 2026-12-21 production)
- Absolute data paths were spread over five scripts: browser (`/opt/hermes/.playwright`), output (`/opt/data/outputs/reels`), faster-whisper (`/opt/data/lazy-packages`), ECAPA (`/opt/data/cache/voice-lab/mycelia`), and the narrator configuration only worked from the repo or with a hand-set `SHIFT_NARRATOR_CONFIG`.
- The runtime copy in `/opt/data/shift-reels` was filled by hand: it lacks the official logo, `narration.py`, `reel_qc.py`, `qwen_narrator.py`, `logo_check.py` and `generate_d.py`, and its `make_reel.py` differs from the repo.
- Nothing told a clean install what it lacks; the cron prompt and the skill did not mention any preparation.

## Scope
- S1 (inventory, measured): ffmpeg 7, ffprobe, node 22, `node_modules` (`npm ci`, Remotion 4.0.350), Playwright headless shell, licensed tracks `track-a.mp3` and `track-b.mp3` (not in git), the official logo, faster-whisper `small`, the ECAPA environment, and the narrator assets (Qwen3 environment, weights, reference voice, approved sample).
- S2: `reels/scripts/reels_env.py` declares every external location (`SHIFT_DATA_DIR`, `SHIFT_PLAYWRIGHT_DIR`), with `prepare` (exit 1 and `fix:` per missing item) and `sync` (code, brand and voice configuration replaced and stale code files removed; `examples/` merged, never emptied; specs, music, calendar, `node_modules`, `public/reels` and state kept). `make_reel.py`, `narration.py` and `reel_qc.py` import it.
- S3: `tests/reels_env_test.py`: no script except `reels_env.py` (and the Escarlet client, which runs in the Hermes venv) names `/opt/data`, `/opt/hermes`, a scratch directory, `/tmp` or `/home`; the narrator configuration stays inside declared data roots; an empty install reports every missing item with its fix; a complete one passes; a synced runtime finds the narrator configuration with no environment variable.
- S4: the skill `shift-reels-publishing` starts the pipeline with `sync` and `prepare`; a failed `prepare` is `needs_human` with its output. The cron prompt already points to that skill (`following skill shift-reels-series, with the technical steps of shift-reels-publishing`), so it needs no other command. The prompt text itself lives only in the Hermes cron store, not in git (verified by search); it is not versioned by this change.

## Non-goals
Voice, music, visual style, logo and quality controls are unchanged. `deploy.sh` and the image are not touched. The live runtime `/opt/data/shift-reels` is not synced by this PR; that is an operational step after merge.

## Tasks
- T1 (S3): `tests/reels_env_test.py` first (9 of 13 red on main).
- T2 (S2): `reels_env.py` and the three importers.
- T3 (S4): skill step 0, README, `docs/reels-narrator.md`.
- T4 (S3): the narrator configuration travels with the code (`<reels>/voice`); red first, found by the clean-room run.

## Checks
`python3 -m unittest hermes-bootstrap/tests/reels_env_test.py reels_make_test.py reels_narration_test.py reels_qc_test.py reels_qwen_narrator_test.py reels_logo_test.py reels_story_test.py`; `content-skills-contract`, `skill-governance-contract`, `skill-persist`. Clean room: files exported from the working tree to an empty directory, `sync` into an empty runtime, `prepare`, `qwen_narrator.py check` without `SHIFT_NARRATOR_CONFIG`, `make_reel.py --validate-only`.

## Open questions
1. After merge: sync `/opt/data/shift-reels` (adds the missing logo and scripts)? It replaces the hand-copied scripts there.
2. Version the reel cron prompt in git (today only in `jobs.json`)? Not done: it would add a second source of truth next to the cron store.
3. The music tracks and the ECAPA and faster-whisper installs stay manual by licence or size; `prepare` names them and the fix. A scripted install is a separate change.

## Log
- 2026-12-21, audit 1 of 98cd1f5d: not mergeable. `sync` would have deleted the backgrounds the runtime keeps in `examples/`, and the browser glob dropped the `linux64` layout the old code accepted. Fixed red first (6 of 7 new checks red): `examples/` is merged, one `find_browsers` serves the render and the check, the skill writes specs to `specs/<slug>/`, the check rejects an empty track and an override that is not a file, the README states what `SHIFT_DATA_DIR` moves. Known limits kept: the path lint is a line regex (a tripwire, not a guard against deliberate bypass); `prepare` reads `tracks.json` from the checkout; `prepare` always checks `<data>/shift-reels`.
- 2026-12-21: inventory from the code, `prepare` on the live server: 9 of 10 ready, logo missing in the runtime copy. Clean room from the working tree: sync and `prepare` on an empty data dir list 5 missing items with fixes; the narrator check passes only after T4 (found red). The only validation errors left in the production spec are the illustrations not generated yet.

Risk: medium. The render and the cron depend on these paths; behavior is identical when the declared defaults hold (unit suites for the render are green), and `prepare` fails closed with `needs_human`.

# SHI-366 Reels v2: official logo ending, warmer narration and narrative visual design

## Objective
Fix what the owner found reviewing the first narrated test reel (2026-12-21): the reel ended without the official Shift logo, the voice was too fast and read, and the picture was text heavy and copied a carousel.

## Problem
- The ending used a PNG card and, on the first test reel, no logo showed: the mix cut the video to the voice, and the check I reported was made on a file that had already lost the ending.
- The reels voice ran at 3.02 words per second with short pauses.
- Scenes carried titles, cards and lists on top of faint backgrounds.
- The test spec reproduced an existing carousel.

## Scope
Logo: vendored official SVGs, a 2.5 to 3 s ending, a check on the rendered video. Voice: a warmer and slower reels profile. Design: story mode. Editorial: own scripts only. Skill: narration and story design in `shift-reels-series` (PR #254).

## Non-goals
Telegram voice (C-Z3), the voice identity, publishing, Meta, the old carousel format (kept as it is), Qwen3 on the render path.

## Spec
- S1 `public/brand` holds `imagotipo-h.svg`, `imagotipo h b.svg` and `isotipo b.svg` byte for byte from `apps/marketing/public`, with sha256 and source commit in `SOURCE.json`. Rendering downloads nothing.
- S2 The end card shows `imagotipo-h.svg` on cream #F6F0E1, centred, soft fade in, for 2.5 to 3 s (default 2.8). The spec validator rejects other values. The music fades out over the closing.
- S3 `logo_check.py` compares the last frames with the official raster at 0.15, 0.5 and 0.9 s before the end (a logo that vanishes in the last 0.15 s still passes). Missing, off centre or only flashing logo gives `needs_human`; the final file is renamed `reel.mp4.rejected` and no CMS package is built. The report goes to `logo_check.json` and the manifest. The logo is never redrawn or generated.
- S4 `reels_narrative` is C-Z4 with `delivery.tempo` -0.8, `delivery.conversational` 1.6, `mood.valence` 1.4: 12 percent slower (2.67 against 3.02 words per second) with longer pauses (8.0 s against 5.1 s) and similarity to the reference C of 0.78. Only controls the engine exposes, `language` es, reference C preserved. The approved C-Z4 stays as `reels_c_z4_reference`. Telegram is untouched.
- S5 The video follows the narration; the audio is never stretched or accelerated.
- S6 Story mode (`story: true`): one full bleed illustration per scene, soft camera and parallax, organic crossfades, subtitles by meaning unit in the plain sky, no cards, titles or lists. 2 to 7 scenes plus intro and outro.
- S7 `origin: original` is required: a story never repeats a carousel. A hook longer than 16 words is warned about.
- S8 The old card format still validates and renders; its closing now uses the official SVG for 2.8 s (was the PNG for 3.5 s). The three original series and their calendar are unchanged; the skills carry the story rules.

## Tasks
- T1 Vendor the logos with hashes (S1). T2 `logo_check.py`, end card, closing length, music fade (S2, S3).
- T3 Round 4 pacing lab and the `reels_narrative` profile (S4, S5). T4 Story validation, composition and subtitles (S6, S7).
- T5 Original story, six illustrations, narrated test render (all). T6 Skill update in PR #254 (S8).

## Checks
`python3 -m unittest hermes-bootstrap/tests/reels_logo_test.py hermes-bootstrap/tests/reels_story_test.py hermes-bootstrap/tests/reels_narration_test.py hermes-bootstrap/tests/reels_make_test.py hermes-bootstrap/tests/mycelia_voice_test.py`

## Open questions
- Qwen3 for narrative: C-Q2 (similarity 0.95) was not run on this script. It needs about 12 GB and 8 times real time; an isolated scheduled run is possible if the owner finds the ZONOS3 narration insufficient.
- The vendored logos are copies; if the marketing site changes them, `SOURCE.json` shows the commit to refresh from.

## Log
- Pacing lab (round 4): 9 variants, text coverage 0.96 to 0.99, tempo -0.8 measured at -12 percent.
- First test reel v1 had no logo at the end; the new check scores it -0.05. The v2 reel scores 0.998.
- Subtitles moved from the bottom to the plain sky after the first render covered the characters.
- 2026-12-21 superseded by SHI-367: S4 (`reels_narrative` C-Z4 warm) is replaced by Qwen3 narrative-D, and Qwen3 is now on the render path as an isolated on-demand process. Logo, story mode and subtitles are unchanged.

Risk: medium. It changes the reels engine and one voice profile; no contract, treasury, authority or indexer surface. Publishing is untouched and still needs the owner.

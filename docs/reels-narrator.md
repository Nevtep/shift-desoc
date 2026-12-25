# Reel narrator (Qwen3, narrative-D)

> Rollback reference only. Mycelia Soul on Gemini is the active voice for reels and Telegram: the artistic direction is `docs/mycelia-soul-direction.md`. Qwen3 narrative-D stays installed for technical rollback.

Reels are narrated with the voice the owner approved on 2026-12-21: Qwen3-TTS, identity C, configuration `narrative-D` v1
(`hermes-bootstrap/voice/narrator-D.json`). Telegram keeps ZONOS3 C-Z3 with Piper as fallback (SHI-363); both share identity C.

## Approval (2026-12-21)
The owner approved the voice definitively for reels: identity C, Qwen3-TTS, configuration `narrative-D` v1 (sample D, C-Q2).
The approval covers the identity, engine, configuration and narrative style, **independently of the script**: a new script in
international Spanish needs no new approval of the voice. It does not allow emotional adjustments, speed changes, new profiles or
engine substitutions; those need the owner's approval and a new id. Telegram keeps ZONOS3 C-Z3 with Piper as fallback: two
implementations of one identity, and approving D changes nothing there.

## Reproduce the voice
`python3 hermes-bootstrap/reels/scripts/qwen_narrator.py check` verifies the reference, its text and the approved sample by sha256.
A narration is produced by `make_reel.py --narrate` (or `qwen_narrator.py`) with the exact parameters of `voice/narrator-D.json`:
seed 7, temperature 0.7, subtalker temperature 0.7, top_p 0.95, language Spanish, float32 on CPU, one sentence per line, a single
inference, no post-processing. `/opt/data/voices/mycelia/v3/narrative-D/` keeps the approved sample, its script, the parameters and
the original generator with `MANIFEST.sha256`. The same script gives the same audio only up to the model's own non-determinism,
so identity (not byte equality) is what the quality gate measures.

## How it runs
`reels/scripts/qwen_narrator.py` starts one process per narration and nothing stays resident. It takes a file lock (one narration at
a time), stops the ZONOS3 server first (waiting for a Telegram synthesis in progress), runs at low priority on CPUs 0-2, and is killed on
timeout (900 s) or if it passes 13 GB or leaves less than 700 MB free. It refuses to start below 7000 MB available.
Any failure is `needs_human`; no other voice is ever used. Speed, pitch and pauses are never changed: the video follows the narration.

Measured on the host (4 ARM CPUs, 15 GB): 37 s of audio in about 5 min, peak 11.8 GB, Hermes unaffected (743 to 882 MB, commands answer in 17 ms).

## What a clean install needs (not in git)
| Asset | Location |
|---|---|
| Python environment with torch 2.16, transformers 4.57.3, qwen-tts 0.1.1 | `/opt/data/cache/voice-lab/tts-compare/qwen/.venv` |
| Model weights `Qwen/Qwen3-TTS-12Hz-1.7B-Base` (about 12 GB cache, loaded offline from the snapshot) | `/opt/data/cache/voice-lab/hf` |
| Reference voice and its text | `/opt/data/voices/mycelia/v1/qwen/ref/C-s11.wav`, `/opt/data/voices/mycelia/v3/narrative-D/config_REF_TEXT.py` |
| Approved sample, script, parameters, original generator | `/opt/data/voices/mycelia/v3/narrative-D/` (read only, `MANIFEST.sha256`) |

`reels_env.py prepare` lists these together with the rest of the render (ffmpeg, node, browser, music, logo, faster-whisper, ECAPA) and the fix for each.

If any of them is missing the narrator raises and the reel is `needs_human`. Check without loading a model:
`python3 hermes-bootstrap/reels/scripts/qwen_narrator.py check` (verifies the reference, its text and the approved sample by sha256).

## Rules
- The active configuration changes only with a new id and the owner's approval; an experiment never replaces `narrative-D`.
- Narration text is international Spanish with tuteo; `make_reel.py` rejects voseo and regionalisms.
- Rollback: revert the SHI-367 PR. The assets above are never deleted by this code.

## Quality gate (`reels/scripts/reel_qc.py`)
`make_reel.py --narrate` runs it on every narrated reel; a failure leaves `reel.mp4.rejected`, `qc.json` and `needs_human`.
| Check | What it verifies |
|---|---|
| provenance | the narration is `ok` and its provider is `qwen3`; no other voice, ever |
| language | international Spanish with tuteo (no voseo, no regionalisms) |
| transcript | a control transcription (local faster-whisper) matches the script, at most 10 percent of words differ |
| identity | ECAPA similarity to the reference is at least 0.85 (narrative-D measures 0.92 to 0.95) |
| subtitles | every sentence has a cue, cues follow the audio within 0.5 to 0.8 s, none overlaps, lines of at most 42 characters |
| mix | audio present, not clipped, no silence of 0.5 s or more, and a real fade-out at the end (no abrupt cut) |
| logo | the official Shift logo closes the reel (`logo_check.py`) |

A green report is not approval: `human_review_required` is always true. The metrics do not replace the human evaluation of naturalness,
intention and emotion; the owner listens before anything is published.

## Quality reference
`vecinos-que-florecen` (voice D, 41.2 s) is the approved reference for narrative, visual and sound quality: voice D, hand-made
illustrations, cinematic hopeful music that ducks under the voice and fades out with the closing logo. It is a reference, not a
template: new reels tell their own stories. The approved render and its inputs are kept in `/opt/data/outputs/reels/vecinos-que-florecen-voz-d-r2/`
(narration, timings, subtitles, `qc.json`).

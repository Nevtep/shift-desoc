# Reel narrator (Qwen3, narrative-D)

Reels are narrated with the voice the owner approved on 2026-12-21: Qwen3-TTS, identity C, configuration `narrative-D` v1
(`hermes-bootstrap/voice/narrator-D.json`). Telegram keeps ZONOS3 C-Z3 with Piper as fallback (SHI-363); both share identity C.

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

If any of them is missing the narrator raises and the reel is `needs_human`. Check without loading a model:
`python3 hermes-bootstrap/reels/scripts/qwen_narrator.py check` (verifies the reference, its text and the approved sample by sha256).

## Rules
- The active configuration changes only with a new id and the owner's approval; an experiment never replaces `narrative-D`.
- Narration text is international Spanish with tuteo; `make_reel.py` rejects voseo and regionalisms.
- Rollback: revert the SHI-367 PR. The assets above are never deleted by this code.

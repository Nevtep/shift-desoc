# Mycelia voice

> Rollback reference only. Mycelia Soul on Gemini is the active voice for reels and Telegram: the artistic direction is `docs/mycelia-soul-direction.md`. ZONOS3 with Piper and Qwen3 stay installed for technical rollback.

One vocal identity for every channel: **identity C**, cloned from the Qwen3-TTS VoiceDesign master WAV and synthesized by **ZONOS3-Mini** (`language=es`, speaker embedding mode, seed 7). Decision of the owner after listening to the round-3 samples.

| Profile | Sample | Use | On failure |
|---|---|---|---|
| `telegram_conversational` | C-Z3 | Telegram replies, oral adaptation of the text | Piper, incident logged |
| `reels_narrative` | C-Z4 (alternative C-Z5, `--alternative`). Historical: reels now use Qwen3 narrative-D (SHI-367) | Not used by any channel; kept as the record of the ZONOS3 experiments | Error. The reel goes to `needs_human`; the voice is never replaced |

Qwen3 is only the master reference (`v1/qwen/ref/C-s11.wav`, sha256 `5b5f143f...d95e`) and a future alternative. It is not installed as a service (12 GB of RAM).

## Files

- Code (this repo): `hermes-bootstrap/scripts/shift-mycelia-voice.py` (provider), `shift-voice-oral.py` (written to spoken text), `shift-mycelia-voice-say.sh` (Hermes command provider, falls back to Piper), `shift-mycelia-voice-setup.sh` (installer), `shift-mycelia-voice-rollback.sh`, `shift-mycelia-voice-dictionary.tsv`, `hermes-bootstrap/voice/mycelia-voice.json` (profiles).
- Identity assets (not in git, on the persistent volume): `/opt/data/voices/mycelia/{v1,v2}` with `MANIFEST.sha256`. `v1` is the first round and the Qwen3 references; `v2` has the ZONOS3 embedding (`zonos-conditioning/C`) and round 3. Nothing in them is ever overwritten.
- Runtime (not in git): `/opt/data/voices/zonos3` (1.2 GB: `zonos3-server`, ggml libraries, 4 GGUF files).
- Backups: `/opt/data/backups/mycelia-voice/{identity.tgz,zonos3-runtime.tgz,SHA256SUMS,PINS.txt}`. `PINS.txt` has the ZONOS3 git commit, the Hugging Face revision, the ggml and text-normalizer commits and the sha256 of each GGUF.
- Licenses: ZONOS3 code MIT, weights Apache 2.0, ECAPA (used to measure identity) Apache 2.0.

## How a reply becomes audio (Telegram)

1. Hermes writes the text reply and calls `tts.providers.mycelia-voice` (`shift-mycelia-voice-say.sh {input_path} {output_path}`).
2. `shift-voice-oral.py` makes the text speakable: no Markdown, URLs, code, paths or hashes read out; numbers, dates, times, units and abbreviations spelled; parentheses become pauses; then the ZONOS3 dictionary is applied. The written reply is untouched.
3. One synthesis at a time (file lock). The whole text goes in one inference. The server starts on first use (about 12 s) and stops itself after 15 minutes idle or if it passes 3000 MB of RSS (`watchdog`).
4. Any failure writes a line to `/opt/data/voices/state/incidents.log` and Piper answers.

Measured on this server (4 ARM cores, no GPU), model resident: 17 s of speech in 21 s, a one-line reply (1.7 s of audio) in 2.4 s. First call after idle adds the server start. Streaming gives a first chunk in under 1 s, but Telegram voice notes need the whole file, so it is not used.

## Operate

- Health: `python3 /opt/data/scripts/shift-mycelia-voice.py health`
- Stop and free memory: `... stop`
- Test a profile: `... synth reels_narrative in.txt out.wav --timings out.json`
- Incidents: `/opt/data/voices/state/incidents.log`

## Rollback

`bash /opt/data/scripts/shift-mycelia-voice-rollback.sh` sets `tts.provider` back to `piper-es` in the live config (keeps a `.pre-mycelia-rollback` copy) and stops the server. To make it permanent in the repo, set `tts.provider: piper-es` in `hermes-bootstrap/managed-keys.yaml`; Piper (`piper-es`) stays declared and installed.

## Restore after a rebuild

`bootstrap.sh` runs `shift-mycelia-voice-setup.sh` on every boot. It refreshes scripts and profiles, and restores the identity and runtime from the tarballs only when they are missing, verifying `MANIFEST.sha256`. A live identity is never overwritten; a mismatch only warns. It exits 0 always, so voice never blocks a boot.

## Limits

- Embedding mode only. Reference-audio conditioning (`speaker_reference_codes`) was not evaluated: the 4 GB code encoder took about 36 minutes per reference.
- Identity similarity against the master (ECAPA cosine): C-Z3 0.75, C-Z4 0.84 (Qwen3 control 0.92 and 0.95). Measured, not a naturalness score.

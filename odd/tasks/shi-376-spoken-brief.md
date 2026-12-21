# SHI-376 Telegram voice: spoken brief separate from the written reply

## Objective
A Telegram reply has two products: the written report, as long as it needs to be, and a short conversational brief written to be heard. A voice note never exceeds 40 s.

## Problem
Owner report of 2026-12-21: a diagnostic became a 9 min 51 s voice note. With voice mode `all`, the gateway strips the Markdown of the whole written reply and gives it to `text_to_speech_tool`, which splits it into chunks (600 characters for `mycelia-voice`) and joins the audio. Read from Hermes: `_should_send_voice_reply` returns False when the agent already called `text_to_speech` in the turn, so a brief sent through that tool replaces the full read.

## Spec
- S1: the SOUL managed rules and the `mycelia-concierge` skill state the rule: separate brief of 35 to 65 words (10 to 25 s), never over 40 s, one voice note per complete reply, sent with `text_to_speech`; no audio for notifications, background work, receipts, partial instructions or routine progress; long reading only when asked; no Markdown, tables, paths, URLs, hashes, logs, code or needless ids; dates, numbers and acronyms said aloud; results, decisions and next steps first; no repetition of earlier replies; voseo with the owner.
- S2: `shift-voice-brief.py check FILE` exits 1 for a URL, path, hash (hex of 7 to 40 characters with a digit and a letter), Markdown, table or list, and for more than 108 words (40 s at 2.7 words per second); over 65 words it only advises. Plain numbers, dates and words made only of letters pass.
- S3: `shift-voice-brief.py guard FILE OUT`, called by both TTS wrappers before synthesis with the output path Hermes gives them. A reply is identified by that path without the `.chunkNNN` and the extension (Hermes names every chunk `<base>.chunkNNN.<ext>` and gives each reply a new base), never by elapsed time. The chunks of one reply share one budget of 108 words however long each synthesis takes; the chunk that crosses it, and every later chunk of that reply, exits 3, and because Hermes fails the whole call the reply gets no audio at all. Two separate replies are independent even when they arrive seconds apart, and a retry with a shorter text (new base) is voiced. Without an output path the text alone must fit. The Mycelia wrapper logs `provider=brief` in `incidents.log` and exits 3 without Piper; the written reply is unaffected. A broken or missing guard never silences the voice (only exit 3 refuses) and is cut at 3 s. `SHIFT_VOICE_GUARDED` stops the Piper fallback counting the same text twice. State older than one hour is forgotten.
- S4: `shift-voice-brief.py long-read on|off|status` is a token that expires after 15 minutes; with it active the guard lets everything through. It is the owner's explicit request, never automatic.
- S5: the voice setup installs the guard next to the wrappers.
- S6 (technical tests, apart from the short-note policy): long text, several chunks, numbers and abbreviations, no cut chunks, recovery and latency, run with the long-reading token on, recorded in the Log.

## Tasks
- T1 (S2 to S4): `tests/voice-brief.test.sh` first (21 red on main), then the checker and guard.
- T2 (S3): wrappers call the guard.
- T3 (S1): SOUL managed rules and concierge skill.
- T4 (S5): installer.
- T5 (S6): technical tests after the merge and the install, on this host.

## Limits
- The rule depends on the agent writing the brief; the guard is the backstop, not the author. A reply that the gateway reads in full (the agent did not call `text_to_speech`) is refused by the guard with no audio instead of a 10 minute note.
- Words are counted per chunk after Hermes splits and before oral adaptation; adaptation can expand digits, so the real duration can be longer than the estimate.

- `check` is advisory for the agent; the guard counts words and does not run it, so a brief with a URL still gets audio. The HASH rule flags a 7 to 40 character hex word that has a digit and a letter; it misses a `0x` id and an id split by spaces. The PATH rule misses a plain relative path such as `src/app`. `long-read on` is a file the agent could write itself; only the rule keeps it explicit.
- When the agent calls `text_to_speech` itself and the guard refuses, the tool returns an error to the agent, which may retry with a shorter text (that works) or tell the owner; on the automatic gateway path the owner sees only the written reply.

## Non-goals
No change to the voice identity, models, the chunk caps of SHI-371 or the timeouts.

## Checks
`voice-brief`, `mycelia-voice-say`, `voice-piper`, `mycelia-voice-setup`, `voice-compose`, `soul-managed-rules` and `skill-governance-contract` shell tests.

## Log
- First audit (HEAD e3b9b6b1): not mergeable. A window by elapsed time refused a second short reply within 90 s and kept refusing a shorter retry; a chunk slower than 90 s opened a fresh budget and let a long reply through. Fixed by identifying the reply by its output base, tests red first (7 failing) and green after. The SOUL block now carries the rest of S1.
- Red first: 20 failing checks; green after T1 to T3. Two regressions found by the older suites and fixed: a guard that failed for any non-zero code silenced Piper (only 3 refuses now), and an unbounded guard broke the Piper kill-grace test (3 s limit).

Risk: medium. It changes the audio path of every Telegram reply; the worst case is a reply without audio and with its written text, never a lost text.

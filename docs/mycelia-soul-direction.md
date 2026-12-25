# Mycelia Soul: voice direction (SHI-402)

The single source of the artistic direction of Mycelia's voice. Skills point here; they do not copy it.

Mycelia Soul is the definitive vocal identity for Telegram and reels. Gemini (`gemini-3.8-flash-tts`) is the active provider of both channels, with the same voice id. Each channel reads its own selector; if a selector is missing the code falls back to the previous provider, which is the rollback path. Qwen3 (reels, narrative-D) and ZONOS3 with Piper (Telegram) stay installed for technical rollback only: `docs/gemini-tts-config.md` says how to switch a channel back. Nothing in this direction depends on them.

## Three layers of the voice, and the synthesis

Decided by the owner on 2026-12-25 after listening to four candidate styles with the same Voice ID (SHI-413). The editorial voice of Mycelia Soul is closed: it is recognised by its timbre and by one base style that every reel shares.

| Layer | What it is | Where it lives | Changes when |
|---|---|---|---|
| 1. Identity | The voice: Mycelia Soul | `GEMINI_TTS_VOICE_ID` in the Gemini env file (same id for both channels; its value is never recorded) | Never per story. Redesigned only in Gemini Voice design |
| 2. Base narrative style | Naturalness, cadence, accent, closeness, rhythm and narrative personality, identical for every reel | `hermes-bootstrap/voice/mycelia-soul-style-v1.txt`, loaded by `reels/scripts/soul_style.py` | Only as a new version (`mycelia-soul-style-v2`), by the owner's decision, never per episode |
| 3. Emotional direction | A short optional line per episode and inline expression tags, each justified | `voice_style` and `tag_notes` in the spec | Per story |
| Synthesis | The API call | `reels/scripts/gemini_tts.py` | Only when Google's API changes |

The style sent to Gemini is the base text, and the emotional direction after it as its own paragraph when there is one. The base is never altered, shortened or reinterpreted by the agent. The text is pinned by its sha256 in `tests/soul_style_test.py`: editing the file without a new version fails the tests.

The emotional direction carries emotion only: what the story feels like and where it turns (curiosity, complicity, surprise, worry, hope). It is refused before any API call when it is longer than 240 characters or when it asks for speed, pace, rhythm, pauses, silence, whispering, accent, pitch, breathing or a change of voice identity, because the base style fixes those. An inline expression tag (`<short pause>` and similar) is refused when `tag_notes` does not give it a written reason in the spec: `[{"tag": "<short pause>", "why": "the question lands after the situation is set"}]`. There is no minimum number of tags.

Why the base is short: Gemini 3.8 TTS reads the input as a verbatim transcript. Sustained direction goes in `speech_metadata.style`; momentary effects go inline in angle brackets. Google's prompting guide says long "Audio Profile" paragraphs and "Director's Notes" blocks are the most common cause of voice drift. The owner compared the original Taller de tres style, his full proposal, this condensed text and a one-line story style on 2026-12-25: all four kept the timbre (ECAPA 0.85 to 0.88 against the original take), but the one-line style spoke 14 to 25 percent slower than the original and the full proposal was slower in the second story. The condensed text kept the original pace and was chosen. The long voice design text of Mycelia Soul stays in Voice design.

Reproducibility: the API did not return the same audio for the same text, style and seed (measured on 2026-12-25), so reproducibility rests on the recorded configuration, not on the seed.

Reference takes (T_C, F_C and the original Taller de tres WAV) live outside the repository and outside scratch, in a private folder of the server. They are quality references, not inputs.

Telegram keeps its own conversational style and the same identity. The reels base style is never applied to it.

## Cinematic narrative (reels)

Each reel is a small audiovisual story that creates mental images, identification and a recognisable emotion.

- Open with a concrete situation that raises curiosity.
- Present people, actions and circumstances the viewer recognises.
- Build a tension, a dilemma or a discovery.
- Let the reflection come out of the story.
- Close with a memorable idea or a real question.
- Avoid academic explanations, forced morals and generic motivational phrases.

## Performance direction

- Define the emotional intention of the story before synthesising it, and write it as `voice_style` for that episode (English, one or two lines, emotion only: see the three layers above).
- Keep one consistent vocal identity: the same person tells every story.
- Vary rhythm, intensity, intonation and silences naturally, as the story asks.
- Convey curiosity, complicity, surprise, worry or hope when the story justifies it.
- Keep the closeness of someone sharing something interesting with one person.

## Expressiveness

- Use the inline tags Gemini supports (`<short pause>`, `<breath>`, `<sigh>`, `<laugh>`, `<gasp>`) only when they have a concrete narrative function. There is no minimum number of expressions.
- Avoid exaggerated breathing, artificial laughs, unjustified whispering and repetitive expressive devices.
- Avoid advertising delivery, epic trailer voice, excessive dramatisation and artificial sentimentality.
- Pauses come from the punctuation of the script. A tag is never used to space words out.

## Audio and image together

- Coordinate narration, images, music and subtitles. Let some moments breathe.
- Do not let every element compete for attention.
- Preserve the meaning and the emotional intention of the close.
- Always separate the text interpreted with tags from the clean text of subtitles and caption: the voice receives the tagged script; subtitles, the transcript check and the caption receive the clean text (`narration.clean_text`).

How the images themselves are directed (scene cards, character sheet, social plausibility, review before the render): `docs/reels-visual-direction.md`.

## Identity by channel

The personality and the vocal identity are the same. The interpretation adapts to the context.

- **Reels:** international Latin American Spanish, tuteo, cinematic narrative and premium documentary quality. 40 to 60 seconds, the video follows the narration.
- **Telegram:** Rioplatense Spanish, voseo, spontaneity, closeness and natural conversation, addressed to the owner. One voice note per reply, 40 seconds at most, written to be heard (`shift-voice-brief.py`).

## Writing for the ear

- One idea per sentence. Names and the question go early; the weight goes at the end of the sentence.
- Numbers, dates and acronyms are written as they are said.
- A character's quote carries its intention in the words, not in an added narrator phrase.

## Interpretation per story

Answer four things before writing `voice_style`:

1. Who tells it and to whom.
2. The conflict: who wants what.
3. The arc: where it opens, where it slows, where it lands.
4. The close: a decision or an open question, never an ambiguous emotional ending.

Worked example (Taller de tres): `voice_style`: "curious and warm, like telling a friend a story that raises a hard question; a little more thoughtful as the dilemma grows; the final questions sound personal and spontaneous". The three characters come through emphasis, not through three voices: Lucía protective, Mateo proud of his craft, Inés wanting her dedication recognised. "Los tres tienen razón" carries a small realisation.

## Provenance and checks

Every generation also records its effective configuration in `narration.json`: the style version and sha256, the emotional direction, the tag justifications, the sha256 of the exact style sent, the model, the seed (null when none was sent), the usage, the latency and the attempts.


Every narration records its real provenance: provider `gemini`, profile `mycelia-soul`, origin (`api` when the adapter produced it, `ai_studio_manual` when the owner generated the take by hand in Google AI Studio and delivered the WAV), model, voice label and the sha256 of the exact file. A delivered WAV is used byte for byte. The quality gate checks provenance, language, transcript against the clean script, identity against the delivered Mycelia Soul take, duration (40 to 60 seconds, the video following the audio), subtitle sync, mix and logo. A human still listens before anything is published. Individual approval of each reel and its idempotency are unchanged.

The reels provider is `MYCELIA_REELS_TTS_PROVIDER` and the Telegram provider `MYCELIA_TELEGRAM_TTS_PROVIDER`; each channel reads only its own selector.

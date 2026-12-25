# Mycelia Soul: voice direction (SHI-402)

The single source of the artistic direction of Mycelia's voice. Skills point here; they do not copy it.

Mycelia Soul is the definitive vocal identity for Telegram and reels. Gemini (`gemini-3.8-flash-tts`) is the active provider of both channels, with the same voice id. Each channel reads its own selector; if a selector is missing the code falls back to the previous provider, which is the rollback path. Qwen3 (reels, narrative-D) and ZONOS3 with Piper (Telegram) stay installed for technical rollback only: `docs/gemini-tts-config.md` says how to switch a channel back. Nothing in this direction depends on them.

## Four layers, kept apart

| Layer | What it is | Where it lives | Changes when |
|---|---|---|---|
| Identity | The voice: Mycelia Soul | `GEMINI_TTS_VOICE_ID` in the Gemini env file (same id for both channels) | Never per story. Redesigned only in Gemini Voice design |
| Oral writing | The words, written to be heard | The spec (`narration.*`) and `shift-voice-oral.py` | Per story and per channel |
| Interpretation | How this story is told: turn-level `style` and inline tags | `voice_style` in the spec; tags inside the narration text | Per story |
| Synthesis | The API call | `reels/scripts/gemini_tts.py` | Only when Google's API changes |

Why the interpretation is short: Gemini 3.8 TTS reads the input as a verbatim transcript. Sustained direction goes in `speech_metadata.style`; momentary effects go inline in angle brackets. Google's prompting guide says long "Audio Profile" paragraphs and "Director's Notes" blocks are the most common cause of voice drift, and that the persona belongs in Voice design, not in each call. The long voice design text of Mycelia Soul stays in Voice design. Each call carries one or two lines of `voice_style`.

## Cinematic narrative (reels)

Each reel is a small audiovisual story that creates mental images, identification and a recognisable emotion.

- Open with a concrete situation that raises curiosity.
- Present people, actions and circumstances the viewer recognises.
- Build a tension, a dilemma or a discovery.
- Let the reflection come out of the story.
- Close with a memorable idea or a real question.
- Avoid academic explanations, forced morals and generic motivational phrases.

## Performance direction

- Define the emotional intention of the story before synthesising it, and write it as `voice_style` for that episode (English, one or two lines).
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

Every narration records its real provenance: provider `gemini`, profile `mycelia-soul`, origin (`api` when the adapter produced it, `ai_studio_manual` when the owner generated the take by hand in Google AI Studio and delivered the WAV), model, voice label and the sha256 of the exact file. A delivered WAV is used byte for byte. The quality gate checks provenance, language, transcript against the clean script, identity against the delivered Mycelia Soul take, duration (40 to 60 seconds, the video following the audio), subtitle sync, mix and logo. A human still listens before anything is published. Individual approval of each reel and its idempotency are unchanged.

The reels provider is `MYCELIA_REELS_TTS_PROVIDER` and the Telegram provider `MYCELIA_TELEGRAM_TTS_PROVIDER`; each channel reads only its own selector.

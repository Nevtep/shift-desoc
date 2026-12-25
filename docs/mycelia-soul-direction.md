# Mycelia Soul: voice direction (SHI-402)

Four layers, kept apart. Each one changes without touching the others.

| Layer | What it is | Where it lives | Changes when |
|---|---|---|---|
| Identity | The voice: Mycelia Soul | `GEMINI_TTS_VOICE_ID` in `/opt/data/.env.gemini-tts` (same id for both channels) | Never per story. Redesigned only in Gemini Voice design |
| Oral writing | The words, written to be heard | The spec (`narration.*`) and `shift-voice-oral.py` | Per story and per channel |
| Interpretation | How this story is told: turn-level `style` and inline tags | `voice_style` in the spec; tags inside the narration text | Per story |
| Synthesis | The API call | `reels/scripts/gemini_tts.py` | Only when Google's API changes |

## Why the interpretation is short

Gemini 3.8 TTS reads the input as a verbatim transcript. Sustained direction goes in `speech_metadata.style`; momentary effects go inline in angle brackets. Google's prompting guide says that long "Audio Profile" paragraphs and "Director's Notes" blocks are the most common cause of voice drift, and that the persona belongs in Voice design, not in each call. The long voice design text written for Mycelia Soul therefore stays in Voice design (identity). Each call carries only one or two lines of `voice_style`.

## Channels

- **Reels.** International Latin American Spanish with tuteo ("tú", "elegirías"). Subtitles and caption use the clean text. 40 to 60 s.
- **Telegram.** Rioplatense with voseo ("vos", "elegirías"), addressed to the owner. Short. One voice note per reply, 40 s at most. No tags except the rare `<short pause>`.

The same voice id serves both. The accent comes from the written words, not from a second voice.

## Writing for the ear

- One idea per sentence. Names and the question go early; the weight goes at the end of a sentence.
- Numbers, dates and acronyms are written as they are said.
- Quotes from characters carry their intention in the words, not in an added narrator phrase.
- Clean text and tagged text come from the same script. `narration.clean_text` removes the tags; subtitles, the transcript check and the caption never see them.

## Interpretation per story

Fill the same four lines for each story, in `voice_style` (English, one sentence) and in the tags:

1. **Who tells it and to whom.** "A friend who has just remembered a story that raises a real question."
2. **Conflict.** Where the tension sits: who wants what.
3. **Arc.** Opening energy, where it slows, where it lands.
4. **Close.** The last line must land with a decision or an open question said as a question. Never an ambiguous emotional ending.

Worked example (Taller de tres): `voice_style`: "curious and warm, like telling a friend a story that raises a hard question; a little more thoughtful as the dilemma grows; the final questions sound personal and spontaneous". The three characters are told through emphasis, not through three voices: Lucía protective, Mateo proud of his craft, Inés wanting her dedication recognised. "Los tres tienen razón" carries a small realisation.

## Tags

Allowed, and only where they help naturalness: `<short pause>`, `<breath>`, `<sigh>`, `<laugh>`, `<gasp>`.

- At most three per reel, none by default.
- Never in the opening or the closing line.
- Never to fake a breath or to space words out. Pauses come from the punctuation of the script.
- The take is rejected if the transcript check hears the tag as a spoken word.

## What is checked

Provenance (Gemini, origin `api` or `ai_studio_manual`, model, voice label, sha256 of the exact file), transcript against the clean script, language, duration of 40 to 60 s with the video following the audio, subtitle sync, identity against the delivered Mycelia Soul take, mix and logo. Individual approval of each reel and its idempotency are unchanged.

## What is not decided here

Gemini stays off in production until the owner changes a selector. Telegram stays on its current provider until latency and consumption are measured (see the measurement notes in the ODD).

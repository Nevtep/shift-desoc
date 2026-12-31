---
name: shift-reels-series
description: "Use when planning, making or publishing a Shift reel (Mon/Wed/Fri)."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "reels", "instagram", "series", "cron"]
    related_skills: ["shift-reels-publishing", "shift-content-series", "shift-social-content", "escarlet-mcp-content", "shift-social-analytics"]
---

# Shift reels series

Reels have their own calendar, goals and scripts. They are NOT the audiovisual version of the daily carousel (the daily cron no longer makes reels). Carousels and X keep running at 09:00 America/Argentina/Cordoba under `shift-content-series`.

## Calendar (America/Argentina/Cordoba, 19:00)

- **Monday: El mundo que aceptamos.** Goal: identification, reflection, shareable. Question an everyday situation we normalized: coordination, trust, property, social organization.
- **Wednesday: Experimentos colectivos.** Goal: comments and participation, discover real needs. A concrete hypothetical where the viewer must decide.
- **Friday: Conversaciones incómodas.** Goal: constructive debate and critical thinking.

Initial frequency is 3 per week. Changing days, hours or frequency needs the owner's approval. Seeds below are ideas, not a closed list; create new topics progressively.

Seeds, Monday: why is it hard to organize among neighbors; we know the price of our work but not the value it creates; many tools to talk and few to agree; building together is harder than buying alone; community work nobody recognizes.
Seeds, Wednesday: three people start a company (money, knowledge, work), how do you split the profit; who decides how a community spends pooled money; do a long-time contributor's and a newcomer's votes weigh the same; would you accept your peers valuing your contribution.
Seeds, Friday: should democracy end at the workplace door; can we compete less and live better; does collective property cost individual freedom; collaborating versus working for free; an organization without bosses; who owns a platform that works thanks to its users.

## Creative standard

- Vertical 9:16, 40 to 60 seconds (the video follows the length of the narration, never the other way round). Closing screen with the Shift logo is mandatory.
- Beats scale with the length (40 to 60 s): the hook lands in the first 2 to 3 s (a question or a concrete image, under 16 words); then everyday, understandable context; then conflict, dilemma or contradiction; then reflection; the last seconds are an open question or a memorable close that invites reflection, comments or sharing.
- Start with an idea relevant to the viewer. No long institutional intro. Shift appears only when natural; the final logo is enough when explaining the product would interrupt the story.
- Each reel must stand alone for someone who never heard of Shift, blockchain, Web3 or decentralized communities. Do not use those words in the narration.
- Narration in warm international Spanish with tuteo, told as a small cinematic story (see `docs/mycelia-soul-direction.md`), the same as captions and on-screen copy (see Language below), legible subtitles, audiovisual rhythm, music with usage rights, one coherent visual story. Not a sequence of static carousel slides. No regional words (no "plata", no lunfardo, no "cuadra").
- Carlos's visual rules apply in full: the 3 official Brand Kit references, solarpunk editorial look, palette, no decorative bars/lines/dashes, rotating intro style, Shift logo at the end.
- Never: invented figures, financial promises, absolute claims ("seguro", "justo", "permanente", "sin intermediarios" without scope), fictional testimonials presented as real, LogOS by name.
- Caption: 2 to 4 sentences that extend the story, then the same open question.

## Originality

Before writing: `content.topic.check` for the topic and review the recent posts of every format (carousels, X, reels). Do not repeat a subject treated recently in any format. A reel never reuses a carousel's script. The topic string of each reel carries its own words so it does not clash with carousel topics.

## Pipeline (two crons, never one)

1. **Prepare** (Mon/Wed/Fri 13:00): pick the day's seed, write script and caption, render, upload, approve, then create the approval request with shift-reel-approval.py request (the owner approves on Telegram; shift-instagram-publish.py publishes at the approved slot) (see `shift-reels-publishing` section "Publishing reels"). Rendering takes 10 to 30 minutes, so this leaves hours of margin.
2. **Verify** (Mon/Wed/Fri 19:20): read the real state, record it, report. If it is not published, report the exact blocker; do not duplicate.

## Narration (Mycelia Soul)

The voice of every narrated reel is Mycelia Soul, produced by Gemini (`gemini-3.8-flash-tts`). The artistic direction (cinematic narrative, performance direction, expressiveness, audio and image together, identity by channel) lives in one place: `docs/mycelia-soul-direction.md`. Read it before writing a script and follow it; this skill does not copy it.

- Write a story spec (`"story": true`, `"origin": "original"`) with one illustration per scene and a `narration` (intro, one text per scene, outro), plus a `voice_style` of one or two lines for this episode. Render with `make_reel.py <spec> --narrate`. The video follows the voice: never speed the audio up to fit.
- Reels are international Spanish with tuteo (te acuerdas, cuando pasas, mira), the same language rule as captions and on-screen copy. Write for the ear: short sentences, a real question where the story asks one, no advertising cadence, no list rhythm.
- The base narrative style is `mycelia-soul-style-v1` (`hermes-bootstrap/voice/mycelia-soul-style-v1.txt`), loaded and sent by the adapter for every reel. Never write, copy, shorten or reinterpret it; a change is a new version decided by the owner. The spec carries only the episode's emotional direction: `voice_style`, one or two lines in English about emotion only (never speed, pace, pauses, whispering, accent, pitch, breathing or identity; at most 240 characters), and `tag_notes` with a written reason for every inline expression tag. A refused direction or an unjustified tag ends as `needs_human` before any API call. `narration.json` records the style version and hash, the direction, the tag reasons, the model, the seed and the usage.
- Inline tags only when they have a narrative function, as the direction document says; subtitles, the transcript check and the caption use the clean text, never the tagged one.
- Pacing and pauses come from the text. Never change speed, pitch or pauses of the audio; the video adapts to the narration.
- The provider is chosen by `MYCELIA_REELS_TTS_PROVIDER` (`gemini` is the active value; if the selector is missing the code falls back to `qwen3`, so a missing selector means rollback). `qwen3` (narrative-D) stays installed for technical rollback only and is never chosen by a script or a story; the owner or Claudio switches it back following `docs/gemini-tts-config.md`.
- A delivered take (the owner generates it by hand in Google AI Studio) enters with `--narration-wav <file> --voice-origin ai_studio_manual`: the file is used byte for byte and the origin is recorded, never assumed.
- Any voice error, a provenance that is not Gemini with the profile `mycelia-soul`, a failed audio check or a missing logo ends as `needs_human` with the exact error from `narration.json` or `logo_check.json`. Never render that reel with another voice or silent, and never reconcile by hand.
- A narrated reel is not published until the owner listens to it and approves it: `shift-reel-approval.py request` only after his conformity with the final file.

### Voice and quality gate

- Mycelia Soul is the definitive vocal identity for reels and Telegram. Do not introduce a new voice, emotional preset or engine substitution without the owner's approval.
- Every narrated reel passes `reel_qc.py` (run by `make_reel.py --narrate`, report in `qc.json`): provenance (Gemini, `mycelia-soul`, origin, model, voice label and the sha256 of the exact file), international Spanish, a control transcription of the narration against the clean script, vocal identity against the delivered Mycelia Soul take, a duration of 40 to 60 seconds with the video following the audio, subtitle synchronisation, the mix (present, not clipped, no cuts, a fade-out at the end) and the official logo. A failed check ends as `needs_human` with the reel kept as `reel.mp4.rejected`.
- The metrics do not replace the human evaluation of naturalness, intention and emotion: a green report still goes to the owner for listening before anything is published.
- Quality reference: `vecinos-que-florecen` (approved 2026-12-21) sets the bar for narrative, visual and sound quality. It is a reference, not a template: do not repeat its story or its structure.

## Story design (reels)

- Own script, never a carousel copy: a recognizable everyday situation, a hook in the first 2 seconds (a question or a concrete image, under 16 words), a conflict, a reflection and a memorable close. The series keep their calendar and their own episode memory.
- Image direction is `docs/reels-visual-direction.md` (single source): a character and relationship sheet and a card per scene before any image, social plausibility of motivations and relationships, visual continuity, and a visual review before the render. `make_reel.py --validate-only` refuses a story without them. When a script changes, every reused image is reviewed again against the new text; it is kept if it still fits, and a new review confirms it.
- One full bleed Brand Kit illustration per scene (6 to 8 scenes for 40 to 50 seconds), same characters across scenes (name their clothes in every prompt), subject in the lower 55 percent, plain sky on top for the subtitles. Image style block and the three official references from `shift-reels-publishing` apply unchanged.
- Little simultaneous text: only subtitles, one meaning unit at a time. No cards, lists, interfaces, headlines or static plates unless the story needs one.
- Soft camera, depth and organic crossfades are done by the engine (story mode). Music follows the story, ducks under the voice and fades out over the closing.
- Closing: the official logo (`imagotipo-h.svg`, vendored in the engine, never redrawn or generated) on cream #F6F0E1 for 2.5 to 3 seconds, with the music fading out. `logo_check.py` verifies it on the rendered video.

## Profile grid (Carlos)

Carlos does not want reels on the profile grid. The publisher sends `share_to_feed=false`, which Meta documents as a request that does not determine where the reel appears; the owner confirmation reports what Meta read back. Report that result; do not change this rule without the owner.

## Approval, publishing and states

- One reel per calendar date. Key: `reel:<yyyy-mm-dd>:<series-slug>`. Image carousels and X use their own keys.
- Flow: render and QC (steps in `shift-reels-publishing`), then `python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py request --key <key> --video <reel.mp4> --caption-file <caption.txt> --title <title> --series <series> --duration <s> --slot <ISO with zone, 19:00 America/Argentina/Cordoba> --qc-ok`. The owner decides on Telegram.
- Each run starts with `python3 /opt/shift-hermes/bootstrap/scripts/shift-reel-approval.py changes`. If the owner asked for changes, regenerate a new version and call `request` again with the same key. Never launch a second render for a date that has an approved version.
- `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance` publishes at the slot, only with `META_PUBLISH_ENABLED=true`. The agent never publishes or schedules a reel through Escarlet and never marks it published itself: the publisher's ledger and its Telegram confirmation are the record.
- Lock: write `/opt/data/social-state/reels/<yyyy-mm-dd>.lock` (contains the run id) before rendering; if it exists and is younger than 3 hours, stop and report "already running".
- State file `/opt/data/social-state/reels/<yyyy-mm-dd>.json` with one state: `requested` (waiting for the owner), `approved`, `published`, `needs_human`. `published` only when the ledger or confirmation says so. Report exactly that state, never a softer one.
- Record the Instagram identifier and permalink from the confirmation; otherwise write "no disponible", never a guess.

## Never

- Do not publish the old reels that duplicate carousels, and do not publish or delete the historical draft queue without the owner's authorization.
- Do not mark publication as solved before the post is seen as published on the account.

## Language

Language (owner decision 2026-12-21, from Carlos's feedback): all public Shift communication is international Spanish of Latin American base, understandable in Latin America and Spain. Tuteo, never voseo. No regional words or idioms. Universal, simple, close vocabulary, warm and natural, never institutional or corporate. Examples: "Necesitamos ayuda", "Cuando pasas por la plaza", "En nuestra calle". This applies to posts, carousels, reels (narration, captions and on-screen text), X, public replies and the marketing site. Internal chat with the team stays rioplatense.

## Creative direction (approved by the owner and Carlos, 2026-12-21)

Reels are small illustrated short films, not animated carousels:
- Human, everyday, emotionally close stories, independent of the carousels.
- Solarpunk look from the Brand Kit, with illustrations that tell the story.
- Cinematic, hopeful music; questions that wake the imagination.
- A narrative close, then the official Shift logo.
The approved reference is the reel "Vecinos que florecen" (spec `vecinos-que-florecen`, voice sample D). It shows the level and the direction, not a template: never repeat its story, its characters or its sentences, and vary setting, rhythm and opening.

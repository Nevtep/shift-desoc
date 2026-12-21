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

- Vertical 9:16, 20 to 40 seconds (experimental). Closing screen with the Shift logo is mandatory.
- 0-3 s: question or situation that creates curiosity. 3-12 s: everyday, understandable context. 12-25 s: conflict, dilemma or contradiction. Last seconds: open question that invites reflection, comments or sharing.
- Start with an idea relevant to the viewer. No long institutional intro. Shift appears only when natural; the final logo is enough when explaining the product would interrupt the story.
- Each reel must stand alone for someone who never heard of Shift, blockchain, Web3 or decentralized communities. Do not use those words in the narration.
- Narration in natural international neutral Spanish with "tú" (no voseo, no regionalisms such as "plata", "vereda"), legible subtitles, audiovisual rhythm, music with usage rights, one coherent visual story. Not a sequence of static carousel slides.
- Carlos's visual rules apply in full: the 3 official Brand Kit references, solarpunk editorial look, palette, no decorative bars/lines/dashes, rotating intro style, Shift logo at the end.
- Never: invented figures, financial promises, absolute claims ("seguro", "justo", "permanente", "sin intermediarios" without scope), fictional testimonials presented as real, LogOS by name.
- Caption: 2 to 4 sentences that extend the story, then the same open question.

## Originality

Before writing: `content.topic.check` for the topic and review the recent posts of every format (carousels, X, reels). Do not repeat a subject treated recently in any format. A reel never reuses a carousel's script. The topic string of each reel carries its own words so it does not clash with carousel topics.

## Pipeline (two crons, never one)

1. **Prepare** (Mon/Wed/Fri 13:00): pick the day's seed, write script and caption, render, upload, approve, then ask Escarlet to schedule 19:00 (see `shift-reels-publishing` section "Publishing reels"). Rendering takes 10 to 30 minutes, so this leaves hours of margin.
2. **Verify** (Mon/Wed/Fri 19:20): read the real state, record it, report. If it is not published, report the exact blocker; do not duplicate.

## Narration (Mycelia voice)

Narrated reels need the voice provider (PR for SHI-363) and the engine flag (PR for SHI-365). Check once per run: `python3 hermes-bootstrap/reels/scripts/make_reel.py --help` lists `--narrate` and `/opt/data/scripts/shift-mycelia-voice.py` exists.

- Available: write `narration` in the spec (one text per step plus intro and outro, neutral Spanish with tú, no voseo) and render with `make_reel.py <spec> --narrate`. The only accepted voice is Mycelia (provider ZONOS3, profile reels_narrative). Scenes and subtitles follow the real audio.
- Any voice error, a provider other than ZONOS3 or a failed audio check ends as `needs_human` with the exact error from `narration.json`. Never render that reel with another voice, with Piper or silent, and never record narration you did not hear generated.
- Not available (flag or provider missing): render with subtitles and on-screen text only, and say so in the report. Do not improvise a voice.
- A narrated reel is not published until the owner approves the first narrated test reel. Until he says so, narrated renders stay `needs_human` after approval in Escarlet.

## Profile grid (Carlos)

Carlos does not want reels on the profile grid. Before scheduling, the route must expose a confirmed field that publishes with `share_to_feed` false. If it does not (today it is not confirmed), do not schedule: set `needs_human`, keep the reel approved and report that exact reason. When the owner confirms the field, record its name here with the date.

## Idempotency and states

- One reel per calendar date. Key: `reel:<yyyy-mm-dd>:instagram_reel:<series-slug>`. Image carousels and X use their own keys; a retry of one channel never reuses another's key.
- Before ANY retry read the post (`content.post.get`) and `publication.status.get`. Retry only the operation that failed. Never launch a second render for a date that already has an approved video.
- Lock: write `/opt/data/social-state/reels/<yyyy-mm-dd>.lock` (contains the run id) before rendering; if it exists and is younger than 3 hours, stop and report "already running".
- State file `/opt/data/social-state/reels/<yyyy-mm-dd>.json` with one state: `generated`, `approved`, `scheduled`, `published`, `failed`, `needs_human`. Report exactly that state, never a softer one.
- Record the Instagram identifier and permalink when they exist; otherwise write "no disponible", never a guess.

## Never

- Do not publish the old reels that duplicate carousels, and do not publish or delete the historical draft queue without the owner's authorization.
- Do not mark publication as solved before the post is seen as published on the account.

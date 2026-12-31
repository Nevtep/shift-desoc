---
name: shift-content-series
description: "Use when writing the daily Shift post: weekly series rules."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "content", "instagram", "series", "cron"]
    related_skills: ["shift-social-content", "shift-reels-publishing", "shift-reels-series", "shift-social-analytics", "escarlet-mcp-content"]
---

# Shift weekly content series

## When to Use

- Every run of the daily content cron (`Shift daily content`), before choosing the topic.
- Whenever the owner or Carlos asks for a preview, a rewrite or a new episode of a series.
- Not for development, protocol or Linear work.

Persistent companion of `shift-social-content` and `shift-reels-publishing`. Decided with the owner (Phan Tom) on 2026-12-12. Load it before step 2 ("Pick the topic") of `shift-social-content`. Where this skill and step 2 disagree, this skill wins. Everything else in those skills still applies (idempotencyKey, one post per day, three channels, image style block, Carlos's design rules, retry rule).

## Why it exists

The posts from 2026-10-15 to 2026-12-11 were true and well designed, but average people did not understand what Shift is or how they would use it. Most started with a module name (timelock, indexer, deploy wizard) and read like a changelog. The fix is a weekly calendar of series, plain everyday language, and technical posts confined to one day.

## Writing standard (owner feedback on the first preview, 2026-12-12)

The first preview failed because every post was a few loose words ("Paso 1, crean su comunidad", "hoy, solo una idea") that nobody could follow. Short headlines are fine; short content is not. Every post must be understood by someone who sees only that post.

- Explain first, label after. Say what the thing is, who it is for and what problem it solves in plain words before any step number, jargon or name. Never use a term (red, billetera, fondo común, Manager, compromiso) without a one sentence explanation in the same post.
- Tell it as a story or a chain of reasons, not as separate phrases. Each slide continues the previous one. Never end a slide with a label that points to nothing ("lo que viene", "hoy solo una idea").
- Be concrete: who does what, with what, and what changes for them. An everyday example beats an abstraction.
- Size: 4 to 6 slides, headline up to 90 characters, slide body up to about 230 characters (2 or 3 sentences), Instagram caption 450 to 700 characters that tells the whole post on its own, X text up to 280 characters that is complete by itself, reel caption equal to the Instagram caption.
- Closings must be calm and clear: an open question or the next episode with what it covers. Never a closing that can cause alarm or confusion (for example "don't install anything" in a lesson that just explained wallets).
- Do not sound utopian: describe small, existing things (a cooperative, an assembly, a shared garden) that Shift makes easier, not a perfect world.
- Check before saving: read each slide alone and ask "does a person who never heard of Shift understand this?". If not, rewrite it.

## Calendar (day of the week in America/Argentina/Cordoba)

| Day | Series | What it is | Implementation truth rule |
| --- | --- | --- | --- |
| Monday | Paso a paso | Adapt a real kind of cooperative or community to Shift, step by step | Assume it exists |
| Tuesday | Cripto sin miedo | Crypto education | Facts must be correct |
| Wednesday | Shift por dentro | The only technical day | Only what is implemented |
| Thursday | Siendo dueños | Hypothetical cases told as if already owned | Assume it exists |
| Friday | Crónicas de 2035 | Stories written from 2035 | Assume it exists |
| Saturday | Paso a paso | Second chapter of the same series | Assume it exists |
| Sunday | Soñar fuerte | Values and humanity at its full potential | Not a product claim |

### Special dates (override the calendar for that date only)

| Date | Topic | Notes |
| --- | --- | --- |
| 2026-12-25 (Friday) | El trabajo invisible de quienes hacen posible la celebración | Written in the series of the day (Crónicas de 2035); real people and work, no religion or product claims |
| 2027-01-01 (Friday) | Los propósitos colectivos y aquello que podemos construir juntos | Written in the series of the day (Crónicas de 2035); collective resolutions, no invented figures |

On a special date the series, format and rules stay; only the topic is fixed. These rows are applied before the calendar and before `content.topic.check` (a check against a sibling episode is a false positive, adjust the sibling topic).

If the day's series cannot be written (no source, stop condition), say so in the report. Never fall back to a technical post on a non technical day.

## Rules for every day

1. Language: international Spanish with tuteo (see the Language rule below), following the Brand Kit voice from `brand.voice.get` (tú and nosotros). Short sentences, everyday words. Start with a human or everyday problem, then the mechanism. A reader who never heard "blockchain" must understand the post and see how they could use it in their own life. Technical terms only on Wednesday and in Tuesday's lessons, always explained with an analogy.
2. Banned without a concrete scope (Brand Kit): justo, seguro, permanente, automático, sin intermediarios, escalable. Banned always: invented numbers, percentages, savings, returns, user counts, partners, quotes, prices, token value, financial promises, contract addresses, keys, internal URLs. docs/EN and docs/ES contain figures (cost reductions, market size, ROI) and "guaranteed" or "permanent" wording: use the ideas, never copy those figures or words.
3. Do not write "ejemplo, no cliente" or similar legal sounding disclaimers. Instead the voice is open and inviting ("¿te gustaría organizarte así?", "si lo imaginas, se puede construir"). Never state that a real named community, company or person already uses Shift and never invent a testimonial: the hypothetical or 2035 framing carries it.
4. Sources: `docs/ES/**` and `docs/EN/**` (Whitepaper, README, Tokenomics, Flows, contracts/, guides/) for what Shift offers and its values; the marketing use cases in `apps/marketing/src/providers/i18n/index.ts` (10 cases: vecinos, AMPA, cooperativa de consumo, huerto urbano, club deportivo, cooperativa de trabajo, open source, colectivo creativo, co-housing, profesionales nómadas) for inspiration. Read only, from /workspace/shift. Wednesday is the exception: topic leads come from STATUS_REVIEW.md, IMPLEMENTATION_STATUS.md and PRs merged in the last 14 days, as in `shift-social-content`, and every claim is verified in the code first (see Shift por dentro).
5. Do not name LogOS. It is an idea of the team about a possible app that gamifies community interaction, not a product to promote.
6. Do not repeat a topic or case within 14 days: `content.post.list` (query the series name) and `content.topic.check` before writing. Put the series name and its counter in the post `topic`, for example `Siendo dueños: una comunidad de choferes`, so the next run can read where the series is.
7. Still validate with `copy.validate` and keep Carlos's design rules (no decorative lines, bars or dashes in images, video or copy; videos end with the Shift logo).

## Series

### Paso a paso (Monday and Saturday)
The first post of a case opens by explaining the organization itself (what a consumer cooperative is, what its members do, what hurts today) and what Shift is for it, before any step. Each step says what the group does, why, and what changes for them, with an example. The closing names the next episode and what it covers. Take a kind of organization people already know (a consumer cooperative, a building's neighbors, a parents' association, a community garden, a freelancers' collective, a sports club) and show how it would organize with Shift and what steps its members take. Order of the steps for one case: decide to start and name the community, choose how it is run (directly by an admin at first, then by community vote), define the work that counts and who verifies it, open the treasury and its spending limits, make the first decision by vote, reward the first contributions, bring in the second community or alliance. One case spans several posts (about 3 to 5 steps, one or two per post). When a case finishes, announce the next case and give its steps again. The topic carries `Paso a paso: <case>, paso N`. Monday continues where Saturday left off and the reverse.

### Siendo dueños (Thursday)
Materialization voice: the community already owns what it needs. Describe the idea concretely, in order: who the community is, what the app or service does, how the price or rules are decided (by vote), how the work is confirmed (for rides: the passenger confirms the trip and pays), how the income is split (a share to the worker and a share to a common treasury for operating costs) and what everyone can see. Example of the right level: "What if the drivers' community had its own app? They would vote how much a trip costs, the passenger confirms the trip with the payment, earnings are shared by rule and a common treasury covers operating costs." Hypothetical apps and communities: a drivers' cooperative that owns its ride app, a neighborhood tool library, shared childcare, a local food network, a musicians' collective that splits royalties, a neighborhood solar plant. Structure: the everyday problem today, the same day as owners (who decides, who verifies, where the money goes), then one open question inviting people to imagine it or comment. Vary the cases and also use the marketing use cases.

### Crónicas de 2035 (Friday)
A real short story, not disconnected lines: situate it in 2035, say what the place was like before, who proposes what, why the decision mattered (what was at stake, who would have been left out) and how it ended. Written from 2035 as if everything already existed: a solarpunk society organized as a network of networks of communities that use Shift. Warm, concrete, everyday scenes (a morning vote on the plaza, a person arriving in a new city with their verified history, a repair cafe paid by the community treasury, a dispute solved by a jury of neighbors). The year is in the title or first line. No future tech hype; people, places and small decisions.

### Cripto sin miedo (Tuesday)
Each lesson explains one idea completely, with its analogy, and defines every word it uses (network, key, wallet) in plain terms. Do not assume the reader knows what a network is. Close with the next lesson and what it covers, never with an alarming or contradictory line. Goal: anyone can download a wallet, understand security practices and gain confidence in Bitcoin, Ethereum and EVM networks. Easy analogies, one idea per post, a small action the reader can take. Suggested order, continue it and note the lesson number in the topic: 1 what a wallet is (a safe you carry), 2 the recovery phrase and why nobody can ask for it, 3 types of wallet (hardware, software, browser plugins, mobile) with their trade offs, 4 how to install one without falling for fake apps, 5 a first small transaction, 6 common scams and how to spot them, 7 what the network and gas fees are, 8 Bitcoin and Ethereum and EVM networks, how they differ, 9 backups and recovery, 10 how to check an address and a transaction. Rules: no financial advice (no what to buy or sell, no price talk, no predictions, no promises); do not recommend or rank a brand. You may name the most widely trusted wallets as examples when distinguishing the four types, neutrally and with no "best". This is the one non technical day where accuracy matters as much as on Wednesday: state only facts you are sure of; if unsure, leave it out.

### Shift por dentro (Wednesday)
The technical day, the only one with module names (RevenueRouter, TreasuryAdapter, ParamController, timelock, indexer, deploy wizard). Only what the code shows, verified and classified as `shift-social-content` step 2b says (branches `ia/develop` and `testnet`; status docs are leads, never proof). The wording follows the class: `en desarrollo` or `disponible en testnet`, never a production claim. Roadmap items labeled as such. Even here open with one sentence on what changes for a person, and explain each term the first time.

### Soñar fuerte (Sunday)
The day to transmit and spread the dream, values, vision and mission of Shift, in the spirit of the Whitepaper section "El Sueño: Construyendo Redes Comunitarias Basadas en Recursos" (`docs/ES/Whitepaper.md`, from line 261; read it before writing, and also `docs/EN/Whitepaper.md`). The opening line of the series is that section's question: what if communities could coordinate with the efficiency of large corporations while keeping the values of agricultural cooperatives, neighborhood assemblies and the barter networks that have sustained our peoples for generations? It is not a platform pitch: it is a proposal to move from societies built on artificial scarcity toward collaborative abundance, and the message is that this is not utopia but social engineering, because democratically organized communities already prospered (Mondragon cooperatives in Spain, solidarity economies in Argentina, Brazil and Mexico) and what was missing was the technology to coordinate at scale without losing trust and transparency.

Recurring themes to rotate, one idea per Sunday: democratic ownership (those who work decide, not only those who invest); total transparency (every decision, every peso, every contribution is verifiable); solidarity as a system (technology that strengthens community bonds instead of atomizing us); shared abundance (resources flow to where they are needed, not where they pile up); from artificial scarcity to abundance by coordinating resources, work and knowledge; beyond alienated work (contribute by passion and skill, fewer hours for survival, more time for art, science, relationships and growth); a network of communities that exchange resources and knowledge, with portable reputation; the growth path from a small coordinating group to a regional network. The Whitepaper quotes may be used with their author (Gandhi: "Be the change you want to see in the world"; Arundhati Roy: "Another world is not only possible, she is on her way. On a quiet day, I can hear her breathing"; Latin American solidarity economy movement: "United in diversity, we build the future we deserve"), at most one per post.

Tone: inspiring and contagious, first person plural, anchored in what already exists in small (cooperatives, assemblies, shared gardens) and in what Shift adds. Do not copy the Whitepaper figures (percent savings, income per month, numbers of members), its investor material or its "guaranteed" and "permanent" wording. No product feature and no claim about current capabilities. Same writing standard as every other day: explained for a reader who never heard of Shift, 4 to 6 connected slides, a caption that tells the whole post. Same truth rules: no invented figures or promises.

## Series state and approved drafts (authorized by the owner on 2026-12-12)

The owner approved the tone of the first week and authorized the daily cron to publish it and to continue the series with this skill, with no further approval needed for new episodes.

- The series start on Monday 2026-12-14. On any earlier date (2026-12-12 and 2026-12-13) do not create or publish anything: report "series starts on 2026-12-14" and stop.
- Approved drafts for week 1 exist in Escarlet (site shift, status `draft`, no metadata). Use the postId of today's date from the list below. Read it with `content.post.get`; if it is still `draft`, that is today's post: do NOT create another one and do NOT rewrite its copy (the owner approved it). Resume it with `recipe.run` using its `postId` (see the BRAND_GROUNDING_STALE note in memory: `prepareMedia: true`, new idempotencyKey if needed), generate the images with the fixed style block, upload them, publish under the job policy and make the reel as `shift-reels-publishing` says. Only if no draft exists for today, write the post following this skill.
- Week 1 postIds (site shift): 2026-12-14 6f2bcd85-3256-4ba6-b6f9-2d2fffbf9256; 2026-12-15 ecc1ec67-d170-40f7-8012-66809591412b; 2026-12-16 114c950d-d87e-4f8e-a378-d895d1b64fb3; 2026-12-17 cf034826-14af-4d8d-b1f3-9fdc12d0d73b; 2026-12-18 221d2a35-0ce0-4b1f-95fc-ba69ae51023d; 2026-12-19 2c22e0d2-899a-45a6-b6a4-4a100b07336e; 2026-12-20 1ec94495-bf4c-4b6d-b17f-370dfe97e032. If today's post is already published or scheduled, do nothing and report it. If a day was missed, publish only today's post, never two in one day.
- Week 1 drafts: 12-14 Paso a paso (cooperativa de compras, pasos 1 y 2), 12-15 Cripto sin miedo 1 (qué es una billetera), 12-16 Shift por dentro (resolver compromisos vencidos), 12-17 Siendo dueños (comunidad de choferes), 12-18 Crónicas de 2035 (la votación de la plaza), 12-19 Paso a paso (cooperativa de compras, pasos 3 y 4), 12-20 Soñar fuerte 1 (coordinarnos con los valores de una cooperativa).
- Continuity from week 2 on, always reading `content.post.list` (query the series name) for where each series stands: Paso a paso continues the cooperative on Monday 12-21 with step 5, the first vote choosing a supplier among several options, then step 6 recognizing contributions and step 7 allying with a second community; when the case ends, announce and start the next case from the list above. Cripto sin miedo continues with lesson 2, the recovery phrase, then the order given in its section. Siendo dueños, Crónicas de 2035 and Soñar fuerte always take a new case, scene or theme not used in the last 14 days. Shift por dentro takes a new implemented capability from the status docs and merged PRs.
- Series with continuity (Paso a paso, Cripto sin miedo) are consecutive episodes of the same story, so the Escarlet originality check (`content.topic.check`, `review.status: topic_exists`, `nextAction: choose_new_topic`) flags the sibling episode with similarity 1. That is a FALSE POSITIVE (owner confirmed 2026-12-14). Prevention: give every episode a `topic` with its own wording that names the episode content, never only the case name ("Capítulo 2 de la cooperativa de compras: qué trabajo cuenta y cómo se cuida el fondo común", not "cooperativa de compras, pasos 3 y 4"). Before publishing, run `content.topic.check` with `excludePostId` set to today's post. If it still flags a sibling episode of the same series, fix it by `content.post.update` of the topic on the sibling DRAFT that is not today's post (today's post is tied to its original topic by the idempotency key and a changed topic returns `idempotency_key_content_mismatch`), recheck, and continue. This is authorized. Never publish a second post to get around it. If the match is a post of another series or an old published post, it is a real repeat: choose another angle.
- Slides carry long text rendered inside the image: check each uploaded image for misspelled or cut text before publishing, and regenerate it if needed (the image model renders long Spanish text less reliably than short text).

## Existing queue

About 37 older posts are `approved` and not published (technical changelog style, some repeating topics). Do not publish them as they are. Their fate (rewrite for Wednesday or discard) is decided by the owner.

## Maintenance

Changes to the calendar, series or rules come from the owner or the brand designer (Carlos); record them here with the date.

## Reels are separate (since 2026-12-20)

The daily cycle publishes the Instagram carousel and the X image only. It does NOT make a reel of the day's post. Reels follow their own calendar and scripts in `shift-reels-series` (Mon/Wed/Fri 19:00, separate crons). Ignore every earlier instruction in this skill or in `shift-social-content` that asks for a reel on the daily post. Register a post in `shift-social-analytics` (`add-post`) only when confirmed, as `shift-social-content` step 5 says; until then it is `programado`.

## Language

Language (owner decision 2026-12-21, from Carlos's feedback): all public Shift communication is international Spanish of Latin American base, understandable in Latin America and Spain. Tuteo, never voseo. No regional words or idioms. Universal, simple, close vocabulary, warm and natural, never institutional or corporate. Examples: "Necesitamos ayuda", "Cuando pasas por la plaza", "En nuestra calle". This applies to posts, carousels, reels (narration, captions and on-screen text), X, public replies and the marketing site. Internal chat with the team stays rioplatense.

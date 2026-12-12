---
name: shift-content-series
description: "Use when writing the daily Shift post: weekly series rules."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "content", "instagram", "series", "cron"]
    related_skills: ["shift-social-content", "shift-reels-publishing", "escarlet-mcp-content"]
---

# Shift weekly content series

## When to Use

- Every run of the daily content cron (`Shift daily content`), before choosing the topic.
- Whenever the owner or Carlos asks for a preview, a rewrite or a new episode of a series.
- Not for development, protocol or Linear work.

Persistent companion of `shift-social-content` and `shift-reels-publishing`. Decided with the owner (Phan Tom) on 2026-12-12. Load it before step 2 ("Pick the topic") of `shift-social-content`. Where this skill and step 2 disagree, this skill wins. Everything else in those skills still applies (idempotencyKey, one post per day, three channels, image style block, Carlos's design rules, retry rule).

## Why it exists

The posts from 2026-10-15 to 2026-12-11 were true and well designed, but average people did not understand what Shift is or how they would use it. Most started with a module name (timelock, indexer, deploy wizard) and read like a changelog. The fix is a weekly calendar of series, plain everyday language, and technical posts confined to one day.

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

If the day's series cannot be written (no source, stop condition), say so in the report. Never fall back to a technical post on a non technical day.

## Rules for every day

1. Language: Spanish following the Brand Kit voice from `brand.voice.get` (tú and nosotros, international neutral Spanish, no voseo). Short sentences, everyday words. Start with a human or everyday problem, then the mechanism. A reader who never heard "blockchain" must understand the post and see how they could use it in their own life. Technical terms only on Wednesday and in Tuesday's lessons, always explained with an analogy.
2. Banned without a concrete scope (Brand Kit): justo, seguro, permanente, automático, sin intermediarios, escalable. Banned always: invented numbers, percentages, savings, returns, user counts, partners, quotes, prices, token value, financial promises, contract addresses, keys, internal URLs. docs/EN and docs/ES contain figures (cost reductions, market size, ROI) and "guaranteed" or "permanent" wording: use the ideas, never copy those figures or words.
3. Do not write "ejemplo, no cliente" or similar legal sounding disclaimers. Instead the voice is open and inviting ("¿te gustaría organizarte así?", "si lo imaginas, se puede construir"). Never state that a real named community, company or person already uses Shift and never invent a testimonial: the hypothetical or 2035 framing carries it.
4. Sources: `docs/ES/**` and `docs/EN/**` (Whitepaper, README, Tokenomics, Flows, contracts/, guides/) for what Shift offers and its values; the marketing use cases in `apps/marketing/src/providers/i18n/index.ts` (10 cases: vecinos, AMPA, cooperativa de consumo, huerto urbano, club deportivo, cooperativa de trabajo, open source, colectivo creativo, co-housing, profesionales nómadas) for inspiration. Read only, from /workspace/shift. Wednesday is the exception: topics come from STATUS_REVIEW.md, IMPLEMENTATION_STATUS.md and PRs merged in the last 14 days, as in `shift-social-content`.
5. Do not name LogOS. It is an idea of the team about a possible app that gamifies community interaction, not a product to promote.
6. Do not repeat a topic or case within 14 days: `content.post.list` (query the series name) and `content.topic.check` before writing. Put the series name and its counter in the post `topic`, for example `Siendo dueños: una comunidad de choferes`, so the next run can read where the series is.
7. Still validate with `copy.validate` and keep Carlos's design rules (no decorative lines, bars or dashes in images, video or copy; videos end with the Shift logo).

## Series

### Paso a paso (Monday and Saturday)
Take a kind of organization people already know (a consumer cooperative, a building's neighbors, a parents' association, a community garden, a freelancers' collective, a sports club) and show how it would organize with Shift and what steps its members take. Order of the steps for one case: decide to start and name the community, choose how it is run (directly by an admin at first, then by community vote), define the work that counts and who verifies it, open the treasury and its spending limits, make the first decision by vote, reward the first contributions, bring in the second community or alliance. One case spans several posts (about 3 to 5 steps, one or two per post). When a case finishes, announce the next case and give its steps again. The topic carries `Paso a paso: <case>, paso N`. Monday continues where Saturday left off and the reverse.

### Siendo dueños (Thursday)
Materialization voice: the community already owns what it needs. Hypothetical apps and communities: a drivers' cooperative that owns its ride app, a neighborhood tool library, shared childcare, a local food network, a musicians' collective that splits royalties, a neighborhood solar plant. Structure: the everyday problem today, the same day as owners (who decides, who verifies, where the money goes), then one open question inviting people to imagine it or comment. Vary the cases and also use the marketing use cases.

### Crónicas de 2035 (Friday)
Short first person or scene stories written from 2035 as if everything already existed: a solarpunk society organized as a network of networks of communities that use Shift. Warm, concrete, everyday scenes (a morning vote on the plaza, a person arriving in a new city with their verified history, a repair cafe paid by the community treasury, a dispute solved by a jury of neighbors). The year is in the title or first line. No future tech hype; people, places and small decisions.

### Cripto sin miedo (Tuesday)
Goal: anyone can download a wallet, understand security practices and gain confidence in Bitcoin, Ethereum and EVM networks. Easy analogies, one idea per post, a small action the reader can take. Suggested order, continue it and note the lesson number in the topic: 1 what a wallet is (a safe you carry), 2 the recovery phrase and why nobody can ask for it, 3 types of wallet (hardware, software, browser plugins, mobile) with their trade offs, 4 how to install one without falling for fake apps, 5 a first small transaction, 6 common scams and how to spot them, 7 what the network and gas fees are, 8 Bitcoin and Ethereum and EVM networks, how they differ, 9 backups and recovery, 10 how to check an address and a transaction. Rules: no financial advice (no what to buy or sell, no price talk, no predictions, no promises); do not recommend or rank a brand. You may name the most widely trusted wallets as examples when distinguishing the four types, neutrally and with no "best". This is the one non technical day where accuracy matters as much as on Wednesday: state only facts you are sure of; if unsure, leave it out.

### Shift por dentro (Wednesday)
The technical day, the only one with module names (RevenueRouter, TreasuryAdapter, ParamController, timelock, indexer, deploy wizard). Only what is implemented according to the status docs and merged code, roadmap items labeled as such. Even here open with one sentence on what changes for a person, and explain each term the first time.

### Soñar fuerte (Sunday)
A values post: what we believe and wish for humanity at its full potential, built on the ideals of the Whitepaper (democratic self-organization, recognition of contribution, collaborative abundance, transparent governance, from artificial scarcity to abundance, time for human development). Inspiring and human, one idea, no product feature and no claim about Shift's current capabilities. Same truth rules: no invented figures or promises.

## Existing queue

About 37 older posts are `approved` and not published (technical changelog style, some repeating topics). Do not publish them as they are. Their fate (rewrite for Wednesday or discard) is decided by the owner.

## Maintenance

Changes to the calendar, series or rules come from the owner or the brand designer (Carlos); record them here with the date.

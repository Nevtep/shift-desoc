---
name: shift-community-management
description: "Use when reviewing comments and mentions on Shift posts."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "community", "comments", "instagram"]
    related_skills: ["shift-social-analytics", "shift-social-growth", "shift-content-series", "shift-protocol-capabilities"]
---

# Shift community management

First stage: the agent reads, classifies and drafts. It never publishes a reply. The owner reviews every proposed reply before anything is posted.

## Source of comments

Only what an authorized integration exposes: Escarlet (if it ever offers comments) or the Instagram Graph API with the account's own token. At the time of writing neither is connected, so the honest report is "comentarios no disponibles por integración". Never scrape or log in to read them, and never infer comments that were not read.

## Classification

Each interaction gets one class: question about Shift, technical doubt, objection, collaboration proposal, personal experience, product idea, constructive criticism, spam.

## Reply drafts

- Human, respectful, specific to the person; neutral Spanish with "tú", no voseo, no template feel.
- Answer only what Shift really does (check `shift-protocol-capabilities`). If unsure, say "lo estamos revisando" or leave it for the owner; never promise features.
- Never financial advice, prices or predictions. Do not name LogOS.
- Spam: no reply; list it so the owner can hide it.

## Output to the owner (Telegram)

For each relevant interaction: link, author handle, class, the text, the proposed reply. The owner answers "publicar", "cambiar" or "ignorar". Without a clear answer nothing is posted.

## Learning base

Append to `/opt/data/social-state/community/learning.jsonl` one line per useful interaction: date, post id, class, the need or question in one sentence, and a suggestion `reel|carousel|product|none`. Comments that can become a future reel or a product improvement are flagged; product ideas are summarized for a Linear issue only if the owner asks for it.

## Goal

Build a community interested in new forms of social organization and generate knowledge about the technology. Measure it through `shift-social-analytics`.

---
name: shift-social-growth
description: "Use when researching audiences and collaborators for Shift weekly."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "growth", "research", "community", "cron"]
    related_skills: ["shift-social-analytics", "shift-community-management", "shift-content-series", "grounded-citations"]
---

# Shift social growth

Permanent organic growth routine. It discovers and recommends; it never interacts on its own.

## Audience

People and organizations interested in: cooperativism, social and solidarity economy, regenerative economy, self-sustaining communities, permaculture, ecovillages, collaborative housing, community crowdfunding, participatory democracy, decentralization, Web3 communities with social impact, free software, solarpunk, social innovation, new forms of work organization.

Priority: Spanish-speaking Latin America, first Argentina and El Salvador, with an international view.

## Weekly routine (Saturday 10:00 America/Argentina/Cordoba)

1. Read `/opt/data/social-state/growth/registry.json` (what was already recommended) and the last analytics report.
2. Research with public sources and authorized tools only (`web_search`, `web_extract`; the account's own Insights when available). If a page blocks access, say so; do not log in anywhere or scrape behind a wall.
3. Find and record, each with a source URL and the date seen:
   - relevant accounts and organizations;
   - topics that generate conversation;
   - recurring questions and problems;
   - interesting content formats;
   - possible collaborators;
   - opportunities to explain how Shift could help (only what the contracts and the Manager really do; check `shift-protocol-capabilities`);
   - content ideas born from real needs.
4. Output of the week: **five relevant accounts** and **two concrete collaboration proposals**, when suitable candidates exist. Fewer is correct if there are fewer; never pad or invent.
5. Update the registry and do not repeat a recommendation already made. A candidate seen before can reappear only with a new fact, marked "update".
6. Send the result to the owner on Telegram (deliver origin) and hand content ideas to the next editorial planning.

## Registry (`registry.json`)

`{"accounts": {"<handle-or-url>": {"first_seen": date, "why": text, "source": url, "status": "recommended|contacted_by_owner|discarded"}}, "topics": [...], "ideas": [...]}`. Written atomically; the file is the only memory of past recommendations.

## Proposal format

Who, why they fit (one source), what we could do together (specific: joint reel, shared guide, answering a recurring question), what Shift brings, and what the owner would have to do. Nothing is sent to them by the agent.

## Never

- No mass follows, likes, promotional comments, direct messages, spam or any artificial interaction. Contact is always made by a person, after the owner approves.
- No invented accounts, figures or claims about those accounts. Cite or leave out.
- Do not promise product capabilities the contracts do not have.

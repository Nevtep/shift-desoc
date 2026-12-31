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
4. Output of the week: **up to five recommendations of quality**, fewer when fewer fit; there is no weekly quota and a week with one or none is fine; never pad or invent. Apply `## Research quality` to every card before it is proposed. Prefer real, active communities with concrete needs of coordination, governance or value distribution (cooperatives, mutuals, ecovillages, participatory-governance groups, collaborative economy, social-impact collectives, DAOs). Do not limit the search to crypto.
5. Before proposing, run `python3 /opt/shift-hermes/bootstrap/scripts/shift-community-discovery.py known` (what was already recommended and its status) and the same script with `weights` (what the owner's decisions taught). Do not repeat a recommendation; a candidate seen before can come back only with a new fact in `update_fact`.
6. Write the candidates to a temporary JSON list and run the same script with `propose --file <list>`. Each one needs: `name`, `url` (direct profile, plain https), `description` (short), `why` (concrete affinity with Shift), `collaboration` (potential, specific), `suggestion` (a personalised way to approach them, for the owner to do), `source` (https page you read), `topic`, `kind` (cooperative, mutual, ecovillage, community, collective, dao, network, ngo, foundation, company, other) and `fit` (0 to 1, your honest estimate). The script rejects the invalid ones, keeps at most five, and queues each card for the owner.
7. Do not post the cards yourself. The `community-discovery` plugin delivers them to the owner on Telegram with the buttons **Guardar** and **Descartar**, records his decision and his optional reason (his reply to the confirmation), and raises or lowers the weight of that topic and kind for the next run. Your final message is one line: how many were queued, and how many were rejected and why.
8. Hand content ideas to the next editorial planning.

## Research quality

The owner prefers fewer, better verified cards. Before a candidate is proposed:

1. **Links.** Open every link. A 404, a redirect to something else or a page that does not load is not a verified source; drop it or say it could not be checked.
2. **Main link.** The official site or institutional profile of the community. Articles, research and PDFs stay as complementary sources, never as the main link.
3. **Activity.** Look for recent evidence and state the date of the last one found. Label it **confirmed** (dated evidence in the last 12 months), **uncertain** (old or indirect evidence) or **inactive** (no evidence or an announced stop). Do not present uncertain or inactive ones as active.
4. **Contact.** Record the official contact channels and social profiles when they exist (public pages only).
5. **Potential for Shift.** Name one or more: user community of Shift, strategic ally, technology ally, research reference, outreach and networking space. Check `shift-protocol-capabilities` before calling anything a fit.
6. **Old or indirect sources.** When an organization appears through an old, secondary or indirect source (a paper, a list, a news piece), dig until you find its own site and current state before presenting it.
7. **Related communities.** Each discovery may point to others (federations it belongs to, members, partners). List them in the card for future weeks; they are leads, not recommendations, until researched.
8. **Approach.** Suggest first learning their experience, their difficulties and their processes. Do not open with solutions, workshops or collaboration offers.
9. **Kinds of statement.** Keep apart, in every card and report: a **verified fact** (read in a source, with its date), a **hypothesis** (ours, said as such), **institutional activity** (assemblies, meetings, news), **technological activity** (releases, commits, deployments) and **historical background** (old or past experiences, never presented as current). When two sources disagree, say so; do not choose silently.
10. **What we can learn from this community.** Every card and report closes with a short section of that name: findings backed by sources, and **open questions** adapted to that community, to understand its experience, needs, difficulties and lessons, and to test Shift's hypotheses and find needs we are not covering. Orientation, not a script: on funding and contribution (how much each member puts in), on settling disagreements, on recognising the people who maintain what is shared, on governance tools tried and dropped, on what failed when a model was moved to another place and why. These questions are for us to learn; the first contact never turns them into a questionnaire or an offer.

## Registry (`registry.json`)

Owned by `shift-community-discovery.py`; the skill's shape is kept: `{"accounts": {"<host/path>": {"first_seen": date, "why": text, "source": url, "status": "recommended|saved|discarded|contacted_by_owner"}}, "topics": [...], "ideas": [...]}` plus `weights`, `decisions` and a delivery outbox. Written atomically under a lock; the file is the only memory of past recommendations. Never edit it by hand and never write a parallel store.

## Proposal format

Who, why they fit (one source), the activity label with the date of the last evidence, the contact channels, their potential roles for Shift, what we could do together (specific: joint reel, shared guide, answering a recurring question), what Shift brings, and what the owner would have to do. The first step is always to learn from them. Nothing is sent to them by the agent.

## Never

- No mass follows, likes, promotional comments, direct messages, spam or any artificial interaction. Contact is always made by a person, after the owner approves.
- No invented accounts, figures or claims about those accounts. Cite or leave out.
- Do not promise product capabilities the contracts do not have.

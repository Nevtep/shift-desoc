---
name: shift-social-analytics
description: "Use when measuring Shift posts and writing the weekly report."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "analytics", "instagram", "report", "cron"]
    related_skills: ["shift-reels-series", "shift-social-growth", "shift-community-management", "shift-content-series"]
---

# Shift social analytics

Real numbers only. The store is a JSON file driven by `/opt/shift-hermes/bootstrap/scripts/shift-social-analytics.py` (state in `/opt/data/social-analytics/store.json`). Read its docstring for the commands: `add-post`, `snapshot`, `due`, `followers`, `report`.

## Hard rules

- Never invent a metric. A value that was not reported is null and the report says "no disponible". A real zero stays 0. The two are different.
- Each snapshot records its source: `insights` (Instagram Insights / Graph API), `escarlet` (a statistic Escarlet exposes) or `manual` (the owner read it in the app and told you).
- Do not estimate from likes, do not carry a number from another post, do not round a gap into a zero.

## What is recorded per post

Publication date and hour, format, series, topic, opening type, duration, reach, views, reach among non-followers, average watch time, retention, likes, comments, shares, saves, profile visits, followers gained. Per account: followers over time.

## Measurement windows

24 h, 72 h, 7 d and 30 d after publication, once per window. `due` lists what is pending. Register every published post with `add-post` at the moment you publish it (from `shift-content-series` and `shift-reels-series`), including series, topic, opening and duration.

## Where the numbers come from today

The Escarlet MCP does not expose statistics or insights (checked 2026-12-20: no capability for it). No Instagram Graph API token exists in the environment. So today every window stays pending unless the owner pastes the figures from the Instagram app (source `manual`). Say that in the report; do not hide it. When Escarlet or a Meta token appears, add the call here and keep the same store.

## Weekly report (Sunday 20:00 America/Argentina/Cordoba, to Telegram)

Sections: 1 growth summary, 2 posts and reels made, 3 results by series and format, 4 best performing, 5 worst performing, 6 learnings and possible explanations, 7 relevant questions and comments (from `shift-community-management`), 8 communities and collaborators found (from `shift-social-growth`), 9 recommendations for next week, 10 technical state of the automations (each cron: last run and result, reels states, what is blocked).

Run `report` for sections 1 to 5, then add the narrative. Judge results in proportion to reach and to the age of each post (a post of 6 hours is not compared with one of 7 days). Always say the sample size.

## Baseline and experiments

First 30 days are a baseline: no definitive conclusions from small samples. Calendar and brand rules stay fixed. You may experiment progressively with openings, duration, narrative and hours inside the stated goals and note each experiment and its result. Structural changes (days, frequency, series, channels) need the owner's approval.

## Measurement cron (daily 10:00)

A daily cron owns the 24 h, 72 h, 7 d and 30 d windows; the Sunday report only reads them. It runs `shift-social-analytics.py due`, takes only what Escarlet or an authorized Instagram integration really returns for each due post, and records each with `snapshot --source`. If no source returns a metric, it records nothing and reports `no disponible`; it never estimates. It also records the follower count when a source exposes it.

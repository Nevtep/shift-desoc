---
name: shift-social-analytics
description: "Use when measuring Shift posts and writing the weekly report."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.1"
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

24 h, 72 h, 7 d and 30 d after publication, once per window. `due` lists what is pending. Register a post with `add-post` only once its publication is confirmed (`content.post.get` says `published` for the channel; for Instagram it is also listed by `shift-instagram-meta.py media`). Until then it is `scheduled` and is not registered. Register from `shift-content-series` and `shift-reels-series`, including series, topic, opening and duration.

## Where the numbers come from today

Instagram numbers come only from the read-only adapter `/opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py` (source `insights`). The Escarlet MCP does not expose statistics. Never print, ask for or pass credentials: the adapter reads its own token from the server environment; if it says the token is missing or invalid, report that message and stop.

X stays separate. Nobody has access to X statistics: every X window (`<postid>:x`) is reported as `no disponible` with the reason `no hay acceso a estadísticas de X`. Do not assume access, do not estimate, do not copy an Instagram number.

A post stored without a permalink is matched by the adapter only through its `caption_start` (at least 12 normalized characters; the first 40 count) and a publication time within 6 hours, and only when the format agrees with the media (carousel or image: FEED; reel: REELS). Matching is one-to-one across all unlinked posts: a post with several candidates, or whose media is also a candidate of another post, stays `unmatched`. A post without `caption_start` is never matched and is reported as `sin caption_start`; the series name is never a key. When you `add-post` an Instagram post, always pass `--caption-start` (the first 40 characters of the caption as published). For a post that has none, bind it by hand and auditably: `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py link --post <store key> --media-id <id>` (the id must be in the newest media Meta returns). When Meta's real time replaces `published_at`, the original is kept once in `scheduled_at`.

A window read long after it ended is a late read: Meta returns the totals up to the moment of the read, never the value at 24 h. The daily cron reads each window within 24 h of its end, so a read is late only when it comes more than 30 h after the window end (30 h = 24 h of cron cadence plus slack). The snapshot records the real `taken_at`, `window_ends_at` and `late: true`, and the report says `lectura tardía` and keeps it out of the averages. Never present it as the value at the window and never invent a historical metric.

## Weekly report (Sunday 20:00 America/Argentina/Cordoba, to Telegram)

Sections: 1 growth summary, 2 posts and reels made, 3 results by series and format, 4 best performing, 5 worst performing, 6 learnings and possible explanations, 7 relevant questions and comments (from `shift-community-management`), 8 communities and collaborators found (from `shift-social-growth`), 9 recommendations for next week, 10 technical state of the automations (each cron: last run and result, reels states, what is blocked).

Run `report` for sections 1 to 5, then add the narrative. Judge results in proportion to reach and to the age of each post (a post of 6 hours is not compared with one of 7 days). Always say the sample size.

## Baseline and experiments

First 30 days are a baseline: no definitive conclusions from small samples. Calendar and brand rules stay fixed. You may experiment progressively with openings, duration, narrative and hours inside the stated goals and note each experiment and its result. Structural changes (days, frequency, series, channels) need the owner's approval.

## Measurement cron (daily 10:00)

A daily cron owns the 24 h, 72 h, 7 d and 30 d windows; the Sunday report only reads them. Its text is versioned in `hermes-bootstrap/cron/shift-daily-measurements.prompt.md`. The run is, in this order:

1. `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py check`
2. only if `check` returns `ok: true`: `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py track` (records the due Instagram windows from the adapter; reports `recorded`, `unmatched`, `not_yet`, `errors`)
3. `python3 /opt/shift-hermes/bootstrap/scripts/shift-social-analytics.py due` (Instagram windows still pending; X is listed apart)

If `check` is not ok, skip `track`, report the problem it names and what stays pending. X windows are reported as `no disponible` (`no hay acceso a estadísticas de X`). Late reads are reported as `lectura tardía`. Nothing is estimated and no credential is printed.

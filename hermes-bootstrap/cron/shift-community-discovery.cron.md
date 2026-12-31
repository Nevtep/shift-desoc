# Shift weekly community discovery (agent cron, Saturdays 10:00)

Versioned definition of the live job `d287eea8df00` ("Shift crecimiento orgánico semanal"). This repository does not edit the live job: Claudio installs this text at the next rebuild (or the owner replaces the prompt by hand). Nothing here changes the schedule, the model or the delivery.

| Field | Value |
| --- | --- |
| id | `d287eea8df00` |
| name | `Shift crecimiento orgánico semanal` |
| schedule | `0 10 * * 6` (the container runs with `TZ=America/Argentina/Cordoba`) |
| skills | `shift-social-growth`, `shift-community-management`, `grounded-citations` |
| mode | agent (an LLM researches public sources); delivery is the `community-discovery` plugin, not this job's reply |

## What changed from the previous prompt

The previous prompt asked for "five relevant accounts and two concrete collaboration proposals" in free text. The recommendations now go through `shift-community-discovery.py propose`, which validates, ranks by the owner's learned weights, keeps at most five, refuses anything already seen without a new fact, and queues one Telegram card per account with the buttons Guardar and Descartar. Only the Community Manager (`SHIFT_COMMUNITY_MANAGER_ID`) can press them. The collaboration proposals are a field of each card (`collaboration`, `suggestion`), not a separate list.

## Prompt (copy exactly)

```
Run the weekly Shift community discovery following skill shift-social-growth. First run `python3 /opt/shift-hermes/bootstrap/scripts/shift-community-discovery.py known` and `... weights` to see what was already recommended and what the Community Manager prefers. Research real, active communities and organizations with concrete coordination, governance or value-distribution needs, not only crypto, using public sources (web search and page extraction) and cite a source URL for every account. Build up to five candidates (fewer if fewer are good; never invent) with name, direct profile link, short description, concrete reason of affinity with Shift, collaboration potential, a personalised interaction suggestion, source, topic, kind and fit, and send them with `shift-community-discovery.py propose`; do not repeat an account unless you bring a new fact (`update_fact`). The script queues the cards and the Community Discovery plugin delivers them with the buttons Guardar and Descartar; do not paste the candidates into your own reply. Then list content ideas born from real needs, and follow shift-community-management: say whether comments are available through an authorized integration; if not, say 'comentarios no disponibles por integración'. No follows, likes, comments, DMs or any interaction on any network, and no Meta call.
```

## Install (Claudio, at the rebuild)

Replace the prompt of the existing job; do not create a second one. Check the real flags first with `hermes cron edit --help`, then:

```
hermes cron edit d287eea8df00 --prompt "<the text above>"
hermes cron list
```

Expected: the job keeps its schedule `0 10 * * 6`, its three skills and its next run (Saturday 10:00 Córdoba). This repository does not run that command.

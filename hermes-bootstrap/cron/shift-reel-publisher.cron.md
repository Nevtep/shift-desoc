# Shift reel publisher (no-agent cron, every 5 minutes)

Versioned definition. This repository does not create the live job: the owner or Claudio creates it by hand (`docs/instagram-reels-publishing.md`, Runbook 2). It is created **paused** and stays paused until the first controlled publication.

| Field | Value |
| --- | --- |
| name | `Shift reel publisher` |
| schedule | `*/5 * * * *` (the container runs with `TZ=America/Argentina/Cordoba`; an every-5-minutes expression does not depend on the zone; `hermes cron create` has no timezone option) |
| mode | `--no-agent`: no LLM, no tokens; the script is the job |
| script | `shift-reel-publisher-tick.sh`, installed to `/opt/data/scripts` by `bootstrap.sh` (it installs every `shift-*.sh`); it runs `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py advance` |
| delivery | `--deliver telegram`; empty stdout is silent, and the script prints nothing only for a clean tick (exit 0) that waits or reports the flag off; any non-zero exit of `advance` is printed in full (or `exited with exit N and printed nothing`) and keeps its exit code, so a real failure always reaches Telegram |
| created | `--paused` |

## Create (paused)

```
hermes cron create '*/5 * * * *' --name 'Shift reel publisher' --no-agent --script shift-reel-publisher-tick.sh --deliver telegram --paused --paused-reason 'until the first controlled publication (SHI-373)'
```

## Resume / pause

```
hermes cron list
hermes cron resume <job id>
hermes cron pause <job id>
```

`advance` writes nothing new to Meta while `META_PUBLISH_ENABLED` is not `true`; it still reads back and registers reels that are already published.

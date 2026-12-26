# Shift Hermes on AWS

One Graviton EC2 host runs `docker-compose.hermes.yml` unchanged.

- **No inbound ports.** Shell and dashboard go through SSM Session Manager.
- **Secrets** live in SSM Parameter Store (`/shift/hermes/*`, SecureString) and
  are rendered to a root-only `.env.hermes` on each boot/update.
- **State** (Docker data-root: image, `hermes_data`, `shift_workspace`) lives on
  a separate encrypted gp3 volume with daily snapshots (7 kept) and a
  snapshot-on-delete policy, so replacing the instance keeps Hermes memory,
  cron jobs and worktrees.

## Prerequisites (local)

```bash
brew install awscli jq
brew install --cask session-manager-plugin
aws configure sso   # or aws configure
```

Set `AWS_PROFILE` / `AWS_REGION` as needed (default region: `us-east-1`).

## Deploy

```bash
infra/aws/hermes/put-secrets.sh --dry-run  # shows what would change, writes nothing
infra/aws/hermes/put-secrets.sh            # writes only new/changed keys; generates dashboard creds
infra/aws/hermes/deploy.sh devops/hermes-aws   # git ref to run; default main
infra/aws/hermes/connect.sh logs           # watch first boot (~10-15 min)
```

## Operate

```bash
infra/aws/hermes/connect.sh hermes      # bash inside the gateway container
infra/aws/hermes/connect.sh dashboard   # http://127.0.0.1:9119
infra/aws/hermes/connect.sh shell       # host shell; `sudo shift-hermes ps|logs|...`
ssh shift-hermes                        # after ssh-setup.sh (see Operators)
infra/aws/hermes/update.sh [git-ref]    # pull, re-sync secrets, rebuild, restart
                                        # (a deleted ref falls back to main)
```

Every `up` first runs the one-shot `fix-ownership` service, which re-chowns
`/opt/data/logs` to the `hermes` user. A root-owned `agent.log` (from a root
`docker exec ... hermes`, or a root-side rotation) would otherwise crash-loop
the gateway and stop the cron scheduler. Still prefer `docker exec -u hermes`.
The gateway healthcheck runs as root, so it calls `/opt/hermes/bin/hermes`, the
image's shim that drops to `hermes`; never point it at the venv binary.

Inside the container, finish the one-time steps from `README-HERMES-RUNTIME.md`
(check `hermes mcp test linear`, run `install-loop.sh`, then `doctor.sh`).

Rotate a secret: re-run `put-secrets.sh` (or `aws ssm put-parameter --overwrite`),
then `update.sh`.

`META_ACCESS_TOKEN` (Meta Graph API token for the read-only Instagram adapter) uses
the same path: put it in your local `.env.hermes`, run `put-secrets.sh --dry-run`,
then `put-secrets.sh`, then `update.sh`. Only the `init` service receives it; bootstrap
writes it to the 0600 `/opt/data/.env`. `META_APP_ID` and `META_APP_SECRET` (the app that
issued the token) use the same path and end in the 0600 `/opt/data/.meta-app.env`, which
Hermes does not load. See `docs/instagram-meta.md`.

`SHIFT_COMMUNITY_MANAGER_ID` (numeric Telegram id of the community manager, not a secret) uses
the same path and replaces the hand-edited `SHIFT_REEL_APPROVER_ID`. Bootstrap copies it to
`/opt/data/.env` as it is and never touches the old line. The shared resolver
(`hermes-bootstrap/scripts/shift-community-manager.py`) decides: the old name counts only while
the new one is not set; if both are set and differ, or the new one is not a plain number, nobody
is authorised and the editorial plugins stay inactive with a warning, while Hermes keeps running.
So load the id that is on the server today. To change the person later, remove the old line
first. To check without printing other keys:
`docker exec -u hermes shift-hermes grep -E '^SHIFT_(COMMUNITY_MANAGER|REEL_APPROVER)_ID=' /opt/data/.env`.

`META_PUBLISH_ENABLED` (`true` or `false`, not a secret, default `false`) uses the same path and
ends in `/opt/data/.env`. Every deploy writes it, so a value edited by hand on the server does not
last. To turn it off, load `false`: an empty value is not uploaded. Activation and rollback:
`docs/instagram-reels-publishing.md`, Runbooks 5 and 6.

`SHIFT_REEL_MEDIA_BUCKET` (`<region>/<bucket>`, not a secret) is written to SSM by
`deploy-reel-media.sh`, not by `put-secrets.sh`: do not put it in `.env.hermes`. That script creates a
separate stack, `shift-hermes-reel-media`: a private bucket from which Meta downloads each reel while it
is published, and the permission of the host to put, get and delete objects under `reels/`. It does not
touch the `shift-hermes` stack. Run it with `--dry-run` first, then `update.sh`. To undo it: delete that
stack (the bucket must be empty) and remove the line from `/opt/data/.env`; the publisher then refuses
to start and says why.

`GEMINI_API_KEY`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE_ID`, `MYCELIA_REELS_TTS_PROVIDER` and
`MYCELIA_TELEGRAM_TTS_PROVIDER` use the same path. The three `GEMINI_*` values end in the 0600
`/opt/data/.env.gemini-tts`, which Hermes does not load; the selectors end in `/opt/data/.env`.
Contract, activation and rollback: `docs/gemini-tts-config.md`.

## Engram memory

Hermes owns its memory store (`/opt/data/.engram`, on the `hermes_data` volume)
and learns from every merge itself (`shift-post-merge-learning`). Development
happens mainly in its dev loop, so most learnings never leave the host.

Memories **never go through git**: `.engram/` is gitignored except
`config.json` (the project name). Chunks carry verbatim prompts and local
paths, are gzipped (invisible to PR diffs and to the gitleaks pre-commit hook),
would stay forever in public history, and importing them from `main` would let
any merged PR write into the autonomous agent's memory.

For an occasional, important learning from a local session, an operator runs:

```bash
bash infra/aws/hermes/sync-engram.sh
```

It exports new local `shift-desoc` memories, builds a bundle with
`engram-sanitize.py` (prompts dropped, session paths blanked, the full decoded
payload scanned for credentials), scans it again with gitleaks, shows what will
be sent, asks for confirmation, and imports it over SSM-tunnelled SSH. Sent
chunk ids are kept in `.engram/.pushed-to-hermes` (local only). Requires
`engram` (same version as `ENGRAM_VERSION`), `python3`, `gitleaks` and operator
SSH access.

If a chunk is flagged, remove the memory locally (`engram delete <id> --hard`),
discard that never-sent chunk so it stops blocking later syncs
(`python3 infra/aws/hermes/engram-sanitize.py --src .engram --discard <chunk>`),
and run the sync again.

### Upgrade Engram

`ENGRAM_VERSION` in SSM wins over the default in the compose file, so merging a new
pin changes nothing on the host until the parameter changes too.

1. On the host (`connect.sh shell`), with Hermes running, back up the store and keep the
   directory it prints after `backup:`. This runs the script from `origin/main`, so it
   works before the update and does not touch the checkout:

   ```bash
   sudo docker exec -u hermes -w /workspace/shift shift-hermes bash -o pipefail -c 'git fetch -q origin main && git show origin/main:hermes-bootstrap/scripts/shift-engram-store.sh | bash -s backup'
   ```

   Never copy `engram.db` by itself: recent memories live in `engram.db-wal`.
2. On your machine, set `ENGRAM_VERSION` in your local `.env.hermes`, run `put-secrets.sh --dry-run`
   (it shows `would update ENGRAM_VERSION (old -> new)`), then `put-secrets.sh`.
3. `update.sh main`, also from your machine.
4. On the host, verify with the directory of step 1. `check` fails if a memory or a
   session of the backup is missing, or a memory was deleted or emptied:

   ```bash
   sudo docker exec -u hermes shift-hermes engram version
   sudo docker exec -u hermes shift-hermes bash /opt/data/scripts/shift-engram-store.sh check <dir>
   ```
5. Before the next `sync-engram.sh`, upgrade `engram` on your machine to the same version.

### Roll Engram back

First go back to the previous version and keep the store: set the old `ENGRAM_VERSION`
in `.env.hermes`, `put-secrets.sh`, `update.sh`. Nothing learned since the upgrade is
lost. Rehearsed for 3.8.0 -> 3.4.0 on a copy of the real store (2026-12-22): 3.4.0
reads and writes it, and 3.8.0 then reads what 3.4.0 saved. Engram itself does not
promise downgrades, so rehearse it again for other versions.

Restore the backup only if the store itself is damaged or the old version cannot open
it: **every memory saved after the backup leaves the live store**. On the host
(`connect.sh shell`), with the gateway stopped:

```bash
sudo shift-hermes stop gateway
sudo docker run --rm --network none -u 10000:10000 -v shift-hermes_hermes_data:/opt/data --entrypoint bash shift-hermes:local /opt/data/scripts/shift-engram-store.sh restore <dir> --yes
sudo shift-hermes start gateway
```

`start` also runs `init` again. The restore verifies the backup first, refuses when it
finds the store open, checks the result, and keeps the current store in
`/opt/data/.engram/replaced-<time>/` instead of deleting it (`as-found/` holds every file
exactly as it was, which is what a recovery of a damaged store needs).

Tests: `bash infra/aws/hermes/tests/engram-sanitize.test.sh` (set `ENGRAM_BIN`
for the real-import case), `bash infra/aws/hermes/tests/sync-engram.test.sh` and
`bash hermes-bootstrap/tests/engram-store.test.sh` (also takes `ENGRAM_BIN`).

## Operators (SSH with sudo)

Each person gets an IAM user in the stack's operators group (SSM/SSH to this
instance only, plus reading the dashboard password) and a personal Linux
account with sudo and docker. SSH rides on SSM: no port 22 is open.

Admin, once per person (needs their **public** key):

```bash
GROUP=$(aws cloudformation describe-stacks --stack-name shift-hermes \
  --query "Stacks[0].Outputs[?OutputKey=='OperatorsGroupName'].OutputValue" --output text)
aws iam create-user --user-name carlos
aws iam add-user-to-group --group-name "$GROUP" --user-name carlos
# Console password so they can use `aws login` (or create an access key):
aws iam create-login-profile --user-name carlos --password '<temporary>' --password-reset-required
infra/aws/hermes/add-operator.sh carlos carlos.pub
```

Operator, on their machine (repo checkout, AWS CLI, session-manager-plugin):

```bash
aws login                                     # as their IAM user, region us-east-1
infra/aws/hermes/ssh-setup.sh --user carlos   # writes ~/.ssh/config
ssh shift-hermes
sudo shift-hermes exec -u hermes gateway bash # act as the agent user
```

Remove access: `add-operator.sh --remove carlos` and remove the IAM user.
After an instance replacement: `add-operator.sh --reapply`.
`ec2-user` stays as the admin break-glass account (`ssh-setup.sh` without `--user`).

## Cost (us-east-1, on-demand, approx.)

`t4g.xlarge` ~US$98/month + 130 GiB gp3 ~US$10/month + snapshots. Use
`INSTANCE_TYPE=t4g.large deploy.sh` to halve compute if 8 GiB RAM is enough.
LLM usage is billed separately by the model provider and is usually the
dominant cost: tune `SHIFT_LOOP_MINUTES`.

## Teardown

```bash
aws cloudformation delete-stack --stack-name shift-hermes
```

The data volume is snapshotted before deletion; SSM parameters are kept.

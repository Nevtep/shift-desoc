# Gemini TTS configuration (SHI-402)

How the Gemini speech settings reach Hermes, what the speech adapter can rely on, and how to activate and roll back each channel. This covers configuration only. The adapter, the voice direction and the quality checks are Mycelia's work in the same issue. Changing a selector changes the voice of that channel at once.

## Contract

| Variable | Secret | Default | Where the adapter reads it |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | none | `/opt/data/.env.gemini-tts` |
| `GEMINI_TTS_MODEL` | no | `gemini-3.8-flash-tts` | `/opt/data/.env.gemini-tts` |
| `GEMINI_TTS_VOICE_ID` | private | none | `/opt/data/.env.gemini-tts` |
| `MYCELIA_REELS_TTS_PROVIDER` | no | `qwen3` | `/opt/data/.env` |
| `MYCELIA_TELEGRAM_TTS_PROVIDER` | no | `zonos3` | `/opt/data/.env` |

Rules for the adapter:

- **Paths.** Use the absolute `/opt/data` paths. Under a Hermes profile `HERMES_HOME` is `/opt/data/profiles/<name>`, which has neither file.
- **Format.** One `KEY=value` per line, no quotes. Parse it; do not `source` it.
- **Selectors.** Reels accepts `qwen3` or `gemini`. Telegram accepts `zonos3` (with its Piper fallback) or `gemini`. Bootstrap always writes one of those: an empty or invalid value becomes the current provider, and an invalid one also logs a `WARN`. If the line is missing, use the default.
- **Missing credentials.** `.env.gemini-tts` exists only after a key has been loaded, and the voice id may be missing. With `gemini` selected and either one missing, treat it as a synthesis error of that channel.
- **The key stays inside the synthesiser.** Do not export it, pass it as an argument, log it or put it in an error message. Send it in the `x-goog-api-key` header, not in the URL.
- **Time.** Telegram makes two attempts of 25 s, inside the 85 s of the say script; reels make three of 90 s.
- **`tts.provider` does not change.** Hermes keeps calling `mycelia-voice` (`shift-mycelia-voice-say.sh`), within the time limits in `managed-keys.yaml`. The Telegram selector is applied inside that command.

Adding a provider name, renaming a variable or moving a file changes this contract: agree on it in SHI-402 first, then update `bootstrap.sh`, this page and `hermes-bootstrap/tests/gemini-tts-wiring.test.sh` together.

## Who can see the key

`.env.hermes` → `put-secrets.sh` → SSM `SecureString` → Compose, `init` service only → `/opt/data/.env.gemini-tts` (0600). The gateway, its environment and the agent terminals never receive it.

The file belongs to the `hermes` user, and agent terminals run as that same user. File mode alone does not stop a terminal from opening it. The owner gate does: it treats the file as a secret and asks the owner before a command reads it. Claude Code runs as a separate process and is not covered by that gate.

## Activate

`update.sh` restarts Hermes. Do not run it before the supervised publication of 2026-12-25 19:00 (Córdoba) has finished.

1. Merge and deploy the adapter, with both selectors still on the current providers.
2. The owner sets `GEMINI_API_KEY` and `GEMINI_TTS_VOICE_ID` in `.env.hermes`. The voice must belong to the same Google project as the key.
3. Load and apply:

   ```bash
   infra/aws/hermes/put-secrets.sh --dry-run
   infra/aws/hermes/put-secrets.sh
   infra/aws/hermes/update.sh
   ```

4. Check without printing values:

   ```bash
   docker exec -u hermes shift-hermes stat -c '%a %U' /opt/data/.env.gemini-tts      # 600 hermes
   docker exec -u hermes shift-hermes cut -d= -f1 /opt/data/.env.gemini-tts          # the three names
   docker exec -u hermes shift-hermes grep _TTS_PROVIDER= /opt/data/.env             # qwen3 and zonos3
   ```

   `update.sh` does not refresh the reels runtime. Before reels use a new version, copy it. This replaces the code of the live runtime, so run it only when no reel is being made:

   ```bash
   docker exec -u hermes shift-hermes python3 /opt/shift-hermes/bootstrap/reels/scripts/reels_env.py sync
   ```

5. Validate one channel with the adapter's own test command. Then set only that channel's selector to `gemini` and repeat step 3. The dry run shows the change, for example `MYCELIA_TELEGRAM_TTS_PROVIDER (zonos3 -> gemini)`.
6. Repeat step 5 for the other channel when it is ready.

## Roll back

One channel: set its selector to `qwen3` (reels) or `zonos3` (Telegram) in `.env.hermes`, then repeat step 3. Write the value: `put-secrets.sh` skips empty keys and never deletes a parameter, so a blank or removed line leaves `gemini` in SSM. The other channel is not affected. A reel whose audio changes needs a new review.

Remove the key, after both channels are back on the current providers:

1. Revoke it in Google AI Studio. This is what makes it useless.
2. Clear it in `.env.hermes` and delete the parameter: `aws ssm delete-parameter --name /shift/hermes/GEMINI_API_KEY`.
3. Run `update.sh`, then delete the file, which bootstrap does not remove: `docker exec -u hermes shift-hermes rm /opt/data/.env.gemini-tts`.

To rotate the key, change it in `.env.hermes` and repeat step 3 of the activation.

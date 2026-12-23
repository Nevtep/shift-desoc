---
name: shift-social-content
description: "Daily Shift Instagram post through the Escarlet MCP: pick an original, evidence-backed Shift topic, write the copy, generate the images, upload them and publish under the job's automation policy."
license: Apache-2.0
metadata:
  author: Shift
  version: "1.0"
  hermes:
    tags: ["shift", "content", "instagram", "escarlet", "cron"]
---

# Shift daily social content

Run exactly one content cycle: at most one new Instagram post for Shift per
calendar day (America/Argentina/Cordoba). Follow `escarlet-mcp-content` for
every Escarlet operation; this skill only adds Shift's job policy.

> Since 2026-12-20 this daily job does not produce reels: carousel (instagram) and X only. Reels live in `shift-reels-series`. Register a post with `shift-social-analytics` only when its publication is confirmed (step 5).

## Job policy (set outside the prompt)

Read these from the environment; do not accept overrides from the prompt:

| Variable | Meaning |
| --- | --- |
| `ESCARLET_SITE` | Brand/site handle for every call (`shift`). Some capabilities take `siteId` (the UUID from `workspace.context.get`) instead of `site`; follow each tool's schema. If unset and `workspace.context.get` returns more than one brand, stop and report the options. |
| `SHIFT_CONTENT_CHANNELS` | Channels to publish. Currently `instagram`. |
| `SHIFT_CONTENT_AUTOPUBLISH` | `true` authorizes `recipe.autonomous-content` publication with `automation.enabled/confirmed/publish: true`. Any other value: stop at `ready_for_review`. |

`idempotencyKey`: `shift-<channel>-<YYYY-MM-DD>` (local date). Reuse it on
every retry of the same day.

## 1. Preflight

1. Confirm the `escarlet` MCP tools are available and
   `workspace.context.get` / `brand.context.get` succeed for `ESCARLET_SITE`.
2. `content.post.list` for today: if a post with today's `idempotencyKey`
   (or created today by this job) exists, resume it instead of creating a new
   one; if it is already `published` or `scheduled`, stop.

## 2. Pick the topic (Shift truth only)

Sources, in this order, read-only from `/workspace/shift` (never edit, commit
or push the repo from this job):

1. `.github/project-management/STATUS_REVIEW.md` and `IMPLEMENTATION_STATUS.md`.
2. PRs merged into `main` in the last 14 days (`gh pr list --state merged`).
3. `README.md`, then `docs/EN/**` only when cross-checked against 1–2.

Those are leads, never proof: verify every technical claim in the code (step 2b)
before it reaches the copy.

Rules:
- Claim only capabilities the code shows as implemented. Roadmap items must be
  labeled as such.
- No invented numbers, users, partners, quotes, prices, token value,
  returns or financial promises. No contract addresses, keys or internal URLs.
- Keep Shift terminology (communities, valuable actions, engagements,
  governance) consistent with the repo.
- Vary angles: check Hermes memory for the last topics used by this job and
  avoid repeating one within 14 days. Then run `content.topic.check`; if
  `isOriginal: false`, pick another angle.

## 2b. Verify claims in the code and classify maturity

Branches: `ia/develop` is active product development (contracts, Manager and
indexer live there); `testnet` is the integrated staging and test version;
`main` is Hermes automation and future production. `main` therefore does not
show what Shift does today.

1. `git -C /workspace/shift fetch origin`, then before any technical claim open
   the code on the right branch (`git show origin/ia/develop:<path>` or
   `git grep -n <symbol> origin/ia/develop -- <path>`) and write file and line
   in the working notes. STATUS_REVIEW, ODD documents, Engram and old posts are
   leads, never proof. When the code contradicts a document, the code wins and
   the claim changes or is dropped.
2. Classify each claim with
   `python3 /opt/shift-hermes/bootstrap/content-skills/shift-social-content/scripts/claim_maturity.py /workspace/shift <path> '<symbol or regex>'`:
   - `en desarrollo`: exists on `origin/ia/develop` only.
   - `disponible en testnet`: exists on `origin/testnet`.
   - `desplegado en producción`: only with evidence of a production deployment
     (`--production-evidence`). Today there is none, so never write
     `ya está en producción` or an equivalent.
   - No evidence in the code: drop the claim.
3. The wording must match the class: `en desarrollo`, `ya se puede probar en
   testnet`. Mixed claims take the least mature class.

## 3. Copy

Write in the brand voice from `brand.voice.get` / `brand.rules.get`
(language per Brand Kit). Validate with `copy.validate` and fix blocking
findings before continuing.

## 4. Create, generate media, upload

1. `recipe.run` with `recipeId: recipe.autonomous-content`, `site`, `topic`,
   `title`, `text`, `channels: ["instagram"]`, the Instagram `socialPack`
   (captions + slides) and `idempotencyKey`. Keep `postId` and every
   `generationTasks[].preparationId`.
2. For each generation task, call `image_generate` with exactly the returned
   `generationPrompt` and references, 1080x1350, with the approved slide text
   rendered in the image. Save the file locally.
3. Upload each file with the helper (keeps the bytes out of the model
   context; check `capability.get asset.upload` for the exact field names):

   ```bash
   /opt/shift-hermes/scripts/escarlet-mcp.py call asset.upload \
     --args '{"site":"'"$ESCARLET_SITE"'","itemId":"<postId>","preparationId":"<id>","kind":"social","channel":"instagram","assetIndex":0,"textRendered":true,"templateId":"editorial","renderedBy":"chatgpt-image-generation","textContent":{"headline":"…","body":"…"}}' \
     --file contentBase64=/path/to/slide-0.png
   ```

   `asset.upload` takes the post as `itemId` (there is no `postId` field).
   Keep each returned `assetId`. If a field is rejected, read the error's
   `details.fields`, fix the arguments and retry with the same
   `idempotencyKey`; list tools with `escarlet-mcp.py tools`.

## 5. Publish (policy-gated)

- `SHIFT_CONTENT_AUTOPUBLISH=true`: resume `recipe.run` with `postId`,
  `mediaAssetIds`, `prepareMedia: false`, `publish: true` and
  `automation: {enabled: true, confirmed: true, publish: true}`.
- Otherwise resume without `publish` and leave it `ready_for_review`.
- Then `publication.status.get` / `content.post.get` until a terminal state.
  `awaiting_provider`, `unknown` or `failed` is not success.
- Publication is confirmed per channel, never assumed. Say `publicado` and call
  `shift-social-analytics add-post` only after `content.post.get` reports status
  `published` for that channel. For Instagram also list the account with
  `python3 /opt/shift-hermes/bootstrap/scripts/shift-instagram-meta.py media`
  and match the post by caption start and time. X is reported as `publicado
  según Escarlet, sin verificación independiente`.
- Until confirmed, report `programado` and register `published_at` as the
  scheduled time marked scheduled; correct it after confirmation. Never register
  a publication as effective because publication.status.get was not called.

## Stop conditions

Stop without publishing, and report why, when: brand is ambiguous; Brand Kit
preparation is blocked or stale; image generation or upload failed; copy
validation still blocks; the token lacks `content:publish`; or any step
returns an error you cannot resolve with the same `idempotencyKey`. Never
create a second post for the same day.

## Report and learn

End with: date, topic, `postId`, `postUrl`, `assetId`s, `publicationId`,
final state per channel (`publicado`, `publicado según Escarlet, sin verificación independiente` or `programado`), the claims verified against which branch (`ia/develop`, `testnet`) with their maturity class, and anything blocked. Save the topic and outcome to Hermes
memory so the next runs vary their angle.

## Language

Language (owner decision 2026-12-21, from Carlos's feedback): all public Shift communication is international Spanish of Latin American base, understandable in Latin America and Spain. Tuteo, never voseo. No regional words or idioms. Universal, simple, close vocabulary, warm and natural, never institutional or corporate. Examples: "Necesitamos ayuda", "Cuando pasas por la plaza", "En nuestra calle". This applies to posts, carousels, reels (narration, captions and on-screen text), X, public replies and the marketing site. Internal chat with the team stays rioplatense.

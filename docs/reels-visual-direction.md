# Reels: emotional and relational direction of the images

Single source for how the illustrations of a story reel are directed and checked before any render (SHI-416). Skills point here; they do not copy it. Decided by the owner on 2026-12-25 after reviewing Taller de tres and Favor o trabajo: warm aesthetics does not mean permanently happy characters, and the image must carry the narrative moment even without the audio.

## What a scene is made of

Every illustrated scene has a card in the spec (`card`), written before its image is generated. Seven fields, none empty:

| Field | What it fixes |
|---|---|
| `situation` | The situation and the narrative intent of the scene |
| `emotion` | Each character's individual emotional state |
| `face_gaze` | Facial expression and where each one looks |
| `posture` | Body posture and gestures |
| `relation` | Relationship and distance between the characters in this scene |
| `composition_light` | Composition and lighting |
| `evolution` | How the emotion changes from the previous scene |

Aim for subtlety, naturalness and psychological coherence. No generic smiles, no excessive drama. A contradiction between expression and feeling is allowed only when it is intentional and understandable. Natural eye contact is fine: a cordial or professional relationship is read through composition, distance, context and body language, not by removing the gaze.

## Character and relationship sheet

The story carries `characters`, written before any image. For each character: `name`, `role` (identity and function in the story), `relationship` (with the others), `trust` (degree of trust and familiarity), `context` (the social and professional context they share), `motivation` (why this person acts: incentives and circumstances), `body_language` (matching the relationship) and `misreadings` (what could induce a wrong reading, for example a romantic one).

## Social plausibility (verosimilitud)

Justify the motivations, relationships, incentives and social circumstances of the characters. Do not assume automatic trust between neighbours, that people collaborate without concrete motives, or that every conflict is solved by one conversation. Contemporary, recognisable and believable situations, neither idealised nor caricatured. A conflict may stay open.

Use the setting to establish the relationship (a counter, customers, a computer, the tasks) and avoid compositions, gazes, dialogue and lighting that suggest romantic intimacy or a couple's conflict when the relationship is not that.

## Continuity

Keep the Shift visual identity (style block, palette and the three references of `shift-reels-publishing`) and the physical coherence of each character across scenes: face, hair, glasses, clothes, bag. Say them again in every prompt. A secondary character who could be mistaken for a main one gets different clothes. No image without a concrete narrative function.

## Review before the render

1. Write the sheet and the cards, then generate or pick the images.
2. `python3 visual_direction.py sheet <spec.json>` lists each image next to its script line and card. Look at every image, and zoom on the faces, against its card: expression, gaze, posture, distance, light, and what a viewer would understand with the sound off.
3. A scene that does not match is regenerated and looked at again. Do not render while a scene is open.
4. `python3 visual_direction.py stamp <spec.json> --by <who>` writes `visual_review` with `script_sha256`: a hash of the narration, the cards, the sheet and the image names, plus the hash of each image file. `make_reel.py` refuses a story without a passing review, before any render.

## When the script changes

Every image already in the spec is reviewed again against the new text, scene by scene. A change of script, card, sheet or image invalidates the review (its `script_sha256` no longer matches), but it does not force a regeneration: an image that still fits in emotion and relationship is kept, and a new `stamp` confirms it. Never carry images over from a previous script without that second look.

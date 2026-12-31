#!/usr/bin/env python3
"""Emotional and relational direction of the images of a story reel (SHI-416), checked before any render.

The criteria live in one place, docs/reels-visual-direction.md. This module only enforces them:
  * `characters`: the sheet written before any image (identity, relationships, trust, context, motivation,
    body language, what could be misread);
  * `card` on every scene: situation, emotion, face and gaze, posture, relation and distance, composition and
    light, evolution from the previous scene;
  * `visual_review`: the record that someone looked at each image against its script line and card. It is bound
    to the script, the cards, the sheet and the image files by a hash, and each image file by its own hash, so changing any of them invalidates it;
    a new review can confirm the same images again without regenerating them.

Standard library only. Nothing here generates an image or renders.

    python3 visual_direction.py sheet <spec.json>            the scene-by-scene listing to review
    python3 visual_direction.py stamp <spec.json> --by NAME   writes visual_review after the review passed
"""
import argparse
import hashlib
import json
import os
import sys
import time

CARD_FIELDS = ("situation", "emotion", "face_gaze", "posture", "relation", "composition_light", "evolution")
CHARACTER_FIELDS = ("name", "role", "relationship", "trust", "context", "motivation", "body_language", "misreadings")


def scenes(spec):
    """(label, scene dict, narration line) for every scene that has an illustration."""
    nar = spec.get("narration") or {}
    out = []
    parts = [("intro", spec.get("intro") or {}, nar.get("intro", ""))]
    lines = nar.get("steps") or []
    for i, st in enumerate(spec.get("steps") or []):
        parts.append((f"steps[{i}]", st, lines[i] if i < len(lines) else ""))
    for label, sc, line in parts:
        if sc.get("backdrop"):
            out.append((label, sc, line))
    return out


def _image_hashes(spec, base):
    h = {}
    for _, sc, _ in scenes(spec):
        p = os.path.join(base, sc["backdrop"])
        if os.path.isfile(p):
            with open(p, "rb") as f:
                h[sc["backdrop"]] = hashlib.sha256(f.read()).hexdigest()
    return h


def script_hash(spec):
    """Binds a review to what it reviewed: the narration, the cards, the character sheet and the image names."""
    payload = {"narration": spec.get("narration"), "characters": spec.get("characters"),
               "scenes": [[l, sc.get("backdrop"), sc.get("card")] for l, sc, _ in scenes(spec)]}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def review_record(spec, result, by, base):
    return {"result": result, "by": by, "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "script_sha256": script_hash(spec),
            "images": _image_hashes(spec, base)}


def _blank(v):
    return not isinstance(v, str) or not v.strip()


def validate(spec, base):
    """Errors for a story spec (Spanish, like the rest of make_reel validation)."""
    errs = []
    chars = spec.get("characters")
    if not isinstance(chars, list) or not chars:
        errs.append("characters: una historia necesita la ficha de personajes antes de las imagenes (docs/reels-visual-direction.md)")
    else:
        for i, c in enumerate(chars):
            for f in CHARACTER_FIELDS:
                if not isinstance(c, dict) or _blank(c.get(f)):
                    errs.append(f"characters[{i}].{f}: falta en la ficha del personaje")
    for label, sc, _ in [("intro", spec.get("intro") or {}, "")] + [(f"steps[{i}]", s, "") for i, s in enumerate(spec.get("steps") or [])]:
        if not sc.get("backdrop"):
            continue                       # the missing illustration is already reported by the story validation
        card = sc.get("card")
        if not isinstance(card, dict):
            errs.append(f"{label}.card: cada escena necesita su tarjeta de direccion emocional y relacional")
            continue
        for f in CARD_FIELDS:
            if _blank(card.get(f)):
                errs.append(f"{label}.card.{f}: falta en la tarjeta de la escena")
    rec = spec.get("visual_review")
    if not isinstance(rec, dict):
        errs.append("visual_review: falta la revision visual previa al render (visual_direction.py sheet, luego stamp)")
    else:
        if rec.get("result") != "ok":
            errs.append(f"visual_review: la revision no aprobo ({rec.get('result')!r}); regenera la escena senalada y revisa de nuevo")
        if rec.get("script_sha256") != script_hash(spec):
            errs.append("visual_review: el guion, las tarjetas o la ficha cambiaron despues de la revision; hay que revisar las imagenes de nuevo "
                        "(una imagen reutilizada se conserva si la nueva revision confirma su coherencia)")
        elif not isinstance(rec.get("images"), dict) or not rec["images"]:
            errs.append("visual_review: la revision no registra los archivos de imagen revisados (stamp los registra); revisa de nuevo")
        elif rec["images"] != _image_hashes(spec, base):
            errs.append("visual_review: una imagen cambio despues de la revision (mismo nombre, otro archivo); revisa de nuevo")
    return errs


def sheet_lines(spec):
    out = ["Hoja de revision: cada imagen frente a su fragmento y su tarjeta (guion " + script_hash(spec)[:12] + ")"]
    for n, (label, sc, line) in enumerate(scenes(spec), 1):
        c = sc.get("card") or {}
        out.append(f"Escena {n} [{sc['backdrop']}] guion: {line}")
        out.append("   " + " | ".join(f"{f}: {c.get(f, '(falta)')}" for f in CARD_FIELDS))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="Scene cards, character sheet and visual review of a story reel")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s1 = sub.add_parser("sheet"); s1.add_argument("spec")
    s2 = sub.add_parser("stamp"); s2.add_argument("spec"); s2.add_argument("--by", required=True)
    s2.add_argument("--result", default="ok", choices=("ok", "changes"))
    a = ap.parse_args(argv)
    path = os.path.abspath(a.spec)
    spec = json.load(open(path))
    if a.cmd == "sheet":
        print("\n".join(sheet_lines(spec)))
        return 0
    spec["visual_review"] = review_record(spec, a.result, a.by, base=os.path.dirname(path))
    errs = [e for e in validate(spec, os.path.dirname(path)) if not e.startswith("visual_review")]
    if errs:
        print("\n".join("ERROR: " + e for e in errs), file=sys.stderr)
        return 2
    with open(path, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False, indent=2)
    print(f"visual_review {a.result} registrada por {a.by}, guion {spec['visual_review']['script_sha256'][:12]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

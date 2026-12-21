#!/usr/bin/env python3
"""Qwen3 narrator generator: the exact method that produced the approved sample D (narrative-D v1).

One process, one inference: the reference clone prompt is built once and the whole script goes in as one text, one
sentence per line. Nothing changes speed, pitch or pauses. It runs only through `qwen_narrator.py`, which isolates it.

    python generate_d.py --config narrator-D.json --text lines.txt --out narration.wav --seed 7 --threads 3
"""
import argparse
import json
import resource
import sys
import time
from pathlib import Path


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--text", required=True, help="the sentences, one per line")
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", required=True, help="local snapshot directory of the model")
    ap.add_argument("--seed", type=int, required=True)
    ap.add_argument("--threads", type=int, required=True)
    a = ap.parse_args(argv)
    cfg = json.loads(Path(a.config).read_text(encoding="utf-8"))
    g, ref = cfg["generation"], cfg["reference"]
    ref_text_ns = {}
    exec(compile(Path(ref["ref_text_file"]).read_text(encoding="utf-8"), ref["ref_text_file"], "exec"), ref_text_ns)
    ref_text = ref_text_ns["REF_TEXT"]

    import torch
    import soundfile as sf
    from qwen_tts import Qwen3TTSModel

    torch.set_num_threads(a.threads)
    t0 = time.time()
    model = Qwen3TTSModel.from_pretrained(a.model, device_map=g["device"], dtype=getattr(torch, g["dtype"]))
    audio, sr = sf.read(ref["path"])
    prompt = model.create_voice_clone_prompt(ref_audio=(audio, sr), ref_text=ref_text, x_vector_only_mode=ref["x_vector_only_mode"])
    print(json.dumps({"event": "ready", "load_s": round(time.time() - t0, 1)}), flush=True)
    text = Path(a.text).read_text(encoding="utf-8")
    torch.manual_seed(a.seed)
    t0 = time.time()
    wavs, out_sr = model.generate_voice_clone(text=text, language=g["language"], voice_clone_prompt=prompt, temperature=g["temperature"],
                                              subtalker_temperature=g["subtalker_temperature"], top_p=g["top_p"])
    sf.write(a.out, wavs[0], out_sr)
    secs = len(wavs[0]) / out_sr
    print(json.dumps({"event": "done", "audio_s": round(secs, 2), "gen_s": round(time.time() - t0, 1),
                      "rss_peak_mb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024}), flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])

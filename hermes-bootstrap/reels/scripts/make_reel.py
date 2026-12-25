#!/usr/bin/env python3
"""Genera un reel de Shift (1080x1920, 30 fps) desde un spec JSON con Remotion.

Uso:
  python3 scripts/make_reel.py examples/idea-a-votacion/spec.json
  python3 scripts/make_reel.py spec.json --preview 60,200,400      # solo cuadros sueltos
  python3 scripts/make_reel.py spec.json --validate-only

Salida (por defecto <datos>/outputs/reels/<slug>/, ver reels_env.py): reel.mp4, cover.png, manifest.json, render.log
El render completo tarda ~10 a 15 min: correrlo en segundo plano (nohup) y revisar manifest.json.
"""
import argparse, glob, json, os, re, shutil, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import narration  # noqa: E402  (voz, tiempos, subtitulos y mezcla)
import gemini_tts  # noqa: E402
import logo_check  # noqa: E402  (el cierre debe mostrar el logo oficial)
import reels_env  # noqa: E402  (todas las rutas fuera de git, en un solo lugar)
import visual_direction  # noqa: E402  (SHI-416: fichas, tarjetas y revision visual antes del render)
FPS = 30
BANNED = ['\u2014', '\u2013']  # raya y semirraya: prohibidas por el Brand Kit y por Diseño


def die(msg):
    print('ERROR:', msg, file=sys.stderr)
    sys.exit(2)


def walk_strings(o, path=''):
    if isinstance(o, str):
        yield path, o
    elif isinstance(o, dict):
        for k, v in o.items():
            yield from walk_strings(v, f'{path}.{k}')
    elif isinstance(o, list):
        for i, v in enumerate(o):
            yield from walk_strings(v, f'{path}[{i}]')


INTRO_STYLES = ('seed', 'sunrise', 'leaves', 'hills')


def pick_intro_style(spec, remember):
    """'auto' rota los estilos de apertura: nunca repite el del reel anterior."""
    st = spec['intro'].get('style', 'auto')
    if st != 'auto':
        return st
    state = os.path.join(ROOT, '.last_intro_style')
    last = open(state).read().strip() if os.path.exists(state) else ''
    st = INTRO_STYLES[(INTRO_STYLES.index(last) + 1) % len(INTRO_STYLES)] if last in INTRO_STYLES else INTRO_STYLES[0]
    if remember:
        open(state, 'w').write(st)
    return st


def reject_without_logo(final, out, logo_svg):
    """Check the rendered video for the official logo. A reel without it keeps no `reel.mp4`: it is renamed so
    nothing downstream can pick it up by mistake."""
    report = logo_check.check_video(final, logo_svg)
    json.dump(report, open(os.path.join(out, 'logo_check.json'), 'w'), indent=1)
    if not report['ok'] and os.path.exists(final):
        os.replace(final, final + '.rejected')
    return report


def quality_gate(out, final, spec, gate=None):
    """Run reel_qc on a narrated reel. A reel that fails (or whose gate crashes) is renamed to reel.mp4.rejected, like a
    reel without the logo. A green report never means approved: a person still listens before anything is published."""
    if gate is None:
        import reel_qc
        gate = lambda d, sp: reel_qc.run(d, sp)       # noqa: E731
    try:
        report = gate(out, spec)
    except Exception as e:                            # an unavailable check is a failure, never a pass
        report = {'ok': False, 'status': 'needs_human', 'failed': ['gate'], 'human_review_required': True,
                  'checks': {'gate': {'ok': False, 'problems': [f'quality gate could not run: {e}']}}}
    json.dump(report, open(os.path.join(out, 'qc.json'), 'w'), ensure_ascii=False, indent=1)
    if not report['ok'] and os.path.exists(final):
        os.replace(final, final + '.rejected')
    return report


# Public Shift communication is international Spanish of Latin American base: tuteo, no voseo, no local words.
_REGIONAL = (r"vos|sos|querés|podés|tenés|sabés|pasás|acordás|decís|hacés|venís|contanos|mirá|fijate|acordate|hacé|decí|vení|sentate|"
             r"cuadra|pibe|pibes|che|laburo|laburar|guita|bondi|quilombo|chabón|boludo|pochoclo|"
             r"se necesita una mano|ponele|dale|re lindo|copado")


def language_errors(nar):
    """International Spanish for every narration: voseo and regionalisms are refused, whatever the mode."""
    errs = []
    parts = [('narration.intro', nar.get('intro', '')), ('narration.outro', nar.get('outro', ''))]
    parts += [(f'narration.steps[{i}]', t) for i, t in enumerate(nar.get('steps') or [])]
    for p_, t_ in parts:
        m = re.search(r'(?<!\w)(' + _REGIONAL + r')(?!\w)', str(t_), re.I)
        if m:
            errs.append(f"{p_}: español internacional con tuteo, sin voseo ni regionalismos ({m.group(0)!r}); usa tú y vocabulario universal")
    return errs


def validate_story(spec, base):
    """Story mode: an original script told with narrated illustrations. No cards, lists or titles."""
    errs, warns = [], []
    steps = spec.get('steps', [])
    if spec.get('origin') != 'original':
        errs.append("origin debe ser 'original': un reel cuenta su propia historia, no repite un carrusel")
    if not 2 <= len(steps) <= 7:
        errs.append('steps debe tener entre 2 y 7 escenas en una historia')
    nar = spec.get('narration')
    if not isinstance(nar, dict) or not nar.get('intro') or not nar.get('outro') or not isinstance(nar.get('steps'), list):
        errs.append('una historia necesita narration con intro, steps y outro')
    elif len(nar['steps']) != len(steps):
        errs.append(f"narration.steps tiene {len(nar['steps'])} textos y la historia {len(steps)} escenas: uno por escena")
    else:
        first = re.split(r'(?<=[.?!])\s', nar['intro'].strip())[0]
        if len(first.split()) > 16:
            warns.append(f'el gancho es largo ({len(first.split())} palabras): debe caer en los primeros 2 segundos')
    if isinstance(nar, dict):
        errs += language_errors(nar)
    for i, st in enumerate([spec.get('intro', {})] + steps):
        name = 'intro' if i == 0 else f'steps[{i - 1}]'
        bd = st.get('backdrop')
        if not bd:
            errs.append(f'{name}.backdrop: cada escena necesita su ilustracion')
        elif not os.path.exists(os.path.join(base, bd)):
            errs.append(f'{name}.backdrop no existe: {bd}')
        if st.get('visual') and st['visual'].get('type') not in (None, 'none'):
            errs.append(f'{name}.visual: una historia no lleva tarjetas ni listas')
    errs += visual_direction.validate(spec, base)       # SHI-416: character sheet, scene cards and the visual review before any render
    return errs, warns


def validate(spec, base):
    errs, warns = [], []
    for p, s in walk_strings(spec):
        for b in BANNED:
            if b in s:
                errs.append(f'{p}: contiene guion largo (prohibido): {s!r}')
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,60}', spec.get('slug', '')):
        errs.append('slug debe ser minusculas, numeros y guiones')
    steps = spec.get('steps', [])
    story = bool(spec.get('story'))
    if story:
        e2, w2 = validate_story(spec, base)
        errs += e2
        warns += w2
    elif not 1 <= len(steps) <= 5:
        errs.append('steps debe tener entre 1 y 5 pasos')
    if spec.get('intro', {}).get('style', 'auto') not in ('auto',) + INTRO_STYLES:
        errs.append('intro.style debe ser auto o uno de: ' + ', '.join(INTRO_STYLES))
    if len(spec.get('intro', {}).get('headline', '')) > 60:
        errs.append('intro.headline supera 60 caracteres')
    logo_s = spec.get('logoSec', logo_check.DEFAULT_LOGO_S)
    logo_ok = not isinstance(logo_s, bool) and isinstance(logo_s, (int, float))
    if isinstance(logo_s, bool) or not isinstance(logo_s, (int, float)) or not (logo_check.MIN_LOGO_S <= logo_s <= logo_check.MAX_LOGO_S):
        errs.append(f'logoSec {logo_s}: el cierre con el logo dura entre {logo_check.MIN_LOGO_S} y {logo_check.MAX_LOGO_S} s')
    nar = None if story else spec.get('narration')
    if nar is not None:
        if not isinstance(nar, dict) or not nar.get('intro') or not nar.get('outro') or not isinstance(nar.get('steps'), list):
            errs.append('narration necesita intro, steps (lista) y outro')
        elif len(nar['steps']) != len(steps):
            errs.append(f"narration.steps tiene {len(nar['steps'])} textos y el reel {len(steps)} pasos: uno por paso")
        else:
            errs += language_errors(nar)
    mu = spec.get('music')
    if mu:
        name = mu if isinstance(mu, str) else mu.get('track', 'auto')
        tr = json.load(open(os.path.join(ROOT, 'public', 'music', 'tracks.json')))
        if name != 'auto' and name not in tr:
            errs.append(f'music.track desconocido: {name}')
    illustrative = False
    for i, st in enumerate([] if story else steps):
        if len(st.get('title', '')) > 32:
            errs.append(f'steps[{i}].title supera 32 caracteres')
        if len(st.get('body', '')) > 110:
            errs.append(f'steps[{i}].body supera 110 caracteres')
        v = st.get('visual') or {'type': 'none'}
        t = v.get('type')
        if t not in ('none', 'thread', 'document', 'bars', 'points'):
            errs.append(f'steps[{i}].visual.type invalido: {t}')
        if t in ('thread', 'document', 'bars'):
            illustrative = True
        if t == 'thread' and len(v.get('comments', [])) > 3:
            errs.append(f'steps[{i}] thread admite hasta 3 comentarios')
        if t == 'document':
            if len(v.get('lines', [])) > 3:
                errs.append(f'steps[{i}] document admite hasta 3 lineas')
        if t == 'bars':
            if len(v.get('panels', [])) > 2:
                errs.append(f'steps[{i}] bars admite hasta 2 paneles')
            for pn in v.get('panels', []):
                if len(pn.get('rows', [])) > 3:
                    errs.append(f'steps[{i}] panel con mas de 3 filas')
        if t == 'points' and len(v.get('items', [])) > 4:
            errs.append(f'steps[{i}] points admite hasta 4 items')
        bd = st.get('backdrop')
        if bd and not os.path.exists(os.path.join(base, bd)):
            errs.append(f'steps[{i}].backdrop no existe: {bd}')
        else:
            if not bd:
                warns.append(f'steps[{i}] sin backdrop')
    bd = None if story else spec.get('intro', {}).get('backdrop')
    if bd and not os.path.exists(os.path.join(base, bd)):
        errs.append(f'intro.backdrop no existe: {bd}')
    if illustrative and not spec.get('cardNote') and not spec.get('realData'):
        errs.append('hay tarjetas ilustrativas: definir cardNote (p. ej. "Ejemplo ilustrativo") o realData=true')
    total = spec.get('intro', {}).get('durationSec', 4.2) + sum(s.get('durationSec', 5.4) for s in steps) + spec.get('outro', {}).get('durationSec', 2.8) + (logo_s if logo_ok else logo_check.DEFAULT_LOGO_S)
    if total > 80:
        errs.append(f'duracion total {total:.1f}s supera 80s')
    return errs, warns, total


def browser():
    return reels_env.browser()


def run(cmd, log=None, cwd=ROOT):
    f = open(log, 'a') if log else None
    r = subprocess.run(cmd, cwd=cwd, stdout=f or subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if f:
        f.close()
    return r


def resolve_music(spec):
    mu = spec.get('music')
    if not mu:
        return None
    tracks = json.load(open(os.path.join(ROOT, 'public', 'music', 'tracks.json')))
    if isinstance(mu, str):
        mu = {'track': mu}
    name = mu.get('track', 'auto')
    if name == 'auto':
        import datetime
        keys = sorted(tracks)
        name = keys[datetime.date.today().toordinal() % len(keys)]
    if name not in tracks:
        die(f'music.track desconocido: {name}')
    info = tracks[name]
    return {'name': name, 'path': os.path.join(ROOT, 'public', 'music', info['file']), 'start': float(mu.get('startSec', info.get('startSec', 0))), 'lufs': float(mu.get('lufs', -20))}


def mix_music(video, mu, out):
    dur = float(json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', video], capture_output=True, text=True).stdout)['format']['duration'])
    fo = 2.5
    af = (f"atrim=start={mu['start']}:duration={dur},asetpts=PTS-STARTPTS,loudnorm=I={mu['lufs']}:TP=-2:LRA=7,"
          f"afade=t=in:st=0:d=1.2,afade=t=out:st={dur - fo:.2f}:d={fo}")
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', video, '-i', mu['path'], '-filter_complex', f'[1:a]{af}[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', f'{dur:.3f}', '-movflags', '+faststart', out], check=True)


def dark_frames(path, w=270, h=480, thr=18, maxdark=12):
    r = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', path, '-vf', f'scale={w}:{h},format=gray', '-f', 'rawvideo', '-'], capture_output=True)
    d = r.stdout
    sz = w * h
    n = len(d) // sz
    return n, [i for i in range(n) if sum(1 for v in d[i * sz:(i + 1) * sz] if v < thr) > maxdark]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('spec')
    ap.add_argument('--out')
    ap.add_argument('--concurrency', type=int, default=4)
    ap.add_argument('--preview', help='lista de cuadros separados por coma; renderiza PNG sueltos')
    ap.add_argument('--validate-only', action='store_true')
    ap.add_argument('--narrate', action='store_true', help='genera la voz (identidad C, narrador Qwen3 narrative-D), ajusta escenas y subtitulos al audio real y la mezcla con la musica')
    ap.add_argument('--narration-wav', help='usa este WAV tal cual como narracion (Gemini, Mycelia Soul) en vez de generar la voz; pide --voice-origin')
    ap.add_argument('--voice-origin', choices=narration.GEMINI_ORIGINS, help='como se produjo el audio entregado')
    ap.add_argument('--voice-model', default=narration.GEMINI_MODEL)
    ap.add_argument('--voice-label', default='Mycelia Soul')
    ap.add_argument('--intro-style', choices=INTRO_STYLES, help='fuerza el estilo de apertura (si no, el de spec.intro.style o rotacion auto)')
    a = ap.parse_args()

    spec_path = os.path.abspath(a.spec)
    base = os.path.dirname(spec_path)
    spec = json.load(open(spec_path))
    errs, warns, total = validate(spec, base)
    for w in warns:
        print('AVISO:', w)
    if errs:
        for e in errs:
            print('ERROR:', e, file=sys.stderr)
        sys.exit(2)
    print(f'spec valido, duracion estimada {total:.1f}s')
    if a.validate_only:
        return

    slug = spec['slug']
    out = a.out or str(reels_env.paths().outputs / slug)
    os.makedirs(out, exist_ok=True)
    log = os.path.join(out, 'render.log')
    open(log, 'w').close()

    narr = None
    if a.narrate:
        if not spec.get('narration'):
            die('--narrate pide un campo narration en el spec')
        if a.narration_wav:
            if not a.voice_origin:
                die('--narration-wav pide --voice-origin: la procedencia se registra, no se supone')
            try:
                prov = narration.gemini_provenance(a.voice_origin, a.voice_model, a.voice_label)
            except narration.NarrationError as e:
                die('needs_human: ' + str(e))
            narr = narration.narrate_wav(spec, out, a.narration_wav, prov, state_path=os.path.join(out, 'state.json'))
        elif gemini_tts.reels_provider() == 'gemini':
            def synth(text, wav, style):
                return gemini_tts.synthesize(text, wav, gemini_tts.load_config(), style)
            narr = narration.narrate_gemini(spec, out, synth, state_path=os.path.join(out, 'state.json'))
        else:
            narr = narration.narrate(spec, out, state_path=os.path.join(out, 'state.json'))
        if narr['status'] != 'ok':
            print('needs_human:', narr.get('error'), file=sys.stderr)
            die('needs_human: la narracion fallo y no se usa otra voz; ver ' + os.path.join(out, 'narration.json'))
        tj = json.load(open(os.path.join(out, 'timings.json')))
        narration.apply_timings(spec, tj['scenes'])
        spec['subtitles'] = [c for s_ in tj['sentences'] for c in narration.split_cue(s_)]
        for c in spec['subtitles']:
            c['start'] = round(c['start'] + narration.LEAD_S, 3)
            c['end'] = round(c['end'] + narration.LEAD_S, 3)
        print(f"narracion ok: {narr['audio_s']:.1f} s, escenas ajustadas al audio")

    # preparar assets
    asset_dir = os.path.join(ROOT, 'public', 'reels', slug)
    os.makedirs(asset_dir, exist_ok=True)
    for f in glob.glob(os.path.join(base, '*')):
        if f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp')):
            shutil.copy(f, asset_dir)
    if a.intro_style:
        spec['intro']['style'] = a.intro_style
    spec['intro']['style'] = pick_intro_style(spec, remember=not a.preview)
    print('apertura:', spec['intro']['style'])
    props = {'spec': spec, 'assetBase': f'reels/{slug}'}
    props_path = os.path.join(out, 'props.json')
    json.dump(props, open(props_path, 'w'), ensure_ascii=False)
    br = browser()
    common = ['--props=' + props_path, '--browser-executable=' + br, '--gl=swangle']

    if a.preview:
        for fr in a.preview.split(','):
            r = run(['npx', 'remotion', 'still', 'src/index.ts', 'Reel', os.path.join(out, f'preview_{fr}.png'), f'--frame={fr}'] + common, log)
            print('preview', fr, 'ok' if r.returncode == 0 else 'FALLO')
        return

    t0 = time.time()
    raw = os.path.join(out, 'raw.mp4')
    r = run(['npx', 'remotion', 'render', 'src/index.ts', 'Reel', raw, f'--concurrency={a.concurrency}', '--crf=16', '--codec=h264', '--pixel-format=yuv420p'] + common, log)
    if r.returncode != 0 or not os.path.exists(raw):
        die('fallo el render, ver ' + log)

    n, bad = dark_frames(raw)
    fixed = []
    seq = os.path.join(out, 'seq')
    final = os.path.join(out, 'reel.mp4')
    vf = 'scale=in_range=full:out_range=tv:flags=accurate_rnd,format=yuv420p'
    if bad:
        shutil.rmtree(seq, ignore_errors=True)
        os.makedirs(seq)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', raw, '-start_number', '0', os.path.join(seq, 'f_%05d.png')], check=True)
        for fr in bad:
            png = os.path.join(out, f'fix_{fr}.png')
            for attempt in range(3):
                run(['npx', 'remotion', 'still', 'src/index.ts', 'Reel', png, f'--frame={fr}'] + common, log)
                if os.path.exists(png):
                    break
            if os.path.exists(png):
                shutil.copy(png, os.path.join(seq, f'f_{fr:05d}.png'))
                os.remove(png)
                fixed.append(fr)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS), '-start_number', '0', '-i', os.path.join(seq, 'f_%05d.png'), '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-vf', vf, '-color_range', 'tv', '-movflags', '+faststart', final], check=True)
        shutil.rmtree(seq, ignore_errors=True)
    else:
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', raw, '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-vf', vf, '-color_range', 'tv', '-an', '-movflags', '+faststart', final], check=True)
    n2, bad2 = dark_frames(final)
    mu = resolve_music(spec)
    if narr and mu:
        tmp = os.path.join(out, 'reel_silent.mp4')
        os.replace(final, tmp)
        try:
            narration.mix(tmp, os.path.join(out, 'narration.wav'), mu['path'], final, music_start=mu['start'])  # narration.mix: voz primero, musica bajo la voz
        except narration.NarrationError as e:
            os.replace(tmp, final)
            die('needs_human: la mezcla fallo: ' + str(e))
        os.remove(tmp)
    elif narr:
        tmp = os.path.join(out, 'reel_silent.mp4')
        os.replace(final, tmp)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', tmp, '-i', os.path.join(out, 'narration.wav'), '-af', 'adelay=%d:all=1,loudnorm=I=-16:TP=-2:LRA=7,apad' % int(narration.LEAD_S * 1000), '-t', str(narration._duration(tmp)), '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', final], check=True)
        os.remove(tmp)
    elif mu:
        tmp = os.path.join(out, 'reel_silent.mp4')
        os.replace(final, tmp)
        mix_music(tmp, mu, final)
        os.remove(tmp)
    if bad2:
        die(f'quedan cuadros danados tras reparar: {bad2}')
    logo_report = reject_without_logo(final, out, os.path.join(ROOT, 'public', 'brand', logo_check.LOGO_FILE))
    if not logo_report['ok']:
        print('needs_human:', json.dumps(logo_report), file=sys.stderr)
        die('needs_human: el video renderizado no termina con el logo oficial de Shift; ver ' + os.path.join(out, 'logo_check.json'))
    os.remove(raw)
    qc_report = None
    if narr:
        qc_report = quality_gate(out, final, spec)
        if not qc_report['ok']:
            print('needs_human:', json.dumps({k: qc_report[k] for k in ('status', 'failed')}), file=sys.stderr)
            die('needs_human: el control de calidad del reel fallo (' + ', '.join(qc_report['failed']) + '); ver ' + os.path.join(out, 'qc.json'))

    cover_t = spec['intro'].get('durationSec', 4.2) + 3.2
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', str(cover_t), '-i', final, '-frames:v', '1', os.path.join(out, 'cover.png')], check=True)
    poster = os.path.join(out, 'poster.png')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', str(round(spec['intro'].get('durationSec', 4.2) * 0.8, 2)), '-i', final, '-frames:v', '1', poster], check=True)
    subprocess.run([sys.executable, os.path.join(ROOT, 'scripts', 'cms_package.py'), final, os.path.join(out, 'reel_cms.mp4'), poster], check=True)
    pr = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration,size:stream=width,height,pix_fmt', '-of', 'json', final], capture_output=True, text=True).stdout)
    manifest = {'logo_check': logo_report, 'qc': None if qc_report is None else {'ok': qc_report['ok'], 'human_review_required': qc_report['human_review_required']}, 'slug': slug, 'video': final, 'cover': os.path.join(out, 'cover.png'), 'cms_video': os.path.join(out, 'reel_cms.mp4'), 'frames': n2, 'duration_s': float(pr['format']['duration']), 'size_bytes': int(pr['format']['size']), 'width': pr['streams'][0]['width'], 'height': pr['streams'][0]['height'], 'pix_fmt': pr['streams'][0]['pix_fmt'], 'frames_repaired': fixed, 'intro_style': spec['intro']['style'], 'audio': bool(mu), 'music': (mu or {}).get('name'), 'render_seconds': round(time.time() - t0)}
    json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w'), indent=2)
    print(json.dumps(manifest, indent=2))


if __name__ == '__main__':
    main()

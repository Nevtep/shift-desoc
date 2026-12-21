import React from 'react';
import {AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, Easing} from 'remotion';
import {C} from './lib';

// Modo historia: cada escena es una ilustracion del Brand Kit a pantalla completa. No hay tarjetas, titulos ni listas.
// La camara se mueve despacio (empuje o retroceso, con una deriva lateral distinta en cada escena) y una capa de luz
// tibia se desplaza algo mas rapido que la ilustracion: eso da profundidad (parallax) sin tocar la imagen.
// Las escenas se funden unas en otras con el mismo movimiento, sin cortes secos.

type Item = {src?: string; from: number; end: number};
const FADE = 22; // cuadros de fundido entre escenas
const W = 1080;
const H = 1920;

// Cada escena recibe un gesto de camara propio y estable (no al azar: el render debe ser reproducible).
const MOVES = [
  {z0: 1.04, z1: 1.13, x: -26, y: 14},
  {z0: 1.12, z1: 1.05, x: 22, y: -10},
  {z0: 1.05, z1: 1.12, x: 14, y: 18},
  {z0: 1.11, z1: 1.04, x: -18, y: -16},
  {z0: 1.04, z1: 1.11, x: 24, y: 8},
  {z0: 1.1, z1: 1.04, x: -12, y: 12},
  {z0: 1.05, z1: 1.12, x: 18, y: -14},
  {z0: 1.12, z1: 1.06, x: -22, y: 10},
];

export const StoryBackdrops: React.FC<{items: Item[]; assetBase?: string}> = ({items}) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{backgroundColor: C.cream}}>
      {items.map((b, i) => {
        if (!b.src) return null;
        const a = b.from - (i === 0 ? 0 : FADE / 2);
        const e = b.end + FADE / 2;
        const o = interpolate(frame, [a, a + FADE, e - FADE, e], [i === 0 ? 1 : 0, 1, 1, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
          easing: Easing.inOut(Easing.sin),
        });
        if (o <= 0) return null;
        const m = MOVES[i % MOVES.length];
        const t = Math.min(1, Math.max(0, (frame - a) / (e - a)));
        const k = Easing.inOut(Easing.sin)(t);
        const scale = m.z0 + (m.z1 - m.z0) * k;
        const tx = m.x * (k - 0.5) * 2;
        const ty = m.y * (k - 0.5) * 2;
        return (
          <AbsoluteFill key={i} style={{opacity: o}}>
            <div style={{position: 'absolute', inset: 0, transform: `translate(${tx}px, ${ty}px) scale(${scale})`, transformOrigin: '50% 55%'}}>
              <Img src={staticFile(b.src)} style={{width: W, height: H, objectFit: 'cover', display: 'block'}} />
            </div>
            <Parallax t={k} dir={i % 2 === 0 ? 1 : -1} />
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};

// Luz tibia que cruza la escena un poco mas rapido que la ilustracion: separa un primer plano de un fondo.
const Parallax: React.FC<{t: number; dir: number}> = ({t, dir}) => (
  <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'soft-light', opacity: 0.55}}>
    <div
      style={{
        position: 'absolute',
        left: -300 + dir * (t - 0.5) * 520,
        top: 1100 - t * 140,
        width: 1700,
        height: 900,
        borderRadius: 900,
        background: 'radial-gradient(closest-side, rgba(255,226,160,0.85), rgba(255,226,160,0))',
      }}
    />
  </AbsoluteFill>
);

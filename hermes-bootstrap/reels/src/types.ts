export type Comment = {text: string; c?: number};
export type DocLine = {text: string; text2?: string};
export type BarRow = {label: string; v: number; c?: 'olive' | 'terracotta' | 'mustard' | 'sage'};
export type Panel = {title: string; chip?: string; rows: BarRow[]};

export type Visual =
  | {type: 'none'}
  | {type: 'thread'; title: string; tag: string; comments: Comment[]}
  | {type: 'document'; title: string; tag: string; lines: DocLine[]; versions?: string[]; reviewers?: number; reviewersLabel?: string}
  | {type: 'bars'; panels: Panel[]; note?: string; dots?: boolean}
  | {type: 'points'; items: string[]};

export type Step = {
  badge?: string;
  title?: string;
  body?: string;
  visual?: Visual;
  backdrop?: string; // relativo al spec, copiado a public/reels/<slug>/
  durationSec?: number;
};

export type Spec = {
  slug: string;
  story?: boolean; // historia narrada: ilustraciones a pantalla completa, sin tarjetas ni titulos
  origin?: 'original'; // el guion es propio, nunca la copia de un carrusel
  intro: {headline?: string; sub?: string; backdrop?: string; durationSec?: number; style?: 'auto' | 'seed' | 'sunrise' | 'leaves' | 'hills'};
  steps: Step[];
  outro: {headline?: string; sub?: string; durationSec?: number};
  cardNote?: string; // pie de las tarjetas, p. ej. "Ejemplo ilustrativo"
  logoSec?: number;
  // musica opcional: pista de public/music (o 'auto'), ventana y volumen
  music?: string | {track: string; startSec?: number; lufs?: number};
  // narracion: un texto por escena; la voz se genera de corrido y las escenas siguen su duracion real
  narration?: {intro: string; steps: string[]; outro: string};
  // subtitulos con tiempos en segundos del reel (los escribe make_reel.py desde el audio real)
  subtitles?: {text: string; start: number; end: number}[];
};

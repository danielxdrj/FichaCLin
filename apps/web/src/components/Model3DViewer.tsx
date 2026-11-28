import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Visualizador 3D (carregado só quando a aba Modelo 3D é aberta).
 *
 * Arcada GENÉRICA de demonstração (não é exame do paciente), montada no código: coroa com a forma de cada tipo
 * de dente, raízes (1 a 3 conforme o dente), gengiva recortada com papilas entre os dentes, osso alveolar por
 * baixo dela, palato, língua e a boca levemente aberta. Cada dente mostra a situação do odontograma assinado:
 * - cárie e restauração: SÓ nas faces marcadas, na posição anatômica (mesial voltada para a linha média,
 *   distal para trás, vestibular para fora da arcada, lingual/palatina para dentro, oclusal/incisal no topo);
 *   sem face informada, o dente recebe só um tom leve;
 * - coroa: a coroa inteira, com aspecto metálico; canal: as raízes (e o acesso no topo); ausente: não aparece.
 * Camadas, de fora para dentro: gengiva (a boca como se vê), osso (sem a gengiva) e raízes (osso transparente).
 * Um dente pode ser isolado: só ele fica no palco, enquadrado pela face vestibular, inteiro ou cortado ao meio
 * (vestibulolingual ou mesiodistal) para mostrar esmalte, dentina, polpa e até onde a cárie chegou. Na edição,
 * clicar numa face do dente isolado marca ou desmarca a face (a tela decide o que fazer).
 * Quando houver arquivos de scanner (STL/PLY/OBJ), o mesmo palco recebe a malha carregada.
 * Cores vêm dos tokens do CSS (--model-*, --odonto-*, --color-primary) e são relidas quando o tema muda.
 */
export type Face = 'M' | 'D' | 'V' | 'L' | 'O';
/** Cárie marcada à mão: pontos do pincel na superfície [x, y, z, raio] e na face de cada corte [u, y, raio]. */
export interface Marks { surface?: number[][]; vl?: number[][]; md?: number[][] }
/** Caneta do dente isolado: desligada, pintando ou apagando. */
export type Pen = 'off' | 'pintar' | 'apagar';
export interface ToothInfo {
  status: string;
  faces?: Face[];
  depth?: Partial<Record<Face, CariesDepthLevel>>;
  /** Posição: semi-incluso/incluso, inclinação mesiodistal em graus (+ = coroa para a mesial), lesão no ápice. */
  eruption?: 'parcial' | 'incluso';
  tilt?: number;
  periapical?: boolean;
  marks?: Marks;
}
export type ArchView = 'ambas' | 'superior' | 'inferior';
export type Layer = 'gengiva' | 'osso' | 'raizes';

// ---------------------------------------------------------------------------
// Anatomia simplificada (1 unidade ≈ 10 mm). Posições 1–8 a partir da linha média.
// ---------------------------------------------------------------------------
type Kind = 'incisivo' | 'canino' | 'premolar' | 'molar';
const KIND_BY_POS: Kind[] = ['incisivo', 'incisivo', 'canino', 'premolar', 'premolar', 'molar', 'molar', 'molar'];
/** Largura mesiodistal (w), vestibulolingual (d) e altura da coroa (h), médias proporcionais. */
const SIZE = {
  upper: { w: [0.86, 0.66, 0.77, 0.7, 0.67, 1.0, 0.92, 0.86], d: [0.7, 0.62, 0.8, 0.9, 0.9, 1.1, 1.06, 1.0], h: [1.05, 0.92, 1.02, 0.82, 0.76, 0.72, 0.68, 0.64] },
  lower: { w: [0.53, 0.58, 0.68, 0.7, 0.71, 1.1, 1.02, 0.98], d: [0.58, 0.6, 0.74, 0.78, 0.82, 1.04, 1.0, 0.98], h: [0.9, 0.92, 1.05, 0.82, 0.78, 0.74, 0.7, 0.66] },
};
/** Raízes: quantidade e comprimento (× altura da coroa). 1º pré-molar superior: 2; molares: 3 em cima, 2 embaixo. */
const ROOTS: Record<'upper' | 'lower', [number, number][]> = {
  upper: [[1, 1.3], [1, 1.3], [1, 1.65], [2, 1.25], [1, 1.35], [3, 1.15], [3, 1.1], [3, 1.0]],
  lower: [[1, 1.35], [1, 1.4], [1, 1.55], [1, 1.4], [1, 1.4], [2, 1.2], [2, 1.15], [2, 1.05]],
};
/** Perfil da coroa (raio, altura) do centro do topo (s = 0) ao centro da base (s = 1), por tipo de dente. */
const PROFILE: Record<Kind, [number, number][]> = {
  incisivo: [[0, 1], [0.55, 1], [0.93, 0.95], [1, 0.55], [1, 0], [0.92, -0.45], [0.74, -0.85], [0.5, -0.98], [0, -1]],
  canino: [[0, 1], [0.4, 0.97], [0.8, 0.84], [1, 0.36], [1, -0.1], [0.9, -0.5], [0.72, -0.86], [0.5, -0.98], [0, -1]],
  premolar: [[0, 0.84], [0.5, 0.87], [0.84, 0.88], [1, 0.55], [1, 0.1], [0.92, -0.4], [0.74, -0.85], [0.5, -0.98], [0, -1]],
  molar: [[0, 0.82], [0.56, 0.85], [0.88, 0.86], [1, 0.55], [1, 0.1], [0.93, -0.4], [0.76, -0.85], [0.5, -0.98], [0, -1]],
};
const STATUS_TOKEN: Record<string, string> = {
  carie: '--odonto-carie', restaurado: '--odonto-restauracao', tratamento_canal: '--odonto-canal', coroa: '--odonto-coroa',
};
const BY_FACE = new Set(['carie', 'restaurado']);

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const bump = (x: number, z: number, cx: number, cz: number, s: number) => Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / s);
const angDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const superRadius = (phi: number, n: number) => 1 / (Math.abs(Math.cos(phi)) ** n + Math.abs(Math.sin(phi)) ** n) ** (1 / n);
const cr = (a: number, b: number, c: number, d: number, t: number) =>
  0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
/** Textura porosa do osso (0 a 1), sempre o mesmo desenho: ondas suaves + um grão fino por vértice. */
const grain = (x: number, y: number, z: number) => {
  const a = Math.sin(x * 13.1 + y * 7.7) * Math.sin(z * 11.3 - y * 9.1);
  const b = Math.sin(x * 29.7 - z * 23.3 + y * 31.9);
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return 0.5 + 0.22 * a + 0.14 * b + 0.28 * (h - Math.floor(h) - 0.5);
};

function token(name: string, fallback: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Curva Catmull-Rom aberta por pontos de controle, parâmetro s de 0 a 1. */
function spline(points: [number, number][], s: number): [number, number] {
  const n = points.length - 1;
  const f = Math.min(n - 1e-6, Math.max(0, s * n));
  const i = Math.floor(f), t = f - i;
  const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(n, i + 2)];
  return [cr(p0[0], p1[0], p2[0], p3[0], t), cr(p0[1], p1[1], p2[1], p3[1], t)];
}

/** Curva Catmull-Rom fechada, amostrada em `samples` pontos. */
function closedSpline(points: [number, number][], samples: number): [number, number][] {
  const n = points.length;
  const out: [number, number][] = [];
  for (let k = 0; k < samples; k++) {
    const f = (k / samples) * n, i = Math.floor(f), t = f - i;
    const p0 = points[(i - 1 + n) % n], p1 = points[i % n], p2 = points[(i + 1) % n], p3 = points[(i + 2) % n];
    out.push([cr(p0[0], p1[0], p2[0], p3[0], t), cr(p0[1], p1[1], p2[1], p3[1], t)]);
  }
  return out;
}

/** Acrescenta os atributos usados na pintura (todas as partes precisam do mesmo conjunto para serem unidas). */
function withMeta(geo: THREE.BufferGeometry, s: number[], phi: number[], groove: number[], part: number) {
  geo.deleteAttribute('uv');
  const count = geo.attributes.position.count;
  geo.setAttribute('aS', new THREE.Float32BufferAttribute(s, 1));
  geo.setAttribute('aPhi', new THREE.Float32BufferAttribute(phi, 1));
  geo.setAttribute('aGroove', new THREE.Float32BufferAttribute(groove, 1));
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(count).fill(part), 1));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Array(count * 3).fill(1), 3));
  return geo;
}

/**
 * Coroa: esfera remodelada por um perfil (raio × altura) do tipo de dente, com secção quase retangular
 * (superelipse) e, no topo, borda incisal fina (incisivo), ponta (canino), 2 cúspides (pré-molar) ou 4 cúspides
 * com sulco em cruz (molar). +y = oclusal/incisal; +z = vestibular. Guarda s (topo → colo) e φ por vértice.
 */
function crownGeometry(kind: Kind, w: number, d: number, h: number) {
  const geo = new THREE.SphereGeometry(1, 48, 36);
  const p = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const S: number[] = [], PHI: number[] = [], G: number[] = [];
  const n = kind === 'molar' ? 3.4 : kind === 'premolar' ? 3 : 2.6;
  for (let k = 0; k < p.count; k++) {
    v.fromBufferAttribute(p, k);
    const s = Math.acos(Math.max(-1, Math.min(1, v.y))) / Math.PI;
    const phi = Math.atan2(v.z, v.x);
    const [r, py] = spline(PROFILE[kind], s);
    const se = superRadius(phi, n);
    let x = Math.cos(phi) * se * r;
    let z = Math.sin(phi) * se * r;
    let y = py;
    const top = 1 - smooth(0.16, 0.32, s); // 1 na face oclusal/incisal
    let groove = 0;
    if (kind === 'incisivo') {
      z *= 1 - 0.6 * (1 - smooth(0.12, 0.55, s)); // afina até a borda incisal
      if (z < 0) z *= 1 - 0.25 * smooth(0.15, 0.35, s) * (1 - smooth(0.5, 0.75, s)) * Math.exp(-(x * x) / 0.35); // face lingual côncava
      x *= 1 + 0.06 * (1 - s * 2);
    } else if (kind === 'canino') {
      z *= 1 - 0.4 * (1 - smooth(0.12, 0.5, s));
      y += top * (0.3 * Math.exp(-(x * x) / 0.12) - 0.1);
    } else if (kind === 'premolar') {
      z *= 1 - 0.1 * top;
      groove = top * Math.exp(-(z * z) / 0.025) * (1 - smooth(0.55, 0.85, Math.abs(x)));
      y += top * (0.16 * bump(x, z, 0, 0.42, 0.15) + 0.1 * bump(x, z, 0, -0.42, 0.15)) - 0.08 * groove;
    } else {
      groove = top * Math.max(Math.exp(-(z * z) / 0.018), Math.exp(-(x * x) / 0.018)) * (1 - smooth(0.6, 0.9, Math.hypot(x, z)));
      y += top * (0.13 * (bump(x, z, 0.42, 0.42, 0.1) + bump(x, z, -0.42, 0.42, 0.1)) + 0.1 * (bump(x, z, 0.42, -0.42, 0.1) + bump(x, z, -0.42, -0.42, 0.1)))
        - 0.07 * groove;
    }
    p.setXYZ(k, (x * w) / 2, (y * h) / 2, (z * d) / 2);
    S.push(s); PHI.push(phi); G.push(groove);
  }
  geo.computeVertexNormals();
  return withMeta(geo, S, PHI, G, 0);
}

/** Parâmetros de uma raiz (também usados no canal, com raio menor). */
interface RootSpec { rx: number; rz: number; len: number; offX: number; offZ: number; tiltX: number; tiltZ: number; y0: number }

/**
 * Raiz cônica com secção elíptica, levemente curvada para distal; começa por dentro do colo da coroa.
 * Sólido fechado (ápice e topo), para o corte do dente.
 */
function rootGeometry({ rx, rz, len, offX, offZ, tiltX, tiltZ, y0 }: RootSpec) {
  const prof: THREE.Vector2[] = [];
  // Afina devagar e arredonda no ápice (raiz real não termina em agulha).
  const N = 20;
  for (let k = N; k >= 0; k--) {
    const t = k / N;
    const taper = 1 - 0.55 * t ** 1.4;
    const tip = Math.sqrt(Math.max(0, 1 - Math.max(0, (t - 0.82) / 0.18) ** 2));
    prof.push(new THREE.Vector2(taper * tip, -t));
  }
  prof.push(new THREE.Vector2(0, 0)); // tampa no topo, por dentro da coroa
  const geo = new THREE.LatheGeometry(prof, 20);
  const p = geo.attributes.position as THREE.BufferAttribute;
  const S: number[] = [];
  for (let k = 0; k < p.count; k++) {
    const t = -p.getY(k);
    p.setXYZ(k, p.getX(k) * rx + offX + tiltX * t * t * len, y0 - t * len, p.getZ(k) * rz + offZ + tiltZ * t * len);
    S.push(1 + t);
  }
  geo.computeVertexNormals();
  const zeros = new Array(p.count).fill(0);
  return withMeta(geo, S, zeros, zeros, 1);
}

/** Raízes de cada tipo de dente: 1 (anteriores e pré-molares), 2 (1º pré-molar superior, molares inferiores) ou 3. */
function rootSpecs(kind: Kind, w: number, d: number, h: number, roots: [number, number], mesialSign: number): RootSpec[] {
  const [count, factor] = roots;
  const len = factor * h;
  const y0 = (-h / 2) * 0.8;
  const hw = w / 2, hd = d / 2;
  const distal = -mesialSign * 0.05; // ápices levemente para distal
  const r = (rx: number, rz: number, l: number, offX: number, offZ: number, tiltX: number, tiltZ: number): RootSpec =>
    ({ rx, rz, len: l, offX, offZ, tiltX, tiltZ, y0 });
  if (count === 1) return [r(0.66 * hw, 0.64 * hd, len, 0, 0, distal, 0)];
  if (count === 2 && kind === 'premolar') {
    return [r(0.5 * hw, 0.34 * hd, len, 0, 0.3 * hd, distal, 0.05), r(0.5 * hw, 0.34 * hd, len * 0.95, 0, -0.3 * hd, distal, -0.05)];
  }
  if (count === 2) {
    return [
      r(0.3 * hw, 0.58 * hd, len, mesialSign * 0.36 * hw, 0, mesialSign * 0.08 + distal, 0),
      r(0.3 * hw, 0.56 * hd, len * 0.92, -mesialSign * 0.36 * hw, 0, -mesialSign * 0.1 + distal, 0),
    ];
  }
  return [
    r(0.28 * hw, 0.28 * hd, len * 0.95, mesialSign * 0.32 * hw, 0.3 * hd, mesialSign * 0.06 + distal, 0.07),
    r(0.26 * hw, 0.26 * hd, len * 0.85, -mesialSign * 0.32 * hw, 0.3 * hd, -mesialSign * 0.08 + distal, 0.07),
    r(0.32 * hw, 0.34 * hd, len, 0, -0.32 * hd, distal, -0.1),
  ];
}

/** Dente completo (coroa + raízes) numa geometria só, para selecionar e pintar junto. */
function toothGeometry(kind: Kind, w: number, d: number, h: number, roots: [number, number], mesialSign: number) {
  const parts = [crownGeometry(kind, w, d, h), ...rootSpecs(kind, w, d, h, roots, mesialSign).map(rootGeometry)];
  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return merged;
}

/** Curva de meia arcada (da linha média até o fundo), escalada para caberem exatamente os dentes lado a lado. */
function halfArch(widthSum: number, spread: number) {
  const pts: THREE.Vector3[] = [];
  for (let t = 0; t <= 1.0001; t += 1 / 40) {
    const a = t * 1.42;
    pts.push(new THREE.Vector3(spread * 2.2 * Math.sin(a), 0, 2.5 * Math.cos(a)));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const s = widthSum / curve.getLength();
  return new THREE.CatmullRomCurve3(pts.map((q) => q.multiplyScalar(s)));
}

interface ArchTooth { kind: Kind; start: number; end: number; d: number; h: number; vTip: number; root: number }
interface LingualPoint { x: number; y: number; z: number; u: number }

/**
 * Forma de uma faixa ao longo da arcada (gengiva ou osso alveolar). v = distância a partir do plano da mordida
 * em direção às raízes; n = para fora da arcada (vestibular) ou para dentro (negativo, lingual/palatina).
 */
interface BandShape {
  /** Margem no meio de cada dente e entre dois dentes (papila na gengiva, septo no osso). */
  mid: (t: ArchTooth) => number;
  between: (a: ArchTooth, b: ArchTooth) => number;
  /** Meia largura (vestibulolingual) na margem. */
  half: (t: ArchTooth) => number;
  /** Quanto o fundo passa do ápice mais profundo. */
  bottom: number;
  /** Saliência vestibular sobre as raízes no meio de cada dente (eminências do osso). */
  bulge: (t: ArchTooth) => number;
  /** Perfil fechado: vestibular, fundo, lingual e crista. */
  profile: (bw: number, mv: number, dv: number, bulge: number) => [number, number][];
  /** Ponto da parede lingual de onde partem o palato e o assoalho. */
  lingual: (bw: number, mv: number) => [number, number];
}

/** Gengiva: perto do colo no meio de cada dente e mais perto da mordida entre os dentes (papilas). */
const GUM: BandShape = {
  mid: (t) => t.vTip + 0.93 * t.h,
  between: (a, b) => (a.vTip + b.vTip) / 2 + (0.55 * (a.h + b.h)) / 2,
  half: (t) => (t.d / 2) * 0.74 + 0.03,
  bottom: 0.22,
  bulge: () => 0,
  profile: (bw, mv, dv) => [
    [bw, mv], [bw + 0.1, mv + 0.18], [bw + 0.16, mv + 0.55], [bw + 0.18, (mv + dv) / 2 + 0.2], [bw + 0.12, dv - 0.12],
    [bw * 0.5, dv + 0.02], [-bw * 0.5, dv + 0.02],
    [-bw - 0.12, dv - 0.12], [-bw - 0.18, (mv + dv) / 2 + 0.2], [-bw - 0.16, mv + 0.55], [-bw - 0.1, mv + 0.18], [-bw, mv],
    [-bw * 0.45, mv + 0.06], [bw * 0.45, mv + 0.06],
  ],
  lingual: (bw, mv) => [-bw - 0.16, mv + 0.55],
};

/**
 * Osso alveolar: a crista fica ~1,7 mm abaixo do colo de cada dente e, entre dois dentes, o septo sobe
 * acompanhando a junção esmalte-cemento (recorte mais suave que o da gengiva). Paredes mais finas que a
 * gengiva, com a saliência de cada raiz por fora (mais marcada no canino).
 */
const BONE: BandShape = {
  mid: (t) => t.vTip + 0.93 * t.h + 0.17,
  between: (a, b) => (a.vTip + b.vTip) / 2 + (0.72 * (a.h + b.h)) / 2 + 0.12,
  half: (t) => (t.d / 2) * 0.62 + 0.06,
  bottom: 0.16,
  bulge: (t) => (t.kind === 'canino' ? 0.09 : t.kind === 'molar' ? 0.04 : 0.055),
  profile: (bw, mv, dv, b) => [
    [bw, mv], [bw + 0.03 + b * 0.3, mv + 0.1], [bw + 0.07 + b, mv + 0.5], [bw + 0.09 + b * 0.6, (mv + dv) / 2 + 0.2], [bw + 0.07, dv - 0.12],
    [bw * 0.5, dv + 0.02], [-bw * 0.5, dv + 0.02],
    [-bw - 0.07, dv - 0.12], [-bw - 0.09, (mv + dv) / 2 + 0.2], [-bw - 0.07, mv + 0.5], [-bw - 0.03, mv + 0.1], [-bw, mv],
    [-bw * 0.45, mv + 0.05], [bw * 0.45, mv + 0.05],
  ],
  lingual: (bw, mv) => [-bw - 0.07, mv + 0.5],
};

/**
 * Faixa (gengiva ou osso): um tubo ao longo da arcada com o perfil fechado da forma. A margem sobe e desce entre
 * o meio de cada dente e o espaço entre dois dentes; atrás do último molar o tubo se fecha. Também devolve a
 * linha da parede lingual, de onde partem o palato e o assoalho.
 */
function bandGeometry(curve: THREE.CatmullRomCurve3, L: number, teeth: ArchTooth[], isUpper: boolean, shape: BandShape) {
  const E = 0.5;
  const step = 0.035;
  const K = 40;
  const ySign = isUpper ? 1 : -1;
  const dv = Math.max(...teeth.map((t) => t.vTip + t.h + t.root)) + shape.bottom;
  const pos: number[] = [], depth: number[] = [];
  const lingual: LingualPoint[] = [];
  let rings = 0;
  for (let l = -(L + E); l <= L + E + 1e-6; l += step) {
    rings++;
    const al = Math.abs(l), lc = Math.min(al, L), u = lc / L;
    const P = curve.getPointAt(u).clone();
    const T = curve.getTangentAt(u);
    if (al > L) P.addScaledVector(T, al - L);
    const N = new THREE.Vector3(-T.z, 0, T.x); // para fora da arcada
    if (l < 0) { P.x = -P.x; N.x = -N.x; }
    let i = teeth.findIndex((t) => lc < t.end);
    if (i < 0) i = teeth.length - 1;
    const tt = teeth[i];
    const t = al > L ? 1 : (lc - tt.start) / (tt.end - tt.start);
    const left = i === 0 ? tt : teeth[i - 1];
    const right = i === teeth.length - 1 ? tt : teeth[i + 1];
    const sc = al > L ? 0 : Math.sin(Math.PI * t) ** 0.8;
    const vC = lerp(shape.between(left, tt), shape.between(tt, right), t);
    const mv = vC + (shape.mid(tt) - vC) * sc;
    const bwC = lerp((shape.half(left) + shape.half(tt)) / 2, (shape.half(tt) + shape.half(right)) / 2, t);
    const bw = bwC + (shape.half(tt) - bwC) * sc;
    const ctrl = shape.profile(bw, mv, dv, shape.bulge(tt) * sc);
    const f = Math.sqrt(al > L ? Math.max(0, 1 - ((al - L) / E) ** 2) : 1);
    const vc = (mv + dv) / 2;
    for (const [nn, vv] of closedSpline(ctrl, K)) {
      const n2 = nn * f, v2 = vc + (vv - vc) * f;
      pos.push(P.x + N.x * n2, ySign * v2, P.z + N.z * n2);
      depth.push(v2 - mv);
    }
    if (al <= L) {
      const [n2, v2] = shape.lingual(bw, mv);
      lingual.push({ x: P.x + N.x * n2, y: ySign * v2, z: P.z + N.z * n2, u: l < 0 ? -u : u });
    }
  }
  // Faces voltadas para fora nas duas arcadas (embaixo o eixo v aponta para baixo e inverte a ordem).
  const idx: number[] = [];
  for (let r = 0; r < rings - 1; r++) {
    for (let k = 0; k < K; k++) {
      const a = r * K + k, b = r * K + ((k + 1) % K), c = (r + 1) * K + k, d = (r + 1) * K + ((k + 1) % K);
      if (isUpper) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length).fill(1), 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return { geo, lingual };
}

/** Palato (em cima) ou assoalho da boca (embaixo): parte da parede lingual e se curva até a linha média. */
function vaultGeometry(lingual: LingualPoint[], isUpper: boolean, height: (u: number) => number) {
  const R = 12;
  const pos: number[] = [];
  const idx: number[] = [];
  const ySign = isUpper ? 1 : -1;
  for (const side of [1, -1]) {
    const rows = lingual.filter((q) => (side > 0 ? q.u >= 0 : q.u <= 0)).sort((a, b) => Math.abs(a.u) - Math.abs(b.u));
    // A borda acompanha o recorte de cada dente; o meio fica liso (média ao longo da arcada), sem degraus.
    const sigma = 17; // ≈ 0,6 de largura: apaga o recorte de um dente, mantém a subida para o fundo
    const flat = rows.map((_, i) => {
      let sum = 0, wsum = 0;
      for (let j = Math.max(0, i - 3 * sigma); j <= Math.min(rows.length - 1, i + 3 * sigma); j++) {
        const w = Math.exp(-((j - i) ** 2) / (2 * sigma * sigma));
        sum += rows[j].y * w;
        wsum += w;
      }
      return sum / wsum;
    });
    const base = pos.length / 3;
    rows.forEach((q, i) => {
      for (let k = 0; k <= R; k++) {
        const r = k / R;
        const y = lerp(q.y, flat[i], smooth(0, 0.4, r)) + ySign * height(Math.abs(q.u)) * Math.sin((r * Math.PI) / 2);
        pos.push(q.x * (1 - r), y, q.z);
      }
    });
    for (let a = 0; a < rows.length - 1; a++) {
      for (let k = 0; k < R; k++) {
        const i0 = base + a * (R + 1) + k, i1 = i0 + 1, j0 = i0 + R + 1, j1 = j0 + 1;
        idx.push(i0, j0, i1, i1, j0, j1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Língua: elipsoide achatado, com o sulco do meio e a ponta mais estreita. */
function tongueGeometry(rx: number, ry: number, rz: number) {
  const geo = new THREE.SphereGeometry(1, 48, 32);
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k), z = p.getZ(k);
    let y = p.getY(k);
    if (y > 0) y = y * (1 - 0.25 * smooth(0, 1, y)) - 0.14 * Math.exp(-(x * x) / 0.03) * smooth(-0.6, 0.6, z) * y;
    else y = Math.max(y, -0.55);
    const narrow = 1 - 0.28 * smooth(0.2, 1, z);
    p.setXYZ(k, x * rx * narrow, y * ry, z * rz);
  }
  geo.deleteAttribute('uv');
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Corte do dente isolado: fatia as malhas por um plano vertical e desenha as camadas na face cortada.
// ---------------------------------------------------------------------------
type P2 = [number, number];
export type Cut = 'inteiro' | 'vl' | 'md';

/** Corte de uma malha fechada pelo plano x = c ou z = c (no espaço do dente): laços em (u, y), com u = z ou x. */
function sliceMesh(geo: THREE.BufferGeometry, axis: 'x' | 'z', c: number): P2[][] {
  const arr = (geo.attributes.position as THREE.BufferAttribute).array;
  const index = geo.index;
  const triangles = (index ? index.count : geo.attributes.position.count) / 3;
  const ai = axis === 'x' ? 0 : 2, ui = axis === 'x' ? 2 : 0;
  const v = (i: number, k: number) => arr[i * 3 + k];
  const key = (p: P2) => `${Math.round(p[0] * 1e5)}:${Math.round(p[1] * 1e5)}`;
  const at = new Map<string, P2>();
  const links = new Map<string, string[]>();
  const link = (a: string, b: string) => { const l = links.get(a); if (l) l.push(b); else links.set(a, [b]); };
  // Ponto onde a aresta cruza o plano; vértices em ordem fixa para os dois triângulos da aresta darem o mesmo ponto.
  const cross = (i: number, j: number): P2 => {
    if (v(i, 0) > v(j, 0) || (v(i, 0) === v(j, 0) && (v(i, 1) > v(j, 1) || (v(i, 1) === v(j, 1) && v(i, 2) > v(j, 2))))) [i, j] = [j, i];
    const t = (v(i, ai) - c) / (v(i, ai) - v(j, ai));
    return [v(i, ui) + (v(j, ui) - v(i, ui)) * t, v(i, 1) + (v(j, 1) - v(i, 1)) * t];
  };
  for (let f = 0; f < triangles; f++) {
    const a = index ? index.getX(f * 3) : f * 3, b = index ? index.getX(f * 3 + 1) : f * 3 + 1, d = index ? index.getX(f * 3 + 2) : f * 3 + 2;
    const found: P2[] = [];
    for (const [i, j] of [[a, b], [b, d], [d, a]]) if ((v(i, ai) < c) !== (v(j, ai) < c)) found.push(cross(i, j));
    if (found.length !== 2) continue;
    const k1 = key(found[0]), k2 = key(found[1]);
    if (k1 === k2) continue;
    at.set(k1, found[0]); at.set(k2, found[1]);
    link(k1, k2); link(k2, k1);
  }
  const used = new Set<string>();
  const loops: P2[][] = [];
  for (const start of links.keys()) {
    if (used.has(start)) continue;
    const loop: P2[] = [];
    let prev = '', cur: string | undefined = start;
    while (cur && !used.has(cur)) {
      used.add(cur);
      loop.push(at.get(cur)!);
      const next: string | undefined = links.get(cur)!.find((k) => k !== prev && !used.has(k));
      prev = cur;
      cur = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const len2 = (a: P2) => Math.hypot(a[0], a[1]);
const along = (p: P2, dir: P2, t: number): P2 => [p[0] + dir[0] * t, p[1] + dir[1] * t];

/** Distâncias em que o raio (origem + dir·t, t > 0) cruza os laços. */
function rayHits(loops: P2[][], o: P2, dir: P2): number[] {
  const hits: number[] = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i], q = loop[(i + 1) % loop.length];
      const e = sub(q, p), den = dir[0] * e[1] - dir[1] * e[0];
      if (Math.abs(den) < 1e-12) continue;
      const w = sub(p, o);
      const t = (w[0] * e[1] - w[1] * e[0]) / den, s = (w[0] * dir[1] - w[1] * dir[0]) / den;
      if (t > 1e-6 && s >= 0 && s <= 1) hits.push(t);
    }
  }
  return hits;
}

/** Ponto dos laços mais perto de p. */
function nearestOn(loops: P2[][], p: P2): P2 | null {
  let best: P2 | null = null, bd = Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], e = sub(loop[(i + 1) % loop.length], a);
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1]) / (e[0] * e[0] + e[1] * e[1] || 1)));
      const q = along(a, e, t), dd = len2(sub(q, p));
      if (dd < bd) { bd = dd; best = q; }
    }
  }
  return best;
}

/** Trecho do contorno em volta de p, `half` para cada lado (medido ao longo do contorno). */
function arcAround(loop: P2[], p: P2, half: number): P2[] {
  let i0 = 0, bd = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], e = sub(loop[(i + 1) % loop.length], a);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1]) / (e[0] * e[0] + e[1] * e[1] || 1)));
    const dd = len2(sub(along(a, e, t), p));
    if (dd < bd) { bd = dd; i0 = i; }
  }
  const walk = (step: 1 | -1) => {
    const out: P2[] = [];
    let cur = p, left = half, i = step > 0 ? (i0 + 1) % loop.length : i0;
    for (let n = 0; n < loop.length && left > 0; n++) {
      const next = loop[i], seg = len2(sub(next, cur));
      if (seg >= left) { out.push(along(cur, sub(next, cur), left / (seg || 1))); break; }
      out.push(next);
      left -= seg;
      cur = next;
      i = (i + step + loop.length) % loop.length;
    }
    return out;
  };
  return [...walk(-1).reverse(), p, ...walk(1)];
}

/**
 * Lesão de cárie no corte: parte do trecho da superfície da face e entra em cone até a profundidade marcada
 * (esmalte, dentina superficial ou profunda, polpa). Sem profundidade informada, só uma faixa rasa na superfície.
 */
function lesionShape(crown: P2[], dej: P2[][], pulp: P2[][], origin: P2, dir: P2, depth: CariesDepthLevel | undefined): P2[] | null {
  const tExit = Math.max(...rayHits([crown], origin, dir), -1);
  if (tExit <= 0) return null;
  const p = along(origin, dir, tExit);
  const target = nearestOn(pulp, p) ?? origin;
  const toPulp = len2(sub(target, p));
  const inward: P2 = toPulp > 1e-6 ? [(target[0] - p[0]) / toPulp, (target[1] - p[1]) / toPulp] : [-dir[0], -dir[1]];
  const toDej = rayHits(dej, along(p, inward, 1e-4), inward);
  const enamel = Math.min(toDej.length ? Math.min(...toDej) : 0.12, toPulp * 0.6);
  const dentin = Math.max(0, toPulp - enamel);
  const D = depth === 'esmalte' ? enamel * 0.7
    : depth === 'dentina_superficial' ? enamel + dentin * 0.35
      : depth === 'dentina_profunda' ? enamel + dentin * 0.75
        : depth === 'polpa' ? toPulp + 0.05
          : enamel * 0.4;
  const width = depth === 'esmalte' ? 0.16 : depth === 'dentina_superficial' ? 0.24 : depth === 'dentina_profunda' ? 0.3 : depth === 'polpa' ? 0.32 : 0.14;
  const arc = arcAround(crown, p, width / 2);
  const tipC = along(p, inward, D), r = Math.min(0.035, D * 0.3);
  const perp: P2 = [-inward[1], inward[0]];
  const tip: P2[] = [along(tipC, perp, r), along(tipC, inward, r * 0.9), along(tipC, perp, -r)];
  const last = arc[arc.length - 1];
  const lastSide = (last[0] - p[0]) * perp[0] + (last[1] - p[1]) * perp[1];
  return [...arc, ...(lastSide >= 0 ? tip : tip.reverse())];
}
type CariesDepthLevel = 'esmalte' | 'dentina_superficial' | 'dentina_profunda' | 'polpa';

/** Osso fosco, pintado por vértice (crista mais clara, poros). */
const boneMaterial = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });

type Api = {
  refresh: () => void;
  setView: (v: ArchView) => void;
  setLayer: (l: Layer) => void;
  setIsolate: (tooth: string | null) => void;
  setCut: (cut: Cut) => void;
  setEditing: (on: boolean) => void;
  setPen: (pen: Pen, brush: number) => void;
  setSelected: (tooth: string | null) => void;
  reset: () => void;
};

export default function Model3DViewer({
  teeth, view, layer, isolate, cut = 'inteiro', editing = false, onFace, pen = 'off', brush = 0.07, onMarks, selected, onSelect, resetKey,
}: {
  teeth: Record<string, ToothInfo>;
  view: ArchView;
  layer: Layer;
  /** Dente mostrado sozinho (ou null para a arcada). */
  isolate: string | null;
  /** Dente isolado inteiro ou cortado (vestibulolingual / mesiodistal), mostrando esmalte, dentina, polpa e cárie. */
  cut?: Cut;
  /** Edição: clicar numa face do dente isolado chama onFace. */
  editing?: boolean;
  onFace?: (face: Face) => void;
  /** Caneta no dente isolado: arrastar pinta (ou apaga) a cárie na superfície e na face do corte; ao soltar, onMarks. */
  pen?: Pen;
  /** Raio do pincel, no tamanho do modelo (1 ≈ 10 mm). */
  brush?: number;
  onMarks?: (tooth: string, marks: Marks) => void;
  selected: string | null;
  onSelect: (tooth: string | null) => void;
  resetKey: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onFaceRef = useRef(onFace);
  onFaceRef.current = onFace;
  const onMarksRef = useRef(onMarks);
  onMarksRef.current = onMarks;
  const teethRef = useRef(teeth);
  teethRef.current = teeth;

  useEffect(() => {
    const el = host.current!;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, el.clientWidth / el.clientHeight, 0.1, 100);
    // stencil: recorta a marcação pintada na face do corte pelo contorno do dente.
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, stencil: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;
    renderer.localClippingEnabled = true; // corte do dente isolado
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden', 'true');

    // Reflexos suaves de um ambiente neutro (esmalte e gengiva úmidos) + luz principal e de preenchimento.
    const pmrem = new THREE.PMREMGenerator(renderer);
    let envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTexture;
    // O navegador pode tirar o contexto 3D (GPU ocupada, muitas abas); quando devolve, o reflexo do ambiente é refeito.
    const onRestored = () => {
      envTexture.dispose();
      envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTexture;
    };
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(2, 4, 7);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-5, -1, 3);
    scene.add(key, fill, new THREE.HemisphereLight(0xffffff, 0x2a1a1a, 0.35));

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.enablePan = false;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI - 0.12;

    const upper = new THREE.Group();
    const lower = new THREE.Group();
    // Mandíbula levemente aberta, girando numa dobradiça atrás dos molares, como numa boca de verdade.
    const jaw = new THREE.Group();
    scene.add(upper, jaw);
    type ToothEntry = {
      mesh: THREE.Mesh; kind: Kind; mesialSign: number; w: number; d: number; h: number; roots: [number, number];
      /** Posição do dente na arcada, antes da inclinação e da erupção vindas do odontograma. */
      base: THREE.Matrix4;
      /** Lesões no ápice (criadas na primeira vez que o dente tem uma). */
      lesions: THREE.Mesh[] | null;
      /** Para a caneta: vértices agrupados em células, cores sem a marcação e quanto cada vértice está pintado. */
      grid?: Map<string, number[]>;
      baseColors?: Float32Array;
      markWeight?: Float32Array;
    };
    const teethMeshes = new Map<string, ToothEntry>();
    const gums: THREE.Mesh[] = [];
    const soft: { mesh: THREE.Mesh; tokenName: string; fallback: string }[] = []; // palato, assoalho e língua
    const bones: THREE.Mesh[] = []; // osso alveolar das duas arcadas
    const bonePalates: THREE.Mesh[] = []; // palato ósseo

    for (const arch of ['upper', 'lower'] as const) {
      const isUpper = arch === 'upper';
      const group = isUpper ? upper : lower;
      const size = SIZE[arch];
      const sum = size.w.reduce((a, b) => a + b, 0);
      const curve = halfArch(sum, isUpper ? 1.06 : 1);
      const L = curve.getLength();
      // Plano da mordida em y ≈ 0: posteriores se tocam; anteriores superiores passam por cima e à frente dos inferiores.
      const tipY = (i: number) => (i <= 3 ? (isUpper ? -0.18 : 0.06) : isUpper ? 0.02 : -0.02);
      const archTeeth: ArchTooth[] = [];
      let acc = 0;
      for (let i = 1; i <= 8; i++) {
        const w = size.w[i - 1], d = size.d[i - 1], h = size.h[i - 1];
        const roots = ROOTS[arch][i - 1];
        const u = (acc + w / 2) / L;
        archTeeth.push({ kind: KIND_BY_POS[i - 1], start: acc, end: acc + w, d, h, vTip: isUpper ? tipY(i) : -tipY(i), root: roots[1] * h });
        acc += w;
        const pt = curve.getPointAt(Math.min(1, u));
        const tg = curve.getTangentAt(Math.min(1, u));
        const angle = Math.atan2(-tg.z, tg.x);
        for (const side of [1, -1]) {
          const q = isUpper ? (side === 1 ? 2 : 1) : side === 1 ? 3 : 4;
          // Mesial no eixo x da geometria: embaixo = -lado; em cima o giro de 180° (coroa para baixo) inverte o x.
          const mesialSign = isUpper ? side : -side;
          const mat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.22 });
          const mesh = new THREE.Mesh(toothGeometry(KIND_BY_POS[i - 1], w * 0.97, d, h, roots, mesialSign), mat);
          mesh.rotation.set(0, side * angle, isUpper ? Math.PI : 0);
          mesh.position.set(side * pt.x, isUpper ? tipY(i) + h / 2 : tipY(i) - h / 2, pt.z);
          mesh.userData.tooth = `${q}${i}`;
          group.add(mesh);
          mesh.updateMatrix();
          teethMeshes.set(`${q}${i}`, { mesh, kind: KIND_BY_POS[i - 1], mesialSign, w: w * 0.97, d, h, roots, base: mesh.matrix.clone(), lesions: null });
        }
      }
      const gumBand = bandGeometry(curve, L, archTeeth, isUpper, GUM);
      const gum = new THREE.Mesh(gumBand.geo, new THREE.MeshPhysicalMaterial({
        vertexColors: true, roughness: 0.38, clearcoat: 0.45, clearcoatRoughness: 0.3, side: THREE.DoubleSide,
      }));
      gums.push(gum);
      group.add(gum);
      // Osso alveolar por baixo da gengiva (camadas Osso e Raízes).
      const boneBand = bandGeometry(curve, L, archTeeth, isUpper, BONE);
      const bone = new THREE.Mesh(boneBand.geo, boneMaterial());
      bones.push(bone);
      group.add(bone);
      if (isUpper) {
        // Palato ósseo: parte da parede palatina do osso, um pouco acima do palato de mucosa.
        const pg = vaultGeometry(boneBand.lingual, true, (u) => 0.5 + 0.5 * u);
        const count = pg.attributes.position.count;
        pg.setAttribute('aDepth', new THREE.Float32BufferAttribute(new Array(count).fill(0.9), 1));
        pg.setAttribute('color', new THREE.Float32BufferAttribute(new Array(count * 3).fill(1), 3));
        const palate = new THREE.Mesh(pg, boneMaterial());
        bonePalates.push(palate);
        group.add(palate);
      }
      const vault = new THREE.Mesh(
        vaultGeometry(gumBand.lingual, isUpper, isUpper ? (u) => 0.45 + 0.5 * u : (u) => 0.3 + 0.25 * u),
        new THREE.MeshPhysicalMaterial({ roughness: 0.45, clearcoat: 0.3, side: THREE.DoubleSide }),
      );
      group.add(vault);
      soft.push({ mesh: vault, tokenName: isUpper ? '--model-palate' : '--model-gum-deep', fallback: isUpper ? '#dd8e86' : '#c25a5c' });
      if (!isUpper) {
        // Língua entre as paredes linguais, um pouco abaixo da mordida.
        const mid = curve.getPointAt(0.55);
        const inner = mid.x - (0.78 / 2) * 0.74 - 0.2;
        const front = curve.getPointAt(0).z - 0.55;
        const back = curve.getPointAt(1).z - 0.35;
        const tongue = new THREE.Mesh(tongueGeometry(inner * 0.88, 0.42, (front - back) / 2),
          new THREE.MeshPhysicalMaterial({ roughness: 0.55, clearcoat: 0.35, clearcoatRoughness: 0.4, sheen: 0.4 }));
        tongue.position.set(0, -0.62, (front + back) / 2);
        group.add(tongue);
        soft.push({ mesh: tongue, tokenName: '--model-tongue', fallback: '#d2716b' });
        // Dobradiça atrás dos molares.
        const hingeZ = back - 0.6;
        jaw.position.set(0, 0.9, hingeZ);
        lower.position.set(0, -0.9, -hingeZ - 0.3);
        jaw.add(lower);
        jaw.rotation.x = 0.2;
      }
    }

    let selectedTooth: string | null = null;
    let archView: ArchView = 'ambas';
    let layerNow: Layer = 'gengiva';
    let isolated: string | null = null;
    let cutNow: Cut = 'inteiro';
    let editingNow = false;
    let clipWorld: THREE.Plane | null = null; // plano do corte, no espaço do mundo
    // Corte atual: tampa com as camadas e a cárie pintada à mão (eixo do plano e onde ficam os discos).
    let section: { mesh: THREE.Mesh; group: THREE.Group; marks: THREE.InstancedMesh; axis: 'x' | 'z'; at: number } | null = null;
    const MAX_MARKS = 2000; // pontos por lista (o mesmo limite da API)
    const work = new THREE.Color();
    const black = new THREE.Color(0, 0, 0);
    const mixInto = (out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number) => out.copy(a).lerp(b, Math.min(1, Math.max(0, t)));

    const lesionMaterial = new THREE.MeshStandardMaterial({ color: token('--model-lesion', '#5a2a2a'), roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
    /**
     * Posição de cada dente vinda do odontograma: inclinação mesiodistal em torno do colo (+ = coroa para a mesial),
     * semi-incluso ou incluso afundando o dente no osso (a gengiva cobre a coroa) e lesão no ápice de cada raiz.
     */
    const applyPositions = () => {
      const local = new THREE.Matrix4(), step = new THREE.Matrix4();
      for (const [n, t] of teethMeshes) {
        const info = teethRef.current[n];
        const cy = -0.45 * t.h; // colo: centro da inclinação
        const drop = info?.eruption === 'incluso' ? t.h + 0.2 : info?.eruption === 'parcial' ? t.h * 0.55 : 0;
        const theta = (-t.mesialSign * (info?.tilt ?? 0) * Math.PI) / 180;
        local.makeTranslation(0, cy - drop, 0).multiply(step.makeRotationZ(theta)).multiply(step.makeTranslation(0, -cy, 0));
        t.mesh.matrix.copy(t.base).multiply(local);
        t.mesh.matrix.decompose(t.mesh.position, t.mesh.quaternion, t.mesh.scale);
        const lesion = Boolean(info?.periapical) && info?.status !== 'ausente';
        if (lesion && !t.lesions) {
          t.lesions = rootSpecs(t.kind, t.w, t.d, t.h, t.roots, t.mesialSign).map((s) => {
            const m = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.07, Math.min(0.12, (s.rx + s.rz) * 0.35)), 20, 14), lesionMaterial);
            m.position.set(s.offX + s.tiltX * s.len, s.y0 - s.len, s.offZ + s.tiltZ * s.len);
            t.mesh.add(m);
            return m;
          });
        }
        t.lesions?.forEach((m) => { m.visible = lesion; });
      }
    };
    applyPositions();

    /** Destaque do dente selecionado; com o dente isolado fica desligado, para as cores das faces ficarem fiéis. */
    const highlight = () => {
      const primary = new THREE.Color(token('--color-primary', '#0e4a4f'));
      for (const [n, { mesh }] of teethMeshes) {
        const on = n === selectedTooth && !isolated;
        const mat = mesh.material as THREE.MeshPhysicalMaterial;
        mat.emissive.copy(on ? primary : black);
        mat.emissiveIntensity = on ? 0.5 : 0;
      }
    };

    // -------------------------------------------------------------------------
    // Caneta: cárie pintada à mão na superfície do dente (cor por vértice, por cima da cor de base).
    // -------------------------------------------------------------------------
    const CELL = 0.08;
    const gridOf = (t: ToothEntry) => {
      if (t.grid) return t.grid;
      const p = t.mesh.geometry.attributes.position as THREE.BufferAttribute;
      const grid = new Map<string, number[]>();
      for (let i = 0; i < p.count; i++) {
        const key = `${Math.floor(p.getX(i) / CELL)},${Math.floor(p.getY(i) / CELL)},${Math.floor(p.getZ(i) / CELL)}`;
        const list = grid.get(key);
        if (list) list.push(i); else grid.set(key, [i]);
      }
      t.grid = grid;
      return grid;
    };
    /** Um toque do pincel no ponto (x, y, z) do dente: os vértices ao alcance ficam da cor da cárie, com borda suave. */
    const dab = (t: ToothEntry, x: number, y: number, z: number, r: number, color: THREE.Color) => {
      const grid = gridOf(t);
      const p = t.mesh.geometry.attributes.position as THREE.BufferAttribute;
      const colors = t.mesh.geometry.attributes.color as THREE.BufferAttribute;
      const base = t.baseColors!, weight = t.markWeight!;
      const lo = (v: number) => Math.floor((v - r) / CELL), hi = (v: number) => Math.floor((v + r) / CELL);
      for (let cx = lo(x); cx <= hi(x); cx++) {
        for (let cy = lo(y); cy <= hi(y); cy++) {
          for (let cz = lo(z); cz <= hi(z); cz++) {
            for (const i of grid.get(`${cx},${cy},${cz}`) ?? []) {
              const d = Math.hypot(p.getX(i) - x, p.getY(i) - y, p.getZ(i) - z);
              const w = d < r ? Math.max(weight[i], 1 - smooth(r * 0.55, r, d)) : weight[i];
              if (w === weight[i]) continue;
              weight[i] = w;
              const k = w * 0.92;
              colors.setXYZ(i, base[i * 3] + (color.r - base[i * 3]) * k, base[i * 3 + 1] + (color.g - base[i * 3 + 1]) * k, base[i * 3 + 2] + (color.b - base[i * 3 + 2]) * k);
            }
          }
        }
      }
      colors.needsUpdate = true;
    };
    /** Volta às cores de base do dente e pinta de novo toda a marcação da superfície. */
    const paintMarks = (t: ToothEntry, surface: number[][] | undefined, color: THREE.Color) => {
      const colors = t.mesh.geometry.attributes.color as THREE.BufferAttribute;
      if (!t.baseColors) return;
      (colors.array as Float32Array).set(t.baseColors);
      t.markWeight = new Float32Array(colors.count);
      for (const [x, y, z, r] of surface ?? []) dab(t, x, y, z, r, color);
      colors.needsUpdate = true;
    };
    const caries = () => new THREE.Color(token('--odonto-carie', '#c8372d'));

    const recolor = () => {
      const col = (name: string, fb: string) => new THREE.Color(token(name, fb));
      const body = col('--model-tooth', '#efe9dc'), neck = col('--model-tooth-neck', '#e2d0aa'), edge = col('--model-tooth-edge', '#f3f5f4');
      const root = col('--model-root', '#dcc79c');
      const gum = col('--model-gum', '#e3938c'), gumDeep = col('--model-gum-deep', '#c25a5c');
      const bone = col('--model-bone', '#d6c6a6'), boneDeep = col('--model-bone-deep', '#a38a62');
      const white = new THREE.Color(1, 1, 1);
      const statusColor: Record<string, THREE.Color> = Object.fromEntries(
        Object.entries(STATUS_TOKEN).map(([k, v]) => [k, col(v, '#888888')]),
      );
      const tmp = new THREE.Color();
      for (const [n, entry] of teethMeshes) {
        const { mesh, kind, mesialSign } = entry;
        const info = teethRef.current[n];
        const st = info?.status ?? 'higido';
        const faces = info?.faces ?? [];
        const g = mesh.geometry;
        const colors = g.attributes.color as THREE.BufferAttribute;
        const aS = g.attributes.aS as THREE.BufferAttribute, aPhi = g.attributes.aPhi as THREE.BufferAttribute;
        const aG = g.attributes.aGroove as THREE.BufferAttribute, aPart = g.attributes.aPart as THREE.BufferAttribute;
        const anterior = kind === 'incisivo' || kind === 'canino';
        const centers: Record<Face, number> = {
          V: Math.PI / 2, L: -Math.PI / 2, M: mesialSign > 0 ? 0 : Math.PI, D: mesialSign > 0 ? Math.PI : 0, O: 0,
        };
        const faceWeight = (f: Face, s: number, phi: number) => {
          // Oclusal: a mesa oclusal nos posteriores; nos anteriores, a borda incisal e o terço incisal (visível de frente).
          if (f === 'O') return anterior ? 1 - smooth(0.3, 0.4, s) : 1 - smooth(0.13, 0.2, s);
          const band = smooth(0.22, 0.3, s) * (1 - smooth(0.62, 0.72, s)); // terço médio da face
          return band * (1 - smooth(0.5, 0.8, angDiff(phi, centers[f])));
        };
        for (let k = 0; k < colors.count; k++) {
          const s = aS.getX(k);
          if (aPart.getX(k) === 1) {
            tmp.copy(st === 'tratamento_canal' ? statusColor.tratamento_canal : root);
          } else {
            // Esmalte: colo mais amarelado, borda incisal mais clara; sulcos levemente escurecidos.
            mixInto(tmp, body, edge, anterior ? (1 - smooth(0.1, 0.32, s)) * 0.75 : 0);
            mixInto(tmp, tmp, neck, smooth(0.55, 0.85, s) * 0.85);
            mixInto(tmp, tmp, black, 0.3 * aG.getX(k));
            if (st === 'coroa') tmp.copy(statusColor.coroa);
            else if (BY_FACE.has(st)) {
              const wgt = faces.length ? Math.max(...faces.map((f) => faceWeight(f, s, aPhi.getX(k)))) : 0.3;
              mixInto(tmp, tmp, statusColor[st], wgt);
            } else if (st === 'tratamento_canal') {
              mixInto(tmp, tmp, statusColor.tratamento_canal, 1 - smooth(0.05, 0.11, s)); // acesso no topo
            }
          }
          colors.setXYZ(k, tmp.r, tmp.g, tmp.b);
        }
        colors.needsUpdate = true;
        // Cárie marcada à mão por cima (guardando as cores de base para a caneta repintar).
        entry.baseColors = Float32Array.from(colors.array as Float32Array);
        entry.markWeight = new Float32Array(colors.count);
        if (info?.marks?.surface?.length) paintMarks(entry, info.marks.surface, statusColor.carie);
        const mat = mesh.material as THREE.MeshPhysicalMaterial;
        mat.metalness = st === 'coroa' ? 0.6 : 0;
        mat.roughness = st === 'coroa' ? 0.22 : 0.3;
      }
      for (const gm of gums) {
        const colors = gm.geometry.attributes.color as THREE.BufferAttribute;
        const depth = gm.geometry.attributes.aDepth as THREE.BufferAttribute;
        for (let k = 0; k < colors.count; k++) {
          const dd = depth.getX(k);
          // Gengiva inserida (mais clara) perto dos dentes; mucosa mais avermelhada no fundo.
          mixInto(work, gum, gumDeep, smooth(0.35, 1.0, dd));
          if (dd < 0.08) work.lerp(white, 0.06);
          colors.setXYZ(k, work.r, work.g, work.b);
        }
        colors.needsUpdate = true;
      }
      for (const bm of [...bones, ...bonePalates]) {
        const colors = bm.geometry.attributes.color as THREE.BufferAttribute;
        const depth = bm.geometry.attributes.aDepth as THREE.BufferAttribute;
        const p = bm.geometry.attributes.position as THREE.BufferAttribute;
        for (let k = 0; k < colors.count; k++) {
          // Crista mais clara (osso cortical); mais para o fundo, tom mais escuro; poros espalhados.
          const t = 0.05 + 0.45 * smooth(0.1, 1.6, depth.getX(k)) + 0.36 * (grain(p.getX(k), p.getY(k), p.getZ(k)) - 0.5);
          mixInto(work, bone, boneDeep, t);
          colors.setXYZ(k, work.r, work.g, work.b);
        }
        colors.needsUpdate = true;
      }
      for (const s of soft) (s.mesh.material as THREE.MeshPhysicalMaterial).color.set(token(s.tokenName, s.fallback));
      highlight();
    };

    /**
     * O que aparece: com um dente isolado, só ele. Senão, as arcadas escolhidas, sem os dentes ausentes, e a camada:
     * gengiva (com palato, assoalho e língua), osso (com o palato ósseo) ou raízes (osso transparente).
     */
    const apply = () => {
      const arch = !isolated;
      upper.visible = !arch || archView !== 'inferior';
      jaw.visible = !arch || archView !== 'superior';
      for (const [n, { mesh }] of teethMeshes) {
        mesh.visible = arch ? (teethRef.current[n]?.status ?? 'higido') !== 'ausente' : n === isolated;
      }
      for (const gm of gums) gm.visible = arch && layerNow === 'gengiva';
      for (const s of soft) s.mesh.visible = arch && layerNow === 'gengiva';
      // Osso transparente: só a casca externa (sem as faces de dentro, que escureceriam o vidro).
      const see = layerNow === 'raizes';
      for (const bm of bones) {
        bm.visible = arch && layerNow !== 'gengiva';
        const m = bm.material as THREE.MeshStandardMaterial;
        if (m.transparent !== see) {
          m.transparent = see;
          m.depthWrite = !see;
          m.side = see ? THREE.FrontSide : THREE.DoubleSide;
          m.needsUpdate = true;
        }
        m.opacity = see ? 0.22 : 1;
      }
      for (const pm of bonePalates) pm.visible = arch && layerNow === 'osso';
    };
    recolor();
    apply();

    // Câmera: de frente, um pouco acima, com a boca inteira no quadro.
    const box = new THREE.Box3().setFromObject(scene);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
    const fit = (radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 0.6;
    const home = () => {
      controls.minDistance = radius * 0.8;
      controls.maxDistance = fit * 2;
      camera.position.set(center.x, center.y + radius * 0.22, center.z + fit);
      controls.target.copy(center);
      controls.update();
    };
    home();

    /**
     * Dente isolado visto de `side` (no espaço do dente: +z = vestibular, ±x = mesial/distal), um pouco inclinado
     * (`tilt`) para mostrar também a face oclusal/incisal.
     */
    const frameTooth = (n: string, side = new THREE.Vector3(0, 0, 1), tilt = 0.4) => {
      const mesh = teethMeshes.get(n)?.mesh;
      if (!mesh) return;
      scene.updateMatrixWorld(true);
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      const sphere = mesh.geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld);
      const q = mesh.getWorldQuaternion(new THREE.Quaternion());
      const dir = side.clone().applyQuaternion(q).multiplyScalar(Math.cos(tilt))
        .addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(q), Math.sin(tilt)).normalize();
      const dist = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.08;
      controls.minDistance = sphere.radius * 1.1;
      controls.maxDistance = dist * 3;
      camera.position.copy(sphere.center).addScaledVector(dir, dist);
      controls.target.copy(sphere.center);
      controls.update();
    };

    /** Volta a mostrar o dente inteiro. */
    const clearSection = () => {
      if (!section) return;
      const mat = section.mesh.material as THREE.MeshPhysicalMaterial;
      mat.clippingPlanes = null;
      mat.needsUpdate = true;
      lesionMaterial.clippingPlanes = null;
      lesionMaterial.needsUpdate = true;
      section.marks.dispose();
      section.mesh.remove(section.group);
      section.group.traverse((o) => {
        if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
      });
      section = null;
      clipWorld = null;
    };

    /**
     * Corte do dente isolado: V-L (vestibulolingual, plano x = c) ou M-D (mesiodistal, plano z = c). Em dente de
     * várias raízes o plano passa pela raiz mesial (V-L) ou pelas vestibulares (M-D), como numa radiografia. Na face
     * cortada: esmalte, dentina (coroa e raízes), polpa (câmara e canais) e a cárie até a profundidade marcada.
     */
    const buildSection = () => {
      clearSection();
      if (!isolated || cutNow === 'inteiro') return;
      const { mesh, kind, mesialSign, w, d, h, roots } = teethMeshes.get(isolated)!;
      const specs = rootSpecs(kind, w, d, h, roots, mesialSign);
      const axis = cutNow === 'vl' ? 'x' : 'z';
      let c = 1e-4;
      if (axis === 'x' && specs.some((s) => Math.abs(s.offX) > 0.5 * s.rx)) c = mesialSign * Math.max(...specs.map((s) => Math.abs(s.offX))) + 1e-5;
      const buccal = specs.filter((s) => s.offZ > 0.5 * s.rz);
      if (axis === 'z' && buccal.length) c = Math.max(...buccal.map((s) => s.offZ)) + 1e-5;
      const outer = sliceMesh(mesh.geometry, axis, c);
      if (!outer.length) return;
      // Fica a metade lingual (M-D) ou a distal (V-L); a face cortada olha para o lado que saiu.
      const keep = axis === 'z' ? -1 : -mesialSign;
      scene.updateMatrixWorld(true);
      clipWorld = new THREE.Plane(axis === 'x' ? new THREE.Vector3(keep, 0, 0) : new THREE.Vector3(0, 0, keep), -keep * c)
        .applyMatrix4(mesh.matrixWorld);
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      mat.clippingPlanes = [clipWorld];
      mat.needsUpdate = true;
      lesionMaterial.clippingPlanes = [clipWorld]; // a lesão no ápice também aparece cortada
      lesionMaterial.needsUpdate = true;

      const info = teethRef.current[isolated];
      const st = info?.status ?? 'higido';
      const anterior = kind === 'incisivo' || kind === 'canino';
      const cy = -0.45 * h; // altura do colo
      const scaled = (loops: P2[][], ku: number, ky: number) => loops.map((l) => l.map(([u, y]): P2 => [u * ku, cy + (y - cy) * ky]));
      const top = (l: P2[]) => Math.max(...l.map((p) => p[1]));
      const crownLoop = outer.reduce((a, b) => (top(b) > top(a) ? b : a));
      const rootLoops = outer.filter((l) => l !== crownLoop);
      const crown = crownGeometry(kind, w, d, h);
      // Junção esmalte-dentina: esmalte de ~2 mm no topo e ~1 mm nas paredes.
      const eSide = anterior ? 0.08 : 0.1, eTop = anterior ? 0.16 : 0.2;
      const kAxis = axis === 'x' ? (w - 2 * eSide) / w : (d - 2 * eSide) / d;
      const kU = axis === 'x' ? (d - 2 * eSide) / d : (w - 2 * eSide) / w;
      const dej = scaled(sliceMesh(crown, axis, c / kAxis), kU, (0.98 * h - eTop) / (0.98 * h));
      // Polpa: câmara (a coroa em miniatura, com os cornos sob as cúspides) e os canais dentro das raízes.
      const pk = anterior ? 0.3 : 0.42, pky = anterior ? 0.58 : 0.46;
      const chamber = scaled(sliceMesh(crown, axis, c / pk), pk, pky);
      crown.dispose();
      const canals = specs.flatMap((s) => {
        const g = rootGeometry({ ...s, rx: s.rx * 0.22, rz: s.rz * 0.22, len: s.len * 0.97 });
        const loops = sliceMesh(g, axis, c);
        g.dispose();
        return loops;
      });
      const pulp = [...chamber, ...canals];

      // Cárie nas faces que o plano corta: V e L no corte V-L, M e D no M-D, O nos dois.
      const lesions: P2[][] = [];
      if (st === 'carie') {
        const us = crownLoop.map((p) => p[0]);
        const uc = (Math.min(...us) + Math.max(...us)) / 2;
        for (const f of info?.faces ?? []) {
          const dir: P2 | null = f === 'O' ? [0, 1]
            : axis === 'x' ? (f === 'V' ? [1, 0] : f === 'L' ? [-1, 0] : null)
              : f === 'M' ? [mesialSign, 0] : f === 'D' ? [-mesialSign, 0] : null;
          if (!dir) continue;
          const shape = lesionShape(crownLoop, dej, pulp, [uc, f === 'O' ? -0.1 * h : -0.05 * h], dir, info?.depth?.[f]);
          if (shape) lesions.push(shape);
        }
      }

      const group = new THREE.Group();
      const cap = (loops: P2[][], color: string, layer: number) => {
        const at = c - keep * layer * 0.0012; // camadas levemente à frente umas das outras, do lado cortado
        let material: THREE.MeshStandardMaterial | null = null;
        for (const loop of loops) {
          const pts = loop.filter((p, i) => i === 0 || len2(sub(p, loop[i - 1])) > 1e-6);
          if (pts.length < 3) continue;
          const geo = new THREE.ShapeGeometry(new THREE.Shape(pts.map(([u, y]) => new THREE.Vector2(u, y))));
          const pos = geo.attributes.position as THREE.BufferAttribute;
          for (let k = 0; k < pos.count; k++) {
            const u = pos.getX(k), y = pos.getY(k);
            if (axis === 'x') pos.setXYZ(k, at, y, u); else pos.setXYZ(k, u, y, at);
          }
          geo.computeVertexNormals();
          // Cada camada marca o stencil: a cárie pintada à mão só aparece por cima do dente cortado.
          material ??= new THREE.MeshStandardMaterial({
            color, roughness: 0.75, metalness: 0, side: THREE.DoubleSide,
            stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
          });
          const capMesh = new THREE.Mesh(geo, material);
          capMesh.renderOrder = layer;
          group.add(capMesh);
        }
      };
      cap([crownLoop], st === 'coroa' ? token('--odonto-coroa', '#b7790f') : token('--model-tooth', '#efe9dc'), 1);
      cap([...rootLoops, ...dej], token('--model-dentin', '#e6cf9a'), 2);
      cap(pulp, st === 'tratamento_canal' ? token('--odonto-canal', '#7346c2') : token('--model-pulp', '#e39aa0'), 3);
      cap(lesions, token('--odonto-carie', '#c8372d'), 4);
      // Cárie pintada à mão na face do corte: discos (um por toque do pincel), só dentro do contorno do dente.
      const marks = new THREE.InstancedMesh(
        new THREE.CircleGeometry(1, 24),
        new THREE.MeshStandardMaterial({
          color: token('--odonto-carie', '#c8372d'), roughness: 0.7, metalness: 0, side: THREE.DoubleSide,
          stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc,
          stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
        }),
        MAX_MARKS,
      );
      marks.renderOrder = 5;
      marks.count = 0;
      marks.frustumCulled = false;
      group.add(marks);
      mesh.add(group);
      section = { mesh, group, marks, axis, at: c - keep * 5 * 0.0012 };
      drawCutMarks(info?.marks?.[cutNow] ?? []);
    };

    /** Desenha os toques do pincel na face do corte atual. */
    const drawCutMarks = (points: number[][]) => {
      if (!section) return;
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      const sideways = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      const n = Math.min(points.length, MAX_MARKS);
      for (let i = 0; i < n; i++) {
        const [u, y, r] = points[i];
        if (section.axis === 'x') { p.set(section.at, y, u); q.copy(sideways); } else { p.set(u, y, section.at); q.identity(); }
        s.set(r, r, r);
        section.marks.setMatrixAt(i, m.compose(p, q, s));
      }
      section.marks.count = n;
      section.marks.instanceMatrix.needsUpdate = true;
    };

    /** Câmera do dente isolado: pela vestibular (inteiro e M-D) ou pela mesial (V-L), de frente para o corte. */
    const frameCut = () => {
      if (!isolated) return;
      const { mesialSign } = teethMeshes.get(isolated)!;
      if (cutNow === 'md') frameTooth(isolated, new THREE.Vector3(0, 0, 1), 0.12);
      else if (cutNow === 'vl') frameTooth(isolated, new THREE.Vector3(mesialSign, 0, 0), 0.12);
      else frameTooth(isolated);
    };

    let penNow: Pen = 'off';
    let brushNow = 0.07;
    /** Caneta ligada no dente isolado: botão esquerdo (ou um dedo) pinta; o direito (ou dois dedos) gira; a roda aproxima. */
    const configureControls = () => {
      const painting = penNow !== 'off' && Boolean(isolated);
      controls.mouseButtons.LEFT = painting ? null : THREE.MOUSE.ROTATE;
      controls.mouseButtons.RIGHT = painting ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      controls.touches.ONE = painting ? null : THREE.TOUCH.ROTATE;
      controls.touches.TWO = painting ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN;
    };

    const setIsolate = (n: string | null) => {
      const next = n && teethMeshes.has(n) ? n : null;
      if (next === isolated) return;
      isolated = next;
      apply();
      highlight();
      buildSection();
      configureControls();
      if (isolated) frameCut(); else home();
    };

    api.current = {
      refresh: () => { recolor(); applyPositions(); apply(); buildSection(); },
      setView: (v) => { archView = v; apply(); },
      setLayer: (l) => { layerNow = l; apply(); },
      setIsolate,
      setCut: (cut) => {
        if (cut === cutNow) return;
        cutNow = cut;
        buildSection();
        frameCut();
      },
      setEditing: (on) => { editingNow = on; },
      setPen: (p, b) => {
        finishStroke();
        penNow = p;
        brushNow = b;
        configureControls();
      },
      setSelected: (t) => { selectedTooth = t; highlight(); },
      reset: () => (isolated ? frameCut() : home()),
    };

    /** Face do dente no ponto clicado, pela posição na coroa (raiz não tem face). */
    const faceAt = (hit: THREE.Intersection): Face | null => {
      const info = teethMeshes.get(hit.object.userData.tooth as string);
      if (!info || !hit.face) return null;
      const g = info.mesh.geometry;
      const local = info.mesh.worldToLocal(hit.point.clone());
      const pos = g.attributes.position as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      let best = hit.face.a, bd = Infinity;
      for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
        const dd = local.distanceToSquared(v.fromBufferAttribute(pos, i));
        if (dd < bd) { bd = dd; best = i; }
      }
      if ((g.attributes.aPart as THREE.BufferAttribute).getX(best) === 1) return null;
      const s = (g.attributes.aS as THREE.BufferAttribute).getX(best), phi = (g.attributes.aPhi as THREE.BufferAttribute).getX(best);
      const anterior = info.kind === 'incisivo' || info.kind === 'canino';
      if (s < (anterior ? 0.35 : 0.17)) return 'O';
      const centers: [Face, number][] = [['V', Math.PI / 2], ['L', -Math.PI / 2], ['M', info.mesialSign > 0 ? 0 : Math.PI], ['D', info.mesialSign > 0 ? Math.PI : 0]];
      return centers.reduce((a, b) => (angDiff(phi, b[1]) < angDiff(phi, a[1]) ? b : a))[0];
    };

    // Clique (sem arrastar) seleciona o dente. Superfícies opacas na frente (gengiva, osso) seguram o clique:
    // não dá para pegar uma raiz através delas. Com o dente isolado, clicar fora não desfaz a seleção; na edição,
    // clicar numa face do dente marca ou desmarca a face. A metade cortada não recebe clique.
    const ray = new THREE.Raycaster();
    const setRay = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    };

    /** Onde o pincel toca: a face do corte (quando está na frente) ou a superfície do dente isolado (na metade que ficou). */
    const penHit = (e: PointerEvent): { kind: 'surface' | 'vl' | 'md'; local: THREE.Vector3 } | null => {
      if (!isolated) return null;
      const t = teethMeshes.get(isolated)!;
      setRay(e);
      const caps = section ? section.group.children.filter((o) => o !== section!.marks) : [];
      const onCut = caps.length ? ray.intersectObjects(caps, false)[0] : undefined;
      const onSurface = ray.intersectObject(t.mesh, false).find((x) => !clipWorld || clipWorld.distanceToPoint(x.point) >= -1e-4);
      if (onCut && cutNow !== 'inteiro' && (!onSurface || onCut.distance <= onSurface.distance + 1e-3)) {
        return { kind: cutNow, local: t.mesh.worldToLocal(onCut.point.clone()) };
      }
      return onSurface ? { kind: 'surface', local: t.mesh.worldToLocal(onSurface.point.clone()) } : null;
    };

    // Traço em andamento: cópia da marcação do dente, que a tela recebe (onMarks) quando o botão é solto.
    let stroke: {
      tooth: string; marks: { surface: number[][]; vl: number[][]; md: number[][] }; last: number[] | null; color: THREE.Color; changed: boolean;
    } | null = null;
    const touchAt = (hit: { kind: 'surface' | 'vl' | 'md'; local: THREE.Vector3 }) => {
      const s = stroke!;
      const t = teethMeshes.get(s.tooth)!;
      const r = brushNow;
      const { x, y, z } = hit.local;
      if (hit.kind === 'surface') {
        if (penNow === 'apagar') {
          const kept = s.marks.surface.filter((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) > r);
          if (kept.length !== s.marks.surface.length) { s.marks.surface = kept; s.changed = true; paintMarks(t, kept, s.color); }
          return;
        }
        const prev = s.last?.length === 4 ? s.last : null;
        const gap = prev ? Math.hypot(prev[0] - x, prev[1] - y, prev[2] - z) : Infinity;
        if (gap < r * 0.35) return;
        // Arraste rápido: preenche o caminho desde o último toque, para o traço não sair picotado.
        const steps = prev && gap > r * 0.6 ? Math.min(40, Math.ceil(gap / (r * 0.5))) : 1;
        for (let i = 1; i <= steps && s.marks.surface.length < MAX_MARKS; i++) {
          const k = i / steps;
          const pt = prev ? [prev[0] + (x - prev[0]) * k, prev[1] + (y - prev[1]) * k, prev[2] + (z - prev[2]) * k, r] : [x, y, z, r];
          s.marks.surface.push(pt);
          dab(t, pt[0], pt[1], pt[2], r, s.color);
        }
        s.last = [x, y, z, r];
        s.changed = true;
        return;
      }
      const u = section?.axis === 'x' ? z : x;
      const list = s.marks[hit.kind];
      if (penNow === 'apagar') {
        const kept = list.filter((p) => Math.hypot(p[0] - u, p[1] - y) > r);
        if (kept.length !== list.length) { s.marks[hit.kind] = kept; s.changed = true; drawCutMarks(kept); }
        return;
      }
      const prev = s.last?.length === 3 ? s.last : null;
      const gap = prev ? Math.hypot(prev[0] - u, prev[1] - y) : Infinity;
      if (gap < r * 0.35) return;
      const steps = prev && gap > r * 0.6 ? Math.min(40, Math.ceil(gap / (r * 0.5))) : 1;
      for (let i = 1; i <= steps && list.length < MAX_MARKS; i++) {
        const k = i / steps;
        list.push(prev ? [prev[0] + (u - prev[0]) * k, prev[1] + (y - prev[1]) * k, r] : [u, y, r]);
      }
      s.last = [u, y, r];
      s.changed = true;
      drawCutMarks(list);
    };
    const finishStroke = () => {
      if (!stroke) return;
      const s = stroke;
      stroke = null;
      if (!s.changed) return;
      const round = (v: number) => Math.round(v * 1000) / 1000;
      const out: Marks = {};
      for (const k of ['surface', 'vl', 'md'] as const) if (s.marks[k].length) out[k] = s.marks[k].map((p) => p.map(round));
      onMarksRef.current?.(s.tooth, out);
    };

    const visibleIn = (m: THREE.Object3D) => m.visible && m.parent!.visible && (m.parent !== lower || jaw.visible);
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
      if (stroke || penNow === 'off' || !isolated || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const hit = penHit(e);
      if (!hit) return;
      const m = teethRef.current[isolated]?.marks ?? {};
      stroke = {
        tooth: isolated, marks: { surface: [...(m.surface ?? [])], vl: [...(m.vl ?? [])], md: [...(m.md ?? [])] },
        last: null, color: caries(), changed: false,
      };
      renderer.domElement.setPointerCapture(e.pointerId);
      touchAt(hit);
    };
    const onMove = (e: PointerEvent) => {
      if (!stroke) return;
      const hit = penHit(e);
      if (hit) touchAt(hit);
    };
    const onCancel = () => finishStroke();
    const onUp = (e: PointerEvent) => {
      if (stroke) { finishStroke(); return; }
      if (penNow !== 'off' && isolated) return; // com a caneta ligada, clique não seleciona
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      setRay(e);
      const candidates: THREE.Object3D[] = [...teethMeshes.values()].map((t) => t.mesh).filter(visibleIn);
      if (!isolated && layerNow === 'gengiva') candidates.push(...gums.filter(visibleIn), ...soft.map((s) => s.mesh).filter(visibleIn));
      if (!isolated && layerNow === 'osso') candidates.push(...bones.filter(visibleIn), ...bonePalates.filter(visibleIn));
      const hit = ray.intersectObjects(candidates, false).find((x) => !clipWorld || clipWorld.distanceToPoint(x.point) >= -1e-4);
      const tooth = hit?.object.userData.tooth as string | undefined;
      if (isolated && editingNow) {
        const face = hit && tooth === isolated ? faceAt(hit) : null;
        if (face) onFaceRef.current?.(face);
        return;
      }
      if (isolated && !tooth) return;
      onSelectRef.current(tooth ?? null);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerup', onUp);
    renderer.domElement.addEventListener('pointercancel', onCancel);

    const resize = new ResizeObserver(() => {
      camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    });
    resize.observe(el);
    const themeWatch = new MutationObserver(recolor);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });

    let frame = 0;
    const loop = () => { controls.update(); renderer.render(scene, camera); frame = requestAnimationFrame(loop); };
    loop();

    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      themeWatch.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointercancel', onCancel);
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
      });
      envTexture.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Libera o contexto WebGL na hora (trocar de aba várias vezes não acumula contextos abertos).
      renderer.forceContextLoss();
      el.removeChild(renderer.domElement);
      api.current = null;
    };
  }, []);

  useEffect(() => { api.current?.refresh(); }, [teeth]);
  useEffect(() => { api.current?.setView(view); }, [view]);
  useEffect(() => { api.current?.setLayer(layer); }, [layer]);
  useEffect(() => { api.current?.setSelected(selected); }, [selected]);
  useEffect(() => { api.current?.setIsolate(isolate); }, [isolate]);
  useEffect(() => { api.current?.setCut(cut); }, [cut]);
  useEffect(() => { api.current?.setEditing(editing); }, [editing]);
  useEffect(() => { api.current?.setPen(pen, brush); }, [pen, brush]);
  useEffect(() => { if (resetKey) api.current?.reset(); }, [resetKey]);

  return <div ref={host} className={`model3d-stage${editing && isolate ? ' is-editing' : ''}${pen !== 'off' && isolate ? ' is-painting' : ''}`} />;
}

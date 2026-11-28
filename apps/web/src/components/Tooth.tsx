/** Desenho de dente do odontograma (5 faces), usado no prontuário e na prévia da tela de entrada. */
export type Face = 'M' | 'D' | 'V' | 'L' | 'O';
export const FACES: Face[] = ['M', 'D', 'V', 'L', 'O'];
/** Até onde a cárie chegou numa face, do esmalte à polpa (opcional; versões antigas não têm). */
export type CariesDepth = 'esmalte' | 'dentina_superficial' | 'dentina_profunda' | 'polpa';
export const CARIES_DEPTHS: CariesDepth[] = ['esmalte', 'dentina_superficial', 'dentina_profunda', 'polpa'];
export const DEPTH_LABEL: Record<CariesDepth, string> = {
  esmalte: 'Esmalte', dentina_superficial: 'Dentina superficial', dentina_profunda: 'Dentina profunda', polpa: 'Atinge a polpa',
};
/** Dente que não erupcionou por completo (opcional; ausente = erupcionado). */
export type Eruption = 'parcial' | 'incluso';
export const ERUPTION_LABEL: Record<Eruption, string> = { parcial: 'Semi-incluso', incluso: 'Incluso' };
/**
 * Cárie marcada à mão no dente isolado do Modelo 3D (auxiliar): pontos do pincel no espaço do dente, na superfície
 * [x, y, z, raio] e na face de cada corte [u, y, raio] (vl = vestibulolingual, md = mesiodistal).
 */
export interface ToothMarks { surface?: number[][]; vl?: number[][]; md?: number[][] }
export interface ToothState {
  status: string;
  faces: Face[];
  depth?: Partial<Record<Face, CariesDepth>>;
  /** Posição: semi-incluso/incluso, inclinação mesiodistal em graus (+ = coroa para a mesial) e lesão no ápice. */
  eruption?: Eruption;
  tilt?: number;
  periapical?: boolean;
  marks?: ToothMarks;
  note?: string;
}

export function hasMarks(t: ToothState): boolean {
  return Boolean(t.marks?.surface?.length || t.marks?.vl?.length || t.marks?.md?.length);
}

/** "cárie marcada à mão na superfície e no corte M-D". Vazio quando não há marcação. */
export function marksText(t: ToothState): string {
  const where = [
    t.marks?.surface?.length ? 'na superfície' : '',
    t.marks?.vl?.length ? 'no corte V-L' : '',
    t.marks?.md?.length ? 'no corte M-D' : '',
  ].filter(Boolean);
  return where.length ? `cárie marcada à mão ${where.join(' e ')}` : '';
}

export const STATUS: Record<string, { label: string; color: string; byFace: boolean; mark: string }> = {
  higido: { label: 'Hígido', color: 'var(--odonto-higido)', byFace: false, mark: '' },
  carie: { label: 'Cárie', color: 'var(--odonto-carie)', byFace: true, mark: 'C' },
  restaurado: { label: 'Restauração', color: 'var(--odonto-restauracao)', byFace: true, mark: 'R' },
  tratamento_canal: { label: 'Canal', color: 'var(--odonto-canal)', byFace: false, mark: 'Ca' },
  coroa: { label: 'Coroa', color: 'var(--odonto-coroa)', byFace: false, mark: 'Co' },
  ausente: { label: 'Ausente / extraído', color: 'var(--odonto-extracao)', byFace: false, mark: 'X' },
};

export const FACE_LABEL: Record<Face, string> = { M: 'mesial', D: 'distal', V: 'vestibular', L: 'lingual/palatina', O: 'oclusal/incisal' };

/**
 * Estado coerente: faces só nas situações marcadas por face (na ordem M, D, V, L, O) e profundidade só na cárie,
 * só nas faces marcadas.
 */
export function normalizeTooth(t: ToothState): ToothState {
  const faces = STATUS[t.status]?.byFace ? FACES.filter((f) => t.faces.includes(f)) : [];
  const depth = t.status === 'carie' ? Object.fromEntries(Object.entries(t.depth ?? {}).filter(([f, d]) => d && faces.includes(f as Face))) : {};
  const { depth: _depth, eruption, tilt, periapical, marks, ...rest } = t;
  const out: ToothState = { ...rest, faces };
  if (Object.keys(depth).length) out.depth = depth;
  // Dente ausente não tem posição nem marcação; inclinação zero, lesão desmarcada e marcação vazia não são guardadas.
  if (t.status !== 'ausente') {
    if (eruption) out.eruption = eruption;
    if (tilt) out.tilt = Math.max(-90, Math.min(90, Math.round(tilt)));
    if (periapical) out.periapical = true;
    const kept = Object.fromEntries(Object.entries(marks ?? {}).filter(([, v]) => v && v.length)) as ToothMarks;
    if (Object.keys(kept).length) out.marks = kept;
  }
  return out;
}

/** Dente sem nada a registrar (hígido, erupcionado, reto, sem marcação nem observação): sai do odontograma. */
export function isDefaultTooth(t: ToothState): boolean {
  return t.status === 'higido' && !t.note && !t.eruption && !t.tilt && !t.periapical && !hasMarks(t);
}

/** Inclinação por extenso: "reto", "30° para mesial", "45° para distal". */
export function tiltLabel(tilt?: number): string {
  return !tilt ? 'reto' : `${Math.abs(tilt)}° para ${tilt > 0 ? 'mesial' : 'distal'}`;
}

/** Posição em texto curto: "incluso, inclinado 45° para mesial, lesão no ápice". Vazio quando não há. */
export function positionText(t: ToothState): string {
  const parts: string[] = [];
  if (t.eruption) parts.push(ERUPTION_LABEL[t.eruption].toLowerCase());
  if (t.tilt) parts.push(`inclinado ${tiltLabel(t.tilt)}`);
  if (t.periapical) parts.push('lesão no ápice');
  return parts.join(', ');
}

/** Face por extenso, com a profundidade da cárie quando informada: "oclusal/incisal (dentina profunda)". */
export function faceWithDepth(t: ToothState, f: Face): string {
  const d = t.depth?.[f];
  return d ? `${FACE_LABEL[f]} (${DEPTH_LABEL[d].toLowerCase()})` : FACE_LABEL[f];
}

/** Faces em texto curto para listas: " (OD)"; com profundidade, " (O: dentina profunda, D)". Vazio sem faces. */
export function facesText(t: ToothState): string {
  if (!t.faces?.length) return '';
  if (!t.depth || !Object.keys(t.depth).length) return ` (${t.faces.join('')})`;
  return ` (${t.faces.map((f) => (t.depth?.[f] ? `${f}: ${DEPTH_LABEL[t.depth[f]!].toLowerCase()}` : f)).join(', ')})`;
}

/** Descrição falada do dente (a cor nunca é o único sinal). */
export function toothLabel(n: string | number, state?: ToothState): string {
  const s = state ? STATUS[state.status] : undefined;
  const pos = state ? [positionText(state), marksText(state)].filter(Boolean).join(', ') : '';
  if (!s || state!.status === 'higido') return `Dente ${n}: hígido${pos ? `, ${pos}` : ''}`;
  const faces = s.byFace && state!.faces.length ? `, faces ${state!.faces.map((f) => faceWithDepth(state!, f)).join(', ')}` : '';
  return `Dente ${n}: ${s.label.toLowerCase()}${faces}${pos ? `, ${pos}` : ''}`;
}

/**
 * Desenho de 5 faces, orientado como nos odontogramas usuais (dentes vistos de frente para o paciente):
 * a mesial fica voltada para a linha média (à direita nos quadrantes 1 e 4, à esquerda nos 2 e 3) e a
 * vestibular para fora da arcada (em cima nos dentes superiores, embaixo nos inferiores).
 * Sem o número do dente, usa a orientação do quadrante 2 (mesial à esquerda, vestibular em cima).
 */
export function ToothIcon({ state, colors, tooth }: {
  state?: ToothState; colors?: Partial<Record<string, string>> & { higido?: string; contorno?: string }; tooth?: number | string;
}) {
  const s = state ? STATUS[state.status] : undefined;
  const quadrant = tooth ? Math.floor(Number(tooth) / 10) : 2;
  const [left, right]: Face[] = quadrant === 1 || quadrant === 4 ? ['D', 'M'] : ['M', 'D'];
  const [topFace, bottomFace]: Face[] = quadrant === 3 || quadrant === 4 ? ['L', 'V'] : ['V', 'L'];
  const color = (k: string) => colors?.[k] ?? STATUS[k]?.color;
  const healthy = colors?.higido ?? 'var(--odonto-higido)';
  const fill = (f: Face) => (s?.byFace && state!.faces.includes(f) ? color(state!.status)! : healthy);
  const whole = s && !s.byFace && state!.status !== 'higido' ? color(state!.status) : null;
  const stroke = colors?.contorno ?? 'var(--odonto-contorno)';
  return (
    <svg viewBox="0 0 34 34" aria-hidden="true" focusable="false">
      <polygon points="1,1 33,1 24,10 10,10" fill={fill(topFace)} stroke={stroke} />
      <polygon points="1,33 33,33 24,24 10,24" fill={fill(bottomFace)} stroke={stroke} />
      <polygon points="1,1 10,10 10,24 1,33" fill={fill(left)} stroke={stroke} />
      <polygon points="33,1 24,10 24,24 33,33" fill={fill(right)} stroke={stroke} />
      <rect x="10" y="10" width="14" height="14" fill={fill('O')} stroke={stroke} />
      {whole && state?.status === 'ausente' && <path d="M3 3 31 31 M31 3 3 31" stroke={whole} strokeWidth="3" />}
      {whole && state?.status === 'tratamento_canal' && <rect x="2" y="2" width="30" height="30" fill="none" stroke={whole} strokeWidth="3" />}
      {whole && state?.status === 'coroa' && <circle cx="17" cy="17" r="15" fill="none" stroke={whole} strokeWidth="3" />}
    </svg>
  );
}

import { DEPTH_LABEL, ERUPTION_LABEL, STATUS, isDefaultTooth, normalizeTooth, tiltLabel, type CariesDepth, type Face, type ToothState } from '../components/Tooth';

/** Leitura de radiografia por IA, como a API devolve (sugestões; o dentista revisa antes de assinar). */
export interface ReadingFinding {
  dente: string;
  situacao: 'higido' | 'carie' | 'restaurado' | 'tratamento_canal' | 'coroa' | 'ausente' | 'implante';
  faces: ('M' | 'D' | 'O')[];
  profundidade: { face: 'M' | 'D' | 'O'; nivel: CariesDepth }[];
  erupcao: 'erupcionado' | 'parcial' | 'incluso';
  inclinacao: number;
  lesao_periapical: boolean;
  confianca: number;
  regiao: number[];
  observacao: string;
}
export interface Reading {
  id: string;
  attachmentId: string;
  model: string;
  status: 'pendente' | 'aplicada' | 'descartada';
  createdAt: string;
  createdByName: string;
  findings: {
    tipo: 'panoramica' | 'periapical' | 'interproximal' | 'outra';
    qualidade: 'boa' | 'regular' | 'ruim';
    resumo: string;
    limitacoes: string[];
    divergencias: string[];
    dentes: ReadingFinding[];
  };
}

export const READING_KIND: Record<Reading['findings']['tipo'], string> = {
  panoramica: 'Panorâmica', periapical: 'Periapical', interproximal: 'Interproximal', outra: 'Outra imagem',
};
export const READING_QUALITY: Record<Reading['findings']['qualidade'], string> = { boa: 'boa', regular: 'regular', ruim: 'ruim' };

/** O odontograma ainda não tem implante: o achado aparece para o dentista, mas não é aplicado. */
export const canApply = (f: ReadingFinding) => f.situacao !== 'implante';

/** Grau de confiança por extenso. */
export function confidenceLabel(c: number): { text: string; tone: 'ok' | 'warn' | 'off' } {
  if (c >= 0.75) return { text: 'Confiança alta', tone: 'ok' };
  if (c >= 0.5) return { text: 'Confiança média', tone: 'warn' };
  return { text: 'Confiança baixa', tone: 'off' };
}

/** Achado em texto curto: "Incluso, inclinado 45° para mesial" ou "Cárie em O (dentina profunda)". */
export function describeFinding(f: ReadingFinding): string {
  const parts: string[] = [];
  if (f.situacao === 'implante') parts.push('Implante');
  else if (f.situacao === 'ausente') parts.push('Ausente');
  else if (f.situacao !== 'higido') {
    const label = STATUS[f.situacao]?.label ?? f.situacao;
    const faces = f.faces.map((face) => {
      const depth = f.profundidade.find((p) => p.face === face)?.nivel;
      return depth ? `${face} (${DEPTH_LABEL[depth].toLowerCase()})` : face;
    });
    parts.push(faces.length ? `${label} em ${faces.join(', ')}` : label);
  }
  if (f.erupcao !== 'erupcionado') parts.push(ERUPTION_LABEL[f.erupcao]);
  if (f.inclinacao) parts.push(`inclinado ${tiltLabel(f.inclinacao)}`);
  if (f.lesao_periapical) parts.push('lesão no ápice');
  const text = parts.join(', ') || 'Sem alteração';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Situação do dente com o achado aplicado. Achado só de posição mantém a situação já registrada (a IA marca
 * "hígido" quando não vê tratamento nem cárie, o que não apaga uma restauração em resina que não aparece no raio X).
 */
export function findingToTooth(f: ReadingFinding, current: ToothState | undefined): ToothState {
  if (f.situacao === 'ausente') return { status: 'ausente', faces: [] };
  const base: ToothState = current && current.status !== 'ausente' ? current : { status: 'higido', faces: [] };
  const fromXray = f.situacao !== 'higido' && f.situacao !== 'implante';
  const next: ToothState = {
    ...base,
    status: fromXray ? f.situacao : base.status,
    faces: fromXray ? (f.faces as Face[]) : base.faces,
    depth: fromXray && f.situacao === 'carie'
      ? Object.fromEntries(f.profundidade.map((p) => [p.face, p.nivel]))
      : fromXray ? undefined : base.depth,
    eruption: f.erupcao === 'erupcionado' ? undefined : f.erupcao,
    tilt: Math.abs(f.inclinacao) < 10 ? 0 : Math.round(f.inclinacao / 5) * 5,
    periapical: f.lesao_periapical,
  };
  return normalizeTooth(next);
}

/** Odontograma com os achados escolhidos aplicados por cima do que já está assinado. */
export function applyFindings(teeth: Record<string, ToothState>, findings: ReadingFinding[]): Record<string, ToothState> {
  const out = { ...teeth };
  for (const f of findings) {
    if (!canApply(f)) continue;
    const t = findingToTooth(f, out[f.dente]);
    if (isDefaultTooth(t)) delete out[f.dente];
    else out[f.dente] = t;
  }
  return out;
}

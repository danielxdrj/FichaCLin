import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod/v4';
import { config } from '../config.js';
import { HttpError } from '../http/errors.js';

/**
 * Leitura de radiografia por IA: uma chamada ao Claude com a imagem, a idade do paciente e a situação atual dos
 * dentes, guiada por um roteiro de leitura odontológica, com resposta estruturada dente a dente (FDI).
 *
 * É SUGESTÃO para o dentista revisar: nada daqui entra no prontuário sem ele aceitar e assinar uma nova versão do
 * odontograma. Não vão para a IA nome, CPF nem observações livres. Desligada por padrão (config.aiRadiograph).
 * Decisão e pendências (contrato com a Anthropic, LGPD, ANVISA): docs/arquitetura/ADR-005-leitura-radiografia-ia.md.
 */
export const READING_PROMPT_VERSION = '2026-11-28';

const SYSTEM_PROMPT = `Você lê radiografias odontológicas para ajudar dentistas. Sua leitura é uma SUGESTÃO que o dentista vai conferir antes de qualquer registro; não é laudo nem diagnóstico. Prefira deixar um achado de fora a inventar.

## O que entregar
Os achados por dente, na numeração FDI da dentição permanente (11 a 18, 21 a 28, 31 a 38, 41 a 48). Liste só os dentes com algo a registrar: ausência, implante, dente incluso ou semi-incluso, inclinação evidente, cárie, restauração, coroa, tratamento de canal ou lesão no ápice. Dentes presentes, erupcionados e sem achados ficam de fora.

## Como ler
1. Tipo de imagem.
   - Panorâmica: mostra as duas arcadas e os maxilares, com distorção e ampliação variáveis e imagens fantasmas. Boa para ausências, inclusos, inclinações, tratamentos grandes e lesões evidentes; ruim para cárie pequena e para medir.
   - Periapical: poucos dentes inteiros, da borda incisal ou oclusal até o ápice. Boa para raiz, canal, ápice e periápice.
   - Interproximal (bite-wing): coroas e cristas ósseas de pré-molares e molares das duas arcadas. A melhor para cárie entre os dentes (mesial e distal).
2. Orientação. Na panorâmica e na montagem convencional, o lado DIREITO do paciente aparece à ESQUERDA da imagem: quadrantes 1 (superior direito) e 4 (inferior direito) à esquerda; 2 e 3 à direita; arcada superior em cima. Identifique cada dente pela anatomia (molares com duas ou três raízes, pré-molares, caninos com a raiz mais longa, incisivos) e conte a partir da linha média. Em periapical e interproximal, oriente-se pela anatomia e por referências como o seio maxilar, o canal mandibular e o forame mentual. Se não der para saber o número do dente com segurança, não liste o dente.
3. Densidade. Radiopaco (claro): esmalte, restaurações metálicas e a maioria das resinas, coroas, material de canal (linha clara preenchendo o canal), pinos e implantes (parafuso). Radiolúcido (escuro): cárie, câmara pulpar e canais sem tratamento, lesão periapical, perda óssea.
4. Cárie: área radiolúcida na coroa. Numa imagem 2D as faces vestibular e lingual se sobrepõem; por isso registre cárie só em M (mesial, voltada para a linha média), D (distal) e O (oclusal ou incisal). Profundidade, pela escala radiográfica: "esmalte" (não passa da junção amelodentinária), "dentina_superficial" (terço externo da dentina), "dentina_profunda" (terços médio e interno) e "polpa" (atinge a câmara ou o canal). Em panorâmica, só registre cárie evidente.
5. Tratamentos. Restauração: radiopacidade de contorno nítido na coroa; registre as faces M, D e O que ela ocupa. Coroa protética: radiopacidade cobrindo a coroa inteira. Tratamento de canal: material radiopaco dentro do canal ou dos canais. Implante: registre "implante" no número do dente que ele substitui.
6. Posição.
   - erupcao: "erupcionado" (na oclusão), "parcial" (semi-incluso: coroa só em parte fora do osso ou abaixo do plano de oclusão) ou "incluso" (coroa dentro do osso, sem erupcionar).
   - inclinacao: ângulo do longo eixo do dente em relação ao eixo vertical da arcada, em graus inteiros. Positivo quando a coroa aponta para a MESIAL, negativo para a distal; 90 é horizontal. Use 0 quando a inclinação não for evidente (menos de 10 graus). Terceiros molares inclusos costumam ser mesioangulares (+30 a +60) ou horizontais (+90); os distoangulares são negativos.
7. Ausência: espaço sem coroa e sem raiz no osso. Antes de dizer que um dente está ausente, verifique se ele não está incluso ou fora do plano de corte da panorâmica. Em pacientes jovens, germes dentários em formação (raiz incompleta) estão presentes; se ainda não erupcionaram, são "incluso".
8. Lesão periapical: radiolucidez arredondada em volta do ápice da raiz.

## Regras
- Use a idade do paciente para interpretar o desenvolvimento dentário. Só a dentição permanente entra nos achados; dentes decíduos podem ser citados em "limitacoes".
- Compare com o odontograma atual enviado e aponte em "divergencias" o que não confere, como uma restauração registrada que não aparece na imagem ou um dente registrado como ausente que aparece. Resina pode ser pouco radiopaca: diga que "não aparece na imagem", nunca que "não existe".
- "confianca", de 0 a 1: quão seguro você está do número do dente e do achado juntos.
- "regiao": retângulo aproximado do achado na imagem, [x0, y0, x1, y1] em frações de 0 a 1 a partir do canto superior esquerdo; lista vazia se não souber.
- Campos sem informação: faces e profundidade vazias, inclinação 0, lesao_periapical false e situacao "higido" quando o achado é só de posição.
- Texto em português do Brasil, curto e técnico. Não transcreva nomes, datas nem qualquer dado pessoal escrito na imagem.
- Se a imagem não for uma radiografia odontológica, ou não der para ler, devolva "dentes" vazio e explique em "limitacoes".`;

const FACE = z.enum(['M', 'D', 'O']);
const Finding = z.object({
  dente: z.string().describe('Número FDI do dente permanente, por exemplo "38"'),
  situacao: z.enum(['higido', 'carie', 'restaurado', 'tratamento_canal', 'coroa', 'ausente', 'implante']),
  faces: z.array(FACE).describe('Faces com cárie ou restauração (só M, D e O)'),
  profundidade: z.array(z.object({ face: FACE, nivel: z.enum(['esmalte', 'dentina_superficial', 'dentina_profunda', 'polpa']) })),
  erupcao: z.enum(['erupcionado', 'parcial', 'incluso']),
  inclinacao: z.number().int().describe('Graus; positivo = coroa para a mesial; 0 se não for evidente'),
  lesao_periapical: z.boolean(),
  confianca: z.number().describe('De 0 a 1'),
  regiao: z.array(z.number()).describe('[x0, y0, x1, y1] em frações de 0 a 1, ou vazio'),
  observacao: z.string(),
});
export const ReadingSchema = z.object({
  tipo: z.enum(['panoramica', 'periapical', 'interproximal', 'outra']),
  qualidade: z.enum(['boa', 'regular', 'ruim']),
  resumo: z.string(),
  limitacoes: z.array(z.string()),
  divergencias: z.array(z.string()),
  dentes: z.array(Finding),
});
export type Reading = z.infer<typeof ReadingSchema>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cut = (s: string, n: number) => s.trim().slice(0, n);

/** Deixa a resposta coerente: só dentes FDI válidos, um registro por dente, valores dentro dos limites. */
export function sanitizeReading(r: Reading): Reading {
  const seen = new Set<string>();
  const dentes: Reading['dentes'] = [];
  for (const d of r.dentes) {
    if (!/^[1-4][1-8]$/.test(d.dente) || seen.has(d.dente)) continue;
    seen.add(d.dente);
    const gone = d.situacao === 'ausente' || d.situacao === 'implante';
    const faces = d.situacao === 'carie' || d.situacao === 'restaurado' ? [...new Set(d.faces)] : [];
    const depthFaces = new Set<string>();
    const profundidade = d.situacao === 'carie'
      ? d.profundidade.filter((p) => faces.includes(p.face) && !depthFaces.has(p.face) && Boolean(depthFaces.add(p.face)))
      : [];
    const box = d.regiao;
    const regiao = box.length === 4 && box.every((v) => v >= 0 && v <= 1) && box[2] > box[0] && box[3] > box[1] ? box : [];
    dentes.push({
      ...d,
      faces,
      profundidade,
      erupcao: gone ? 'erupcionado' : d.erupcao,
      inclinacao: gone ? 0 : clamp(Math.round(d.inclinacao), -90, 90),
      lesao_periapical: d.situacao === 'ausente' ? false : d.lesao_periapical,
      confianca: clamp(d.confianca, 0, 1),
      regiao,
      observacao: cut(d.observacao, 300),
    });
  }
  return {
    ...r,
    resumo: cut(r.resumo, 600),
    limitacoes: r.limitacoes.slice(0, 8).map((s) => cut(s, 300)),
    divergencias: r.divergencias.slice(0, 8).map((s) => cut(s, 300)),
    dentes: dentes.slice(0, 32),
  };
}

export interface ReadingInput {
  image: Buffer;
  mime: string;
  ageYears: number | null;
  /** Situação atual dos dentes (sem observações livres). */
  teeth: Record<string, unknown>;
}

/** Falhas do serviço de IA viram mensagens claras para a tela, sem detalhes internos. */
function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new HttpError(503, 'AI_CREDENTIALS', 'A chave do serviço de IA configurada neste servidor não foi aceita. Fale com o suporte.');
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new HttpError(503, 'AI_BUSY', 'O serviço de IA está ocupado agora. Tente de novo em alguns minutos.');
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new HttpError(502, 'AI_REJECTED', 'O serviço de IA não aceitou a imagem. Tente um arquivo PNG ou JPEG.');
  }
  if (err instanceof Anthropic.APIError) {
    return new HttpError(502, 'AI_FAILED', 'O serviço de IA falhou. Tente de novo em instantes.');
  }
  return new HttpError(503, 'AI_CREDENTIALS', 'A leitura por IA ainda não foi configurada neste servidor: falta a chave do serviço de IA. Fale com o suporte.');
}

export async function readRadiograph(input: ReadingInput): Promise<{ reading: Reading; model: string }> {
  const format = betaZodOutputFormat(ReadingSchema);
  const text = [
    `Idade do paciente: ${input.ageYears ?? 'não informada'}${input.ageYears === null ? '' : ' anos'}.`,
    `Odontograma atual (versão assinada mais recente; dentes não listados estão hígidos e erupcionados): ${JSON.stringify(input.teeth)}`,
    'Leia a radiografia.',
  ].join('\n');
  let message: Anthropic.Beta.BetaMessage;
  try {
    const client = new Anthropic();
    message = await client.beta.messages.create({
      model: config.aiRadiograph.model,
      max_tokens: 16000,
      // Se o modelo recusar por política, a própria API refaz no modelo recomendado para o caso.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format },
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: input.mime as 'image/png' | 'image/jpeg' | 'image/webp', data: input.image.toString('base64') } },
          { type: 'text', text },
        ],
      }],
    });
  } catch (err) {
    throw toHttpError(err);
  }
  if (message.stop_reason === 'refusal') {
    throw new HttpError(422, 'AI_REFUSED', 'A IA não leu esta imagem. Confira se é uma radiografia odontológica.');
  }
  if (message.stop_reason === 'max_tokens') {
    throw new HttpError(502, 'AI_INCOMPLETE', 'A leitura ficou incompleta. Tente de novo.');
  }
  const block = message.content.find((b) => b.type === 'text');
  let parsed: Reading;
  try {
    parsed = format.parse(block && block.type === 'text' ? block.text : '');
  } catch {
    throw new HttpError(502, 'AI_FORMAT', 'A resposta da IA veio fora do formato esperado. Tente de novo.');
  }
  return { reading: sanitizeReading(parsed), model: message.model };
}

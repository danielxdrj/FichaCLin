import { z } from 'zod';

/**
 * Aparência PESSOAL: modo (sistema, claro, escuro), paleta e posição do menu de cada usuário.
 * Não é permissão nem recurso do plano, e não é a identidade do consultório: muda só a tela de quem escolheu.
 * Nova paleta: acrescente a chave aqui, um bloco em apps/web/src/styles/tokens.css e a entrada em PALETTES do front.
 */
export const APPEARANCE_MODES = ['system', 'light', 'dark'] as const;
export const APPEARANCE_PALETTES = ['verde', 'classico', 'azul', 'rosa', 'violeta'] as const;
export const APPEARANCE_MENUS = ['lateral', 'superior'] as const;

export const appearanceSchema = z
  .object({ mode: z.enum(APPEARANCE_MODES), palette: z.enum(APPEARANCE_PALETTES), menu: z.enum(APPEARANCE_MENUS) })
  .strict();
export type Appearance = z.infer<typeof appearanceSchema>;

/** Valor guardado na conta. Um valor que deixou de existir (ex.: paleta retirada) é ignorado: vale o padrão. */
export function storedAppearance(value: unknown): Appearance | null {
  const r = appearanceSchema.safeParse(value);
  return r.success ? r.data : null;
}

/**
 * Cor da marca do CONSULTÓRIO (identidade institucional, definida pelo proprietário; recurso do plano).
 * Aparece no monograma do consultório e nos prontuários exportados; não altera a interface de ninguém.
 */
export const CLINIC_BRAND_COLORS = ['petroleo', 'oceano', 'esmeralda', 'ameixa', 'grafite', 'terracota'] as const;
const CLINIC_BRAND_HEX: Record<(typeof CLINIC_BRAND_COLORS)[number], string> = {
  petroleo: '#0e4a4f', oceano: '#1d4e89', esmeralda: '#13684a', ameixa: '#6b2d5e', grafite: '#2f3b40', terracota: '#8e3b22',
};

export function clinicBrandHex(key: string | null | undefined): string | null {
  return key && key in CLINIC_BRAND_HEX ? CLINIC_BRAND_HEX[key as keyof typeof CLINIC_BRAND_HEX] : null;
}

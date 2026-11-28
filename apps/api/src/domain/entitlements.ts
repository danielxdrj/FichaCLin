/**
 * Recursos contratados por consultório (ponto único de decisão; ver docs/produto/AUDITORIA-E-PLANO.md, W3).
 *
 * - O plano é do CONSULTÓRIO e é independente das permissões de cada usuário (domain/permissions.ts):
 *   uma rota pode exigir as duas coisas, e o backend sempre valida — a interface só reflete.
 * - Recursos ESSENCIAIS nunca dependem de plano: prontuário, agenda, exportação dos dados, segurança,
 *   auditoria e suporte. Não se bloqueia o acesso do cliente aos próprios dados para pressionar contratação.
 * - Recursos EXTRAS podem ser limitados por plano no futuro. Os planos ainda não têm nomes, preços
 *   nem limites definidos; por isso todo plano conhecido recebe todos os extras e nenhum limite.
 * - Exceções por consultório ficam em `clinics.feature_overrides` (só o operador altera).
 * - Situação indeterminada (plano desconhecido ou consultório sem situação): extras desligados,
 *   essenciais preservados — comportamento seguro.
 */
export const EXTRA_FEATURES = ['branding', 'automations', 'ai_radiografia'] as const;
export type ExtraFeature = (typeof EXTRA_FEATURES)[number];

export const FEATURE_LABEL: Record<ExtraFeature, string> = {
  branding: 'Personalização visual (logotipo e cor)',
  automations: 'Automações (lembretes de consulta por e-mail e WhatsApp)',
  ai_radiografia: 'Leitura de radiografia por IA (sugestões para o dentista revisar)',
};

/**
 * Planos: Tradicional e Master (decisão do produto, 28/11/2026). "essencial" é o valor padrão antigo do banco e
 * vale como Tradicional. Preços e limites continuam sem definição aqui.
 * - Tradicional: identidade visual; sem automações.
 * - Master: identidade visual, automações e leitura de radiografia por IA (esta também depende de o servidor ter a
 *   leitura ligada; ver config.aiRadiograph).
 */
const KNOWN_PLANS = new Set(['essencial', 'tradicional', 'master']);
const PLAN_FEATURES: Record<string, ExtraFeature[]> = {
  essencial: ['branding'],
  tradicional: ['branding'],
  master: ['branding', 'automations', 'ai_radiografia'],
};

export interface Limits {
  /** Máximo de usuários ativos + convites pendentes. null = sem limite. */
  maxUsers: number | null;
}

export interface Entitlements {
  features: ExtraFeature[];
  limits: Limits;
}

export interface EntitlementInput {
  status: string | null;
  plan: string | null;
  overrides: unknown;
}

function readOverrides(raw: unknown): { features: Partial<Record<ExtraFeature, boolean>>; maxUsers?: number | null } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { features: {} };
  const o = raw as Record<string, unknown>;
  const features: Partial<Record<ExtraFeature, boolean>> = {};
  for (const f of EXTRA_FEATURES) if (typeof o[f] === 'boolean') features[f] = o[f] as boolean;
  const maxUsers = o.maxUsers === null || (Number.isInteger(o.maxUsers) && (o.maxUsers as number) > 0) ? (o.maxUsers as number | null) : undefined;
  return { features, maxUsers };
}

export function entitlements(input: EntitlementInput): Entitlements {
  const known = Boolean(input.status) && Boolean(input.plan) && KNOWN_PLANS.has(input.plan!);
  // Plano conhecido: os extras daquele plano. Exceções por consultório (feature_overrides) valem por cima.
  const included = known ? PLAN_FEATURES[input.plan!] ?? [] : [];
  const base = Object.fromEntries(EXTRA_FEATURES.map((f) => [f, included.includes(f)])) as Record<ExtraFeature, boolean>;
  const o = readOverrides(input.overrides);
  const features = EXTRA_FEATURES.filter((f) => o.features[f] ?? base[f]);
  return { features, limits: { maxUsers: o.maxUsers ?? null } };
}

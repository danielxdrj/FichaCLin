/**
 * Recursos contratados (ponto único de decisão; ver docs/produto/AUDITORIA-E-PLANO.md, W3).
 *
 * - O plano é da CONTA (quem contrata) e vale para todas as clínicas dela. É independente das permissões de
 *   cada usuário (domain/permissions.ts): uma rota pode exigir as duas coisas, e o backend sempre valida —
 *   a interface só reflete.
 * - Recursos ESSENCIAIS nunca dependem de plano: prontuário, agenda, exportação dos dados, segurança,
 *   auditoria e suporte. Não se bloqueia o acesso do cliente aos próprios dados para pressionar contratação.
 * - Recursos EXTRAS dependem do plano. Limites (ex.: usuários) ainda não têm números definidos.
 * - Exceções por conta ficam em `accounts.feature_overrides` (só o operador altera).
 * - Situação indeterminada (plano desconhecido, plano ainda não escolhido ou conta sem situação): extras
 *   desligados, essenciais preservados — comportamento seguro.
 */
export const EXTRA_FEATURES = ['branding', 'automations', 'ai_radiografia'] as const;
export type ExtraFeature = (typeof EXTRA_FEATURES)[number];

export const FEATURE_LABEL: Record<ExtraFeature, string> = {
  branding: 'Personalização visual (logotipo e cor)',
  automations: 'Automações (lembretes de consulta por e-mail e WhatsApp)',
  ai_radiografia: 'Leitura de radiografia por IA (sugestões para o dentista revisar)',
};

/**
 * Planos: Simples e Max (decisão do produto, 04/12/2026; antes "Tradicional" e "Master" — o nome mudou para não
 * confundir com o Master, que é quem administra a conta).
 * - Simples: identidade visual; sem automações.
 * - Max: identidade visual, automações e leitura de radiografia por IA (esta também depende de o servidor ter a
 *   leitura ligada; ver config.aiRadiograph).
 */
export const PLANS = ['simples', 'max'] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_LABEL: Record<Plan, string> = { simples: 'Simples', max: 'Max' };

const KNOWN_PLANS = new Set<string>(PLANS);
const PLAN_FEATURES: Record<string, ExtraFeature[]> = {
  simples: ['branding'],
  max: ['branding', 'automations', 'ai_radiografia'],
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
  // Plano conhecido: os extras daquele plano. Exceções da conta (feature_overrides) valem por cima.
  const included = known ? PLAN_FEATURES[input.plan!] ?? [] : [];
  const base = Object.fromEntries(EXTRA_FEATURES.map((f) => [f, included.includes(f)])) as Record<ExtraFeature, boolean>;
  const o = readOverrides(input.overrides);
  const features = EXTRA_FEATURES.filter((f) => o.features[f] ?? base[f]);
  return { features, limits: { maxUsers: o.maxUsers ?? null } };
}

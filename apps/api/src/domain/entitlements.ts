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
 * - Conta que ainda não escolheu o plano (e nunca começou o teste): fica somente leitura até o responsável pela
 *   assinatura escolher; a escolha inicia o teste grátis (ver `accountState`).
 */
export const EXTRA_FEATURES = ['branding', 'automations', 'ai_radiografia', 'model3d'] as const;
export type ExtraFeature = (typeof EXTRA_FEATURES)[number];

export const FEATURE_LABEL: Record<ExtraFeature, string> = {
  branding: 'Personalização visual (logotipo e cor)',
  automations: 'Automações (lembretes de consulta por e-mail e WhatsApp)',
  ai_radiografia: 'Leitura de radiografia por IA (sugestões para o dentista revisar)',
  model3d: 'Modelo 3D da arcada',
};

/**
 * Recursos do catálogo que ainda não estão em operação para o cliente. O catálogo marca cada um com
 * `comingSoon`, e a tela de planos, o cadastro e o site mostram "em breve", para não prometer o que a pessoa não
 * vai encontrar ao entrar. Quando o recurso entrar em operação, tire daqui (é o único lugar).
 * - automations: a tela de Automações existe, mas o envio dos lembretes ainda não foi ligado.
 * - ai_radiografia: desligada no servidor por padrão (AI_RADIOGRAPH_ENABLED; ver ADR-005).
 */
export const COMING_SOON: ReadonlySet<ExtraFeature> = new Set<ExtraFeature>(['automations', 'ai_radiografia']);

/**
 * Planos: Simples e Max (decisão do produto, 04/12/2026; antes "Tradicional" e "Master" — o nome mudou para não
 * confundir com o Master, que é quem administra a conta).
 * - Simples: identidade visual; sem automações.
 * - Max: identidade visual, automações, Modelo 3D e leitura de radiografia por IA (esta também depende de o
 *   servidor ter a leitura ligada; ver config.aiRadiograph).
 * - O Modelo 3D é uma forma de VER o odontograma, desenhada no navegador: não tem rota própria. Por isso o
 *   recurso `model3d` só abre ou fecha a aba na tela; o dado mostrado é o do odontograma, que é essencial.
 */
export const PLANS = ['simples', 'max'] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_LABEL: Record<Plan, string> = { simples: 'Simples', max: 'Max' };

const KNOWN_PLANS = new Set<string>(PLANS);
const PLAN_FEATURES: Record<string, ExtraFeature[]> = {
  simples: ['branding'],
  max: ['branding', 'automations', 'ai_radiografia', 'model3d'],
};

/**
 * Preços (fonte única: a API, as telas e o site leem daqui). Valores mensais em centavos, definidos em
 * 04/12/2026: Simples R$ 89,90 e Max R$ 149,90. O plano inclui 1 clínica; o valor da clínica adicional ainda
 * não foi definido (null = "Consulte").
 */
export const PLAN_PRICE_CENTS: Record<Plan, number> = { simples: 8990, max: 14990 };
export const INCLUDED_CLINICS = 1;
export const ADDITIONAL_CLINIC_PRICE_CENTS = null as number | null;
/** Teste grátis: dias corridos a partir da escolha do plano, sem cartão, uma vez por conta. */
export const TRIAL_DAYS = 7;

/** O que todo plano tem. Nunca depende de contratação (ver o comentário no topo). */
export const ESSENTIALS = [
  'Prontuário, odontograma e anamnese',
  'Agenda',
  'Radiografias',
  'Consentimentos',
  'Exportação de todos os dados',
  'Auditoria e segurança',
  'Suporte',
] as const;

export const isPlan = (v: unknown): v is Plan => typeof v === 'string' && KNOWN_PLANS.has(v);

/**
 * Valor mensal da assinatura: o plano mais as clínicas além das incluídas. Enquanto a clínica adicional não tem
 * preço definido, `totalCents` soma só o que tem preço e `complete` avisa que falta combinar o restante.
 */
export function monthlyPrice(plan: Plan, clinics: number) {
  const extraClinics = Math.max(0, clinics - INCLUDED_CLINICS);
  return {
    planCents: PLAN_PRICE_CENTS[plan],
    extraClinics,
    extraClinicUnitCents: ADDITIONAL_CLINIC_PRICE_CENTS,
    totalCents: PLAN_PRICE_CENTS[plan] + extraClinics * (ADDITIONAL_CLINIC_PRICE_CENTS ?? 0),
    complete: extraClinics === 0 || ADDITIONAL_CLINIC_PRICE_CENTS !== null,
  };
}

/** Catálogo público dos planos: o que a tela de cadastro, o Workspace e o site mostram. */
export function planCatalog() {
  return {
    trialDays: TRIAL_DAYS,
    includedClinics: INCLUDED_CLINICS,
    additionalClinicPriceCents: ADDITIONAL_CLINIC_PRICE_CENTS,
    essentials: [...ESSENTIALS],
    plans: PLANS.map((key) => ({
      key,
      label: PLAN_LABEL[key],
      monthlyPriceCents: PLAN_PRICE_CENTS[key],
      features: PLAN_FEATURES[key].map((f) => ({ key: f, label: FEATURE_LABEL[f], comingSoon: COMING_SOON.has(f) })),
    })),
  };
}

export interface Limits {
  /** Máximo de usuários ativos + convites pendentes. null = sem limite. */
  maxUsers: number | null;
}

export interface Entitlements {
  features: ExtraFeature[];
  limits: Limits;
}

/** Colunas da conta de que a situação efetiva depende (calculadas no banco: usam o now() do Postgres). */
export interface AccountStateRow {
  billing_status: 'trial' | 'active' | 'suspended';
  suspension_reason: string | null;
  /** Em teste, com a data de fim já passada. */
  trial_expired: boolean;
  /** Em teste, sem plano e sem data de fim: a pessoa se cadastrou e ainda não escolheu o plano. */
  plan_pending: boolean;
}

const trialExpiredSql = (a: string) => `(${a}.billing_status = 'trial' AND ${a}.trial_ends_at IS NOT NULL AND ${a}.trial_ends_at <= now())`;
/** SQL (booleano) de "a conta ainda não escolheu o plano", para a tabela `accounts` com o apelido dado. */
export const planPendingSql = (a: string) => `(${a}.billing_status = 'trial' AND ${a}.trial_ends_at IS NULL AND ${a}.plan IS NULL)`;
/** SQL das duas colunas calculadas de `AccountStateRow`. */
export const accountStateSql = (a: string) => `${trialExpiredSql(a)} AS trial_expired, ${planPendingSql(a)} AS plan_pending`;
/** SQL da situação efetiva (a mesma regra de `accountState`), para listas que não carregam a conta inteira. */
export const effectiveStatusSql = (a: string) =>
  `CASE WHEN ${trialExpiredSql(a)} OR ${planPendingSql(a)} THEN 'suspended' ELSE ${a}.billing_status END`;

/**
 * Situação EFETIVA da conta. Teste vencido já conta como suspenso antes mesmo de a rotina gravar a mudança, e
 * conta sem plano escolhido fica somente leitura (motivo `plan_required`) até a escolha.
 */
export function accountState(r: AccountStateRow): { status: 'trial' | 'active' | 'suspended'; reason: string | null } {
  if (r.plan_pending) return { status: 'suspended', reason: 'plan_required' };
  if (r.trial_expired) return { status: 'suspended', reason: 'trial_expired' };
  return { status: r.billing_status, reason: r.suspension_reason };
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

import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { PoolClient } from 'pg';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import { config } from '../config.js';
import { effectivePermissions, type Permission, type Role } from '../domain/permissions.js';
import { accountState, accountStateSql, entitlements, type AccountStateRow, type ExtraFeature, type Limits } from '../domain/entitlements.js';
import { findSession } from '../services/session.js';
import { audit, type AuditEvent } from '../services/audit.js';
import { badRequest, forbidden, HttpError, unauthorized } from './errors.js';

export type BillingStatus = 'trial' | 'active' | 'suspended';

export interface AuthContext {
  sessionId: string;
  userId: string;
  mfaVerified: boolean;
  mfaRequired: boolean;
  pendingLegal: { id: string; kind: string; version: number; title: string }[];
  clinicId: string | null;
  /** Conta (contratante) a que o consultório da sessão pertence. O plano e a situação são da conta. */
  accountId: string | null;
  /** A pessoa é Master da conta deste consultório (gestão). Independe da função de atendimento (`role`). */
  master: boolean;
  /** Requisição do workspace: o Master age sobre uma clínica da conta pelo cabeçalho, sem "entrar" nela. */
  managing: boolean;
  /** Função de atendimento neste consultório; null para o Master que não atende nele. */
  role: Role | null;
  permissions: Permission[];
  /**
   * Situação EFETIVA (domain/entitlements.ts, accountState): teste vencido já conta como suspenso, mesmo antes
   * de a rotina gravar a mudança, e conta sem plano escolhido fica somente leitura (motivo `plan_required`).
   */
  billingStatus: BillingStatus | null;
  suspensionReason: string | null;
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  plan: string | null;
  features: ExtraFeature[];
  limits: Limits;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

/** Documentos vigentes (última versão de Termos e Política) ainda não aceitos pelo usuário. REQ-03 */
export async function pendingLegalDocs(userId: string, db: Pick<PoolClient, 'query'> = getPool()) {
  const { rows } = await db.query(
    `SELECT d.id, d.kind, d.version, d.title
       FROM legal_documents d
      WHERE d.kind IN ('terms', 'privacy')
        AND d.version = (SELECT max(version) FROM legal_documents x WHERE x.kind = d.kind)
        AND NOT EXISTS (SELECT 1 FROM legal_acceptances a WHERE a.document_id = d.id AND a.user_id = $1)
      ORDER BY d.kind`,
    [userId],
  );
  return rows as AuthContext['pendingLegal'];
}

/** Situação da CONTA a que o consultório pertence (plano, teste e pagamento são da conta, não da clínica). */
interface ClinicState extends AccountStateRow {
  master: boolean;
  member: boolean;
  role: Role | null;
  permissions: string[] | null;
  account_id: string;
  trial_ends_at: Date | null;
  trial_days_left: number | null;
  plan: string | null;
  feature_overrides: unknown;
}

/**
 * Cabeçalho do workspace. O Master administra uma clínica da conta sem "entrar" nela: a requisição leva o id da
 * clínica neste cabeçalho e vale só para aquela chamada (a sessão não muda). Só é aceito de quem é Master da
 * conta daquela clínica; de qualquer outra pessoa a resposta é 403.
 */
export const MANAGED_CLINIC_HEADER = 'x-fichaclin-clinic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Hook global: resolve sessão, função no consultório, permissões e a situação da conta do consultório.
 *
 * O consultório da requisição vem de um de dois lugares:
 *  - da SESSÃO (sistema de atendimento): só vale para quem tem função ativa naquele consultório;
 *  - do CABEÇALHO do workspace (gestão): só vale para o Master da conta daquele consultório.
 */
export async function loadAuth(req: FastifyRequest): Promise<void> {
  req.auth = null;
  const token = req.cookies?.[config.session.cookieName];
  if (!token) return;
  const session = await findSession(token);
  if (!session) return;

  const header = req.headers[MANAGED_CLINIC_HEADER];
  const managed = typeof header === 'string' && header !== '' ? header : null;
  if (managed && !UUID.test(managed)) throw badRequest('Clínica inválida');
  const clinicId = managed ?? session.clinic_id;

  const ctx = await withTenant({ userId: session.user_id, clinicId }, async (db) => {
    let clinic: ClinicState | null = null;
    if (clinicId) {
      // Comparação feita no banco (now() do Postgres): não depende do fuso nem do relógio do servidor da API.
      const c = await db.query<ClinicState>(
        `SELECT app_is_master(a.id) AS master, (m.id IS NOT NULL) AS member, m.role, m.permissions,
                a.id AS account_id, a.billing_status, a.suspension_reason, a.trial_ends_at, a.plan, a.feature_overrides,
                ${accountStateSql('a')},
                CASE WHEN a.billing_status = 'trial' AND a.trial_ends_at IS NOT NULL
                     THEN greatest(0, ceil(extract(epoch FROM a.trial_ends_at - now()) / 86400))::int END AS trial_days_left
           FROM clinics c JOIN accounts a ON a.id = c.account_id
           LEFT JOIN memberships m ON m.clinic_id = c.id AND m.user_id = $2 AND m.active
          WHERE c.id = $1`,
        [clinicId, session.user_id],
      );
      clinic = c.rows[0] ?? null;
    }
    const pendingLegal = await pendingLegalDocs(session.user_id, db);
    return { clinic, pendingLegal };
  });

  if (managed && !ctx.clinic?.master) throw forbidden('Você não administra esta clínica');
  const c = ctx.clinic && (managed ? ctx.clinic.master : ctx.clinic.member) ? ctx.clinic : null;
  const state = c ? accountState(c) : null;
  const status: BillingStatus | null = state?.status ?? null;
  const ent = entitlements({ status, plan: c?.plan ?? null, overrides: c?.feature_overrides });
  req.auth = {
    sessionId: session.id,
    userId: session.user_id,
    mfaVerified: session.mfa_verified,
    // Decidido no login (ver routes/auth.ts): mudar a política não derruba a sessão em uso.
    mfaRequired: session.mfa_required,
    pendingLegal: ctx.pendingLegal,
    clinicId: c ? clinicId : null,
    accountId: c?.account_id ?? null,
    master: c?.master ?? false,
    managing: Boolean(managed),
    role: c?.role ?? null,
    permissions: c ? effectivePermissions(c.role, c.permissions, c.master) : [],
    billingStatus: status,
    suspensionReason: state?.reason ?? null,
    trialEndsAt: c?.trial_ends_at ? new Date(c.trial_ends_at).toISOString() : null,
    trialDaysLeft: c && !c.trial_expired ? c.trial_days_left : null,
    plan: c?.plan ?? null,
    features: ent.features,
    limits: ent.limits,
  };
}

// ---------------------------------------------------------------------------
// Guardas (preHandlers)
// ---------------------------------------------------------------------------
export type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

export const requireSession: Guard = async (req) => {
  if (!req.auth) throw unauthorized();
};

/** REQ-24: quando o 2FA é exigido (pelo usuário ou pelo consultório), nenhuma rota de dados antes de concluí-lo. */
export const requireMfa: Guard = async (req) => {
  if (!req.auth) throw unauthorized();
  if (req.auth.mfaRequired && !req.auth.mfaVerified) throw unauthorized('MFA_REQUIRED', 'Confirme o código do autenticador');
};

/** REQ-03: aceite dos Termos e da Política vigentes antes de usar o sistema. */
export const requireTerms: Guard = async (req) => {
  if (req.auth && req.auth.pendingLegal.length > 0) {
    throw new HttpError(403, 'TERMS_REQUIRED', 'Aceite a versão vigente dos Termos de Uso e da Política de Privacidade');
  }
};

/**
 * REQ-22 / REQ-26: precisa de um consultório válido para a pessoa — o da sessão, em que ela tem função ativa,
 * ou o do cabeçalho do workspace, que ela administra como Master (ver loadAuth).
 */
export const requireClinic: Guard = async (req) => {
  if (!req.auth?.clinicId) {
    throw new HttpError(409, 'CLINIC_REQUIRED', 'Selecione um consultório');
  }
};

export function requirePermission(p: Permission): Guard {
  return async (req) => {
    if (!req.auth?.permissions.includes(p)) throw forbidden();
  };
}

/** Recurso EXTRA do plano da conta (domain/entitlements.ts). Essenciais nunca usam esta guarda. */
export function requireFeature(f: ExtraFeature): Guard {
  return async (req) => {
    if (!req.auth?.features.includes(f)) {
      throw new HttpError(403, 'PLAN_FEATURE', 'Este recurso não está incluído no plano contratado. Fale com o suporte.');
    }
  };
}

/**
 * REQ-32: só grava quem está em teste vigente ou ativo. Suspenso (inadimplência ou teste encerrado)
 * continua lendo, exportando e usando o suporte. Situação indeterminada também não grava (falha segura).
 */
export const requireWritable: Guard = async (req) => {
  const s = req.auth?.billingStatus;
  if (s === 'trial' || s === 'active') return;
  if (req.auth?.suspensionReason === 'plan_required') {
    throw new HttpError(402, 'PLAN_REQUIRED',
      'A conta ainda não tem plano. O responsável pela assinatura escolhe o plano no Workspace para começar o teste grátis.');
  }
  if (req.auth?.suspensionReason === 'trial_expired') {
    throw new HttpError(402, 'TRIAL_EXPIRED',
      'O período de teste terminou. Os dados continuam disponíveis para consulta e exportação; para continuar, quem responde pela conta assina no Workspace.');
  }
  if (req.auth?.suspensionReason === 'canceled') {
    throw new HttpError(402, 'SUBSCRIPTION_CANCELED',
      'A assinatura foi cancelada. Os dados continuam disponíveis para consulta e exportação; para voltar a usar, quem responde pela conta assina de novo no Workspace.');
  }
  throw new HttpError(402, 'CLINIC_SUSPENDED', 'Consultório suspenso por inadimplência: somente leitura e exportação');
};

export const authed = [requireSession, requireMfa, requireTerms] as preHandlerHookHandler[];
export const inClinic = [...authed, requireClinic] as preHandlerHookHandler[];

export function guards(...extra: Guard[]): preHandlerHookHandler[] {
  return [...inClinic, ...(extra as preHandlerHookHandler[])];
}

// ---------------------------------------------------------------------------
// Atalhos para rotas
// ---------------------------------------------------------------------------
export function auth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

/** Executa no contexto do consultório da sessão (RLS ativo). */
export function tenant<T>(req: FastifyRequest, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const a = auth(req);
  return withTenant({ clinicId: a.clinicId, userId: a.userId }, fn);
}

export function auditFor(req: FastifyRequest, db: PoolClient, e: Omit<AuditEvent, 'clinicId' | 'userId' | 'ip'>) {
  const a = auth(req);
  return audit(db, { ...e, clinicId: a.clinicId!, userId: a.userId, ip: req.ip });
}

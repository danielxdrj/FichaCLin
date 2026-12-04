import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { PoolClient } from 'pg';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import { config } from '../config.js';
import { effectivePermissions, type Permission, type Role } from '../domain/permissions.js';
import { entitlements, type ExtraFeature, type Limits } from '../domain/entitlements.js';
import { findSession } from '../services/session.js';
import { audit, type AuditEvent } from '../services/audit.js';
import { forbidden, HttpError, unauthorized } from './errors.js';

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
  role: Role | null;
  permissions: Permission[];
  /** Situação EFETIVA: teste vencido já conta como suspenso, mesmo antes da rotina gravar a mudança. */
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
interface ClinicState {
  account_id: string;
  billing_status: BillingStatus;
  suspension_reason: string | null;
  trial_ends_at: Date | null;
  trial_expired: boolean;
  trial_days_left: number | null;
  plan: string | null;
  feature_overrides: unknown;
}

/** Hook global: resolve sessão, vínculo, permissões e a situação da conta do consultório. */
export async function loadAuth(req: FastifyRequest): Promise<void> {
  req.auth = null;
  const token = req.cookies?.[config.session.cookieName];
  if (!token) return;
  const session = await findSession(token);
  if (!session) return;

  const ctx = await withTenant({ userId: session.user_id, clinicId: session.clinic_id }, async (db) => {
    const memberships = await db.query<{ clinic_id: string; role: Role; permissions: string[] | null }>(
      'SELECT clinic_id, role, permissions FROM memberships WHERE user_id = $1 AND active',
      [session.user_id],
    );
    const current = memberships.rows.find((m) => m.clinic_id === session.clinic_id) ?? null;
    let clinic: ClinicState | null = null;
    if (current) {
      // Comparação feita no banco (now() do Postgres): não depende do fuso nem do relógio do servidor da API.
      const c = await db.query<ClinicState>(
        `SELECT a.id AS account_id, a.billing_status, a.suspension_reason, a.trial_ends_at, a.plan, a.feature_overrides,
                (a.billing_status = 'trial' AND a.trial_ends_at IS NOT NULL AND a.trial_ends_at <= now()) AS trial_expired,
                CASE WHEN a.billing_status = 'trial' AND a.trial_ends_at IS NOT NULL
                     THEN greatest(0, ceil(extract(epoch FROM a.trial_ends_at - now()) / 86400))::int END AS trial_days_left
           FROM clinics c JOIN accounts a ON a.id = c.account_id WHERE c.id = $1`,
        [current.clinic_id],
      );
      clinic = c.rows[0] ?? null;
    }
    const pendingLegal = await pendingLegalDocs(session.user_id, db);
    return { current, clinic, pendingLegal };
  });

  const c = ctx.clinic;
  const status: BillingStatus | null = !c ? null : c.trial_expired ? 'suspended' : c.billing_status;
  const ent = entitlements({ status, plan: c?.plan ?? null, overrides: c?.feature_overrides });
  req.auth = {
    sessionId: session.id,
    userId: session.user_id,
    mfaVerified: session.mfa_verified,
    // Decidido no login (ver routes/auth.ts): mudar a política não derruba a sessão em uso.
    mfaRequired: session.mfa_required,
    pendingLegal: ctx.pendingLegal,
    clinicId: ctx.current ? session.clinic_id : null,
    accountId: c?.account_id ?? null,
    role: ctx.current?.role ?? null,
    permissions: ctx.current ? effectivePermissions(ctx.current.role, ctx.current.permissions) : [],
    billingStatus: status,
    suspensionReason: c ? (c.trial_expired ? 'trial_expired' : c.suspension_reason) : null,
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
type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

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

/** REQ-22 / REQ-26: precisa de um consultório selecionado em que o usuário tenha vínculo ativo. */
export const requireClinic: Guard = async (req) => {
  if (!req.auth?.clinicId || !req.auth.role) {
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
  if (req.auth?.suspensionReason === 'trial_expired') {
    throw new HttpError(402, 'TRIAL_EXPIRED',
      'O período de teste terminou. Os dados continuam disponíveis para consulta e exportação; fale com o suporte para contratar.');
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

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import { auth, authed, type BillingStatus } from '../http/context.js';
import { badRequest, conflict, forbidden, HttpError, notFound, unauthorized } from '../http/errors.js';
import { effectivePermissions, GRANTABLE, ROLE_DEFAULTS, ROLES, type Permission, type Role } from '../domain/permissions.js';
import {
  accountState, accountStateSql, ADDITIONAL_CLINIC_PRICE_CENTS, entitlements, INCLUDED_CLINICS, isPlan, PLAN_LABEL, PLANS, TRIAL_DAYS,
  type AccountStateRow,
} from '../domain/entitlements.js';
import { DEFAULT_ANAMNESIS } from '../domain/anamnesis-default.js';
import { audit } from '../services/audit.js';
import { verifyPassword } from '../services/password.js';
import { securityEvent } from '../services/session.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { lockedError, passwordInput, registerFailure } from './auth.js';
import { clinicSchema } from './clinic.js';
import { chargeInvoiceNow } from '../services/billing.js';
import { formatCnpj, isValidCnpj, onlyDigits } from '../domain/cnpj.js';

/**
 * Workspace do Master: a gestão da CONTA, fora de qualquer consultório.
 *
 * - Só o Master da conta chega aqui. Para qualquer outra pessoa a conta "não existe" (404): a resposta não
 *   revela nem que o id é de uma conta de verdade.
 * - Estas rotas cuidam do que é da conta inteira: clínicas, pessoas e o acesso de cada uma por clínica, e os
 *   Masters. O que é de UMA clínica (convites, dados da clínica, automações, auditoria) continua nas rotas de
 *   sempre; o workspace as chama com o cabeçalho `x-fichaclin-clinic` (ver http/context.ts).
 * - Nada aqui lê dado de paciente.
 * - Eventos da conta (Master adicionado ou removido, troca de responsável, clínica criada) ficam na trilha de
 *   auditoria de CADA clínica da conta: quem ganha ou perde poder sobre a clínica aparece na auditoria dela.
 */

export interface AccountCtx {
  id: string;
  name: string;
  ownerUserId: string;
  /** Quem está chamando é o responsável pela assinatura. */
  responsible: boolean;
  billingStatus: BillingStatus;
  suspensionReason: string | null;
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  plan: string | null;
  /** Recursos extras do plano da conta (valem para todas as clínicas dela). */
  features: string[];
  maxUsers: number | null;
  /** Conta em teste vigente ou ativa (REQ-32): suspensa não cria nem amplia acessos. */
  writable: boolean;
  /** Ciclo mensal da assinatura ativa (null fora dela). */
  periodStart: string | null;
  periodEnd: string | null;
  /** Plano menor agendado para o ciclo seguinte. */
  pendingPlan: string | null;
  /** Cancelamento pedido: a assinatura termina no fim do período. */
  cancelAtPeriodEnd: boolean;
  /** Pedido de assinatura em aberto ("Assinar agora"), à espera da ativação pela operação. */
  request: { plan: string; at: string } | null;
  /** Como a conta é cobrada: no cartão (automático) ou à parte, pela operação (manual). */
  collection: 'card' | 'manual';
}

interface AccountRow extends AccountStateRow {
  id: string;
  name: string;
  owner_user_id: string;
  trial_ends_at: Date | null;
  plan: string | null;
  feature_overrides: unknown;
  trial_days_left: number | null;
  current_period_start: Date | null;
  current_period_end: Date | null;
  pending_plan: string | null;
  cancel_at_period_end: boolean;
  subscription_requested_at: Date | null;
  subscription_requested_plan: string | null;
  billing_collection: 'card' | 'manual';
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

async function loadAccount(db: PoolClient, req: FastifyRequest): Promise<AccountCtx> {
  const { accountId } = z.object({ accountId: z.string().uuid() }).parse(req.params);
  const { rows } = await db.query<AccountRow>(
    `SELECT a.id, a.name, a.owner_user_id, a.billing_status, a.suspension_reason, a.trial_ends_at, a.plan, a.feature_overrides,
            a.current_period_start, a.current_period_end, a.pending_plan, a.cancel_at_period_end,
            a.subscription_requested_at, a.subscription_requested_plan, a.billing_collection,
            ${accountStateSql('a')},
            CASE WHEN a.billing_status = 'trial' AND a.trial_ends_at IS NOT NULL
                 THEN greatest(0, ceil(extract(epoch FROM a.trial_ends_at - now()) / 86400))::int END AS trial_days_left
       FROM accounts a WHERE a.id = $1 AND app_is_master(a.id)`,
    [accountId],
  );
  const r = rows[0];
  if (!r) throw notFound('Conta não encontrada');
  const { status, reason } = accountState(r);
  const ent = entitlements({ status, plan: r.plan, overrides: r.feature_overrides });
  return {
    id: r.id,
    name: r.name,
    ownerUserId: r.owner_user_id,
    responsible: r.owner_user_id === auth(req).userId,
    billingStatus: status,
    suspensionReason: reason,
    trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null,
    trialDaysLeft: r.trial_expired ? null : r.trial_days_left,
    plan: r.plan,
    features: ent.features,
    maxUsers: ent.limits.maxUsers,
    writable: status === 'trial' || status === 'active',
    periodStart: r.billing_status === 'active' ? iso(r.current_period_start) : null,
    periodEnd: r.billing_status === 'active' ? iso(r.current_period_end) : null,
    pendingPlan: r.billing_status === 'active' ? r.pending_plan : null,
    cancelAtPeriodEnd: r.billing_status === 'active' && r.cancel_at_period_end,
    request: r.subscription_requested_at && r.subscription_requested_plan
      ? { plan: r.subscription_requested_plan, at: new Date(r.subscription_requested_at).toISOString() }
      : null,
    collection: r.billing_collection,
  };
}

/** Roda `fn` em nome da pessoa (sem consultório), já com a conta carregada e a condição de Master conferida. */
export function inAccount<T>(req: FastifyRequest, fn: (db: PoolClient, account: AccountCtx) => Promise<T>): Promise<T> {
  return withTenant({ userId: auth(req).userId }, async (db) => fn(db, await loadAccount(db, req)));
}

export function assertWritable(account: AccountCtx) {
  if (account.writable) return;
  if (account.suspensionReason === 'plan_required') {
    throw new HttpError(402, 'PLAN_REQUIRED', 'Escolha o plano da conta para começar o teste grátis.');
  }
  if (account.suspensionReason === 'trial_expired') {
    throw new HttpError(402, 'TRIAL_EXPIRED', 'O período de teste terminou. Para continuar, é preciso assinar.');
  }
  if (account.suspensionReason === 'canceled') {
    throw new HttpError(402, 'SUBSCRIPTION_CANCELED', 'A assinatura foi cancelada. Para voltar a usar, é preciso assinar de novo.');
  }
  throw new HttpError(402, 'CLINIC_SUSPENDED', 'Conta suspensa: somente leitura e exportação.');
}

export async function clinicIds(db: PoolClient, accountId: string): Promise<string[]> {
  return (await db.query<{ id: string }>('SELECT id FROM clinics WHERE account_id = $1 ORDER BY created_at, id', [accountId])).rows.map((r) => r.id);
}

/**
 * Registra um evento da conta na auditoria de cada clínica dela. A lista de clínicas é lida ANTES da mudança
 * (quem acabou de deixar de ser Master já não enxerga as clínicas).
 */
export async function auditAccount(
  db: PoolClient, req: FastifyRequest, clinics: string[], accountId: string, action: string, metadata: Record<string, unknown>,
) {
  for (const clinicId of clinics) {
    await db.query("SELECT set_config('app.clinic_id', $1, true)", [clinicId]);
    await audit(db, { clinicId, userId: auth(req).userId, action, entity: 'account', entityId: accountId, metadata, ip: req.ip });
  }
}

/**
 * Confirma a senha de quem está pedindo uma ação sensível da conta (transferir ou cancelar a assinatura).
 * É a senha da própria pessoa, conferida antes de abrir a transação da conta; erro conta como tentativa falha.
 */
export async function confirmOwnPassword(req: FastifyRequest, password: string, deniedEvent: string): Promise<void> {
  const me = auth(req).userId;
  const user = (
    await getPool().query<{ password_hash: string; locked_until: Date | null }>('SELECT password_hash, locked_until FROM users WHERE id = $1', [me])
  ).rows[0];
  if (user.locked_until && user.locked_until > new Date()) throw lockedError(user.locked_until);
  if (!(await verifyPassword(user.password_hash, password))) {
    await registerFailure(me);
    await securityEvent(req, me, deniedEvent);
    throw unauthorized('INVALID_CREDENTIALS', 'Senha incorreta');
  }
}

const byUser = (req: FastifyRequest) => req.auth?.userId ?? null;
const grantable = z.enum(GRANTABLE as unknown as [Permission, ...Permission[]]);

export async function workspaceRoutes(app: FastifyInstance) {
  // Visão geral: situação da conta, clínicas e Masters.
  app.get('/api/workspace/accounts/:accountId', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => {
      const me = auth(req).userId;
      const clinics = (
        await db.query(
          `SELECT c.id, c.name, c.address->>'city' AS city, c.require_mfa AS "requireMfa", c.created_at AS "createdAt",
                  (SELECT count(*)::int FROM memberships m WHERE m.clinic_id = c.id AND m.active) AS "activePeople",
                  (SELECT count(*)::int FROM clinic_invitations i
                    WHERE i.clinic_id = c.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS "pendingInvitations",
                  (SELECT m.role FROM memberships m WHERE m.clinic_id = c.id AND m.user_id = $2 AND m.active) AS "myRole",
                  -- Cadastro completo: os dados que identificam a clínica (controlador) e onde ela fica. A clínica que
                  -- nasce no cadastro da conta só tem o nome; o Workspace leva o Master a completar o resto.
                  (coalesce(btrim(c.legal_name), '') <> '' AND coalesce(btrim(c.cnpj), '') <> ''
                   AND coalesce(btrim(c.phone), '') <> '' AND coalesce(btrim(c.address->>'city'), '') <> '') AS "profileComplete"
             FROM clinics c WHERE c.account_id = $1 ORDER BY c.created_at, c.id`,
          [account.id, me],
        )
      ).rows;
      const masters = (
        await db.query(
          `SELECT u.id AS "userId", u.name, u.email, u.totp_enabled AS "mfaEnabled", m.created_at AS since,
                  (u.id = $2) AS responsible
             FROM account_masters m JOIN users u ON u.id = m.user_id
            WHERE m.account_id = $1 AND m.revoked_at IS NULL
            ORDER BY (u.id = $2) DESC, u.name`,
          [account.id, account.ownerUserId],
        )
      ).rows;
      const clinicComplete = (
        await db.query<{ ok: boolean }>(
          // Os mesmos dados que o cadastro da clínica exige (a razão social é opcional).
          `SELECT (coalesce(btrim(cnpj), '') <> '' AND coalesce(btrim(phone), '') <> '' AND coalesce(btrim(email), '') <> ''
                   AND coalesce(btrim(tech_lead_cro), '') <> '' AND coalesce(btrim(address->>'city'), '') <> '') AS ok
             FROM accounts WHERE id = $1`,
          [account.id],
        )
      ).rows[0].ok;
      return {
        account: {
          id: account.id, name: account.name, plan: account.plan, billingStatus: account.billingStatus,
          clinicComplete,
          suspensionReason: account.suspensionReason, trialEndsAt: account.trialEndsAt, trialDaysLeft: account.trialDaysLeft,
          features: account.features, responsible: account.responsible, writable: account.writable,
          periodStart: account.periodStart, periodEnd: account.periodEnd, pendingPlan: account.pendingPlan, cancelAtPeriodEnd: account.cancelAtPeriodEnd,
          collection: account.collection,
          // Fatura recusada à espera de nova tentativa (ou já não cobrada): o Workspace pede a troca do cartão.
          paymentFailed: (
            await db.query<{ n: number }>("SELECT count(*)::int AS n FROM account_invoices WHERE account_id = $1 AND status IN ('failed', 'uncollectible')", [account.id])
          ).rows[0].n > 0,
          includedClinics: INCLUDED_CLINICS, additionalClinicPriceCents: ADDITIONAL_CLINIC_PRICE_CENTS,
        },
        clinics,
        masters,
      };
    }),
  );

  // Dados da CLÍNICA (a empresa, que é a conta): nome, razão social, CNPJ, contatos, endereço e responsável
  // técnico. Cada unidade tem os próprios dados em Unidades › Dados. Só Masters; conta suspensa não altera.
  const CLINIC_PROFILE = `SELECT name, legal_name AS "legalName", cnpj, phone, email::text AS email, address,
                                 tech_lead_name AS "techLeadName", tech_lead_cro AS "techLeadCro"
                            FROM accounts WHERE id = $1`;
  app.get('/api/workspace/accounts/:accountId/clinic', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => (await db.query(CLINIC_PROFILE, [account.id])).rows[0]),
  );

  app.put('/api/workspace/accounts/:accountId/clinic', { preHandler: authed }, async (req) => {
    const body = clinicSchema.omit({ reminderLegalBasis: true }).extend({
      name: z.string().trim().min(2, 'Informe o nome da clínica').max(120),
    }).parse(req.body);
    return inAccount(req, async (db, account) => {
      assertWritable(account);
      const before = (await db.query(CLINIC_PROFILE, [account.id])).rows[0] as Record<string, unknown>;
      await db.query(
        `UPDATE accounts SET name = $2, legal_name = $3, cnpj = $4, phone = $5, email = $6, address = $7,
                tech_lead_name = $8, tech_lead_cro = $9 WHERE id = $1`,
        [
          account.id, body.name, body.legalName || null, body.cnpj || null, body.phone || null, body.email || null,
          body.address, body.techLeadName || null, body.techLeadCro || null,
        ],
      );
      const after: Record<string, unknown> = {
        name: body.name, legalName: body.legalName || null, cnpj: body.cnpj || null, phone: body.phone || null,
        email: body.email || null, techLeadName: body.techLeadName || null, techLeadCro: body.techLeadCro || null,
      };
      const changed = Object.keys(after).filter((k) => (before[k] ?? null) !== after[k]);
      if (JSON.stringify(before.address ?? {}) !== JSON.stringify(body.address)) changed.push('address');
      // Identificação do controlador: a mudança aparece na auditoria de cada unidade da clínica.
      await auditAccount(db, req, await clinicIds(db, account.id), account.id, 'account.clinic_updated', { changed });
      return { ok: true };
    });
  });

  // Nova clínica na conta. O plano inclui uma clínica; as demais são adicionais, com valor mensal próprio:
  // exigem assinatura ativa (no teste grátis a conta tem uma clínica), só quem responde pela assinatura cria, e
  // a pessoa confirma que viu o valor antes (`acceptExtraCost`). O proporcional do ciclo fica no histórico.
  app.post('/api/workspace/accounts/:accountId/clinics', { preHandler: authed }, async (req, reply) => {
    // Cadastro completo: os mesmos dados de Unidades › Dados (só o nome é obrigatório).
    const body = clinicSchema.extend({
      name: z.string().trim().min(2, 'Informe o nome da unidade').max(120),
      acceptExtraCost: z.boolean().optional(),
    }).parse(req.body);
    const created = await inAccount(req, async (db, account) => {
      assertWritable(account);
      const existing = await clinicIds(db, account.id);
      const extra = existing.length >= INCLUDED_CLINICS;
      if (extra && account.billingStatus !== 'active') {
        throw new HttpError(402, 'SUBSCRIPTION_REQUIRED', 'Durante o teste grátis a clínica tem uma unidade. Para adicionar outra, é preciso assinar.');
      }
      if (extra && !account.responsible) {
        throw forbidden('Uma unidade adicional muda o valor da assinatura: só quem responde por ela pode criar.');
      }
      if (extra && !body.acceptExtraCost) {
        throw new HttpError(409, 'EXTRA_CLINIC_CONFIRMATION', 'Esta unidade é adicional ao plano e tem valor mensal próprio. Confirme para criar.', {
          includedClinics: INCLUDED_CLINICS, additionalClinicPriceCents: ADDITIONAL_CLINIC_PRICE_CENTS,
        });
      }
      const clinicId = randomUUID();
      await db.query("SELECT set_config('app.clinic_id', $1, true)", [clinicId]);
      await db.query(
        `INSERT INTO clinics (id, account_id, name, legal_name, cnpj, tech_lead_name, tech_lead_cro, phone, email, address, reminder_legal_basis)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          clinicId, account.id, body.name, body.legalName || null, body.cnpj || null, body.techLeadName || null,
          body.techLeadCro || null, body.phone || null, body.email || null, body.address, body.reminderLegalBasis ?? null,
        ],
      );
      await db.query(
        'INSERT INTO anamnesis_templates (clinic_id, version, title, questions, created_by) VALUES ($1, 1, $2, $3, $4)',
        [clinicId, DEFAULT_ANAMNESIS.title, JSON.stringify(DEFAULT_ANAMNESIS.questions), auth(req).userId],
      );
      const prorated = extra
        ? (await db.query<{ cents: number | null }>('SELECT record_extra_clinic($1, $2, $3) AS cents', [account.id, clinicId, ADDITIONAL_CLINIC_PRICE_CENTS])).rows[0].cents
        : null;
      await audit(db, {
        clinicId, userId: auth(req).userId, action: 'clinic.created', entity: 'clinic', entityId: clinicId,
        metadata: { accountId: account.id, ...(extra ? { extra: true, proratedCents: prorated } : {}) }, ip: req.ip,
      });
      // Conta paga no cartão: o proporcional da unidade adicional vira fatura, cobrada já.
      let invoiceId: string | null = null;
      if (extra && prorated && prorated > 0 && account.collection === 'card') {
        invoiceId = (
          await db.query<{ id: string }>(
            `INSERT INTO account_invoices (account_id, kind, plan, description, amount_cents, period_start, period_end, details, created_by)
             VALUES ($1, 'extra_clinic', $2, $3, $4, now(), $5, $6, $7) RETURNING id`,
            [account.id, account.plan, `Unidade adicional: ${body.name} (proporcional)`, prorated, account.periodEnd, { clinicId }, auth(req).userId],
          )
        ).rows[0].id;
      }
      return { clinicId, invoiceId };
    });
    if (created.invoiceId) await chargeInvoiceNow(auth(req).userId, created.invoiceId);
    reply.code(201);
    return { id: created.clinicId };
  });

  // Pessoas da conta e o acesso de cada uma por clínica (função e áreas), mais os convites em aberto.
  app.get('/api/workspace/accounts/:accountId/people', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => {
      const clinics = (
        await db.query<{ id: string; name: string }>('SELECT id, name FROM clinics WHERE account_id = $1 ORDER BY created_at, id', [account.id])
      ).rows;
      const rows = (
        await db.query<{
          user_id: string; name: string; email: string; cro: string | null; mfa: boolean;
          membership_id: string | null; clinic_id: string | null; role: Role | null; permissions: string[] | null; active: boolean | null;
          master: boolean;
        }>(
          `WITH people AS (
             SELECT m.user_id FROM memberships m JOIN clinics c ON c.id = m.clinic_id WHERE c.account_id = $1
             UNION
             SELECT am.user_id FROM account_masters am WHERE am.account_id = $1 AND am.revoked_at IS NULL
           )
           SELECT u.id AS user_id, u.name, u.email, u.cro, u.totp_enabled AS mfa,
                  m.id AS membership_id, m.clinic_id, m.role, m.permissions, m.active,
                  EXISTS (SELECT 1 FROM account_masters am
                           WHERE am.account_id = $1 AND am.user_id = u.id AND am.revoked_at IS NULL) AS master
             FROM people p JOIN users u ON u.id = p.user_id
             LEFT JOIN (memberships m JOIN clinics c ON c.id = m.clinic_id AND c.account_id = $1) ON m.user_id = u.id
            ORDER BY u.name, u.id`,
          [account.id],
        )
      ).rows;
      const people = new Map<string, any>();
      for (const r of rows) {
        if (!people.has(r.user_id)) {
          people.set(r.user_id, {
            userId: r.user_id, name: r.name, email: r.email, cro: r.cro, mfaEnabled: r.mfa,
            master: r.master, responsible: r.user_id === account.ownerUserId, access: [],
          });
        }
        if (r.membership_id && r.role) {
          people.get(r.user_id).access.push({
            clinicId: r.clinic_id, membershipId: r.membership_id, role: r.role, active: r.active,
            permissions: r.permissions, effectivePermissions: effectivePermissions(r.role, r.permissions),
          });
        }
      }
      const invitations = (
        await db.query(
          `SELECT i.id, i.clinic_id AS "clinicId", i.email, i.role, i.name, i.created_at AS "createdAt", i.expires_at AS "expiresAt"
             FROM clinic_invitations i JOIN clinics c ON c.id = i.clinic_id
            WHERE c.account_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
            ORDER BY i.created_at DESC`,
          [account.id],
        )
      ).rows;
      return {
        clinics,
        people: [...people.values()],
        invitations,
        catalog: { roles: ROLES, permissions: GRANTABLE, roleDefaults: ROLE_DEFAULTS },
        limits: { maxUsers: account.maxUsers },
      };
    }),
  );

  /**
   * Define o acesso de UMA pessoa a UMA clínica da conta: função, áreas (permissões) e se está ativo.
   * Vale para quem já faz parte da conta (aceitou um convite para alguma clínica dela, ou é Master): liberar
   * outra clínica da mesma conta não pede novo convite. Gente nova entra sempre por convite.
   */
  app.put('/api/workspace/accounts/:accountId/people/:userId/clinics/:clinicId', { preHandler: authed }, async (req) => {
    const { userId, clinicId } = z.object({ userId: z.string().uuid(), clinicId: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        role: z.enum(ROLES),
        permissions: z.array(grantable).max(GRANTABLE.length).nullable().default(null),
        active: z.boolean().default(true),
      })
      .parse(req.body);
    return inAccount(req, async (db, account) => {
      const target = (
        await db.query<{ cro: string | null; in_account: boolean; clinic_ok: boolean }>(
          `SELECT u.cro,
                  (EXISTS (SELECT 1 FROM memberships m JOIN clinics c ON c.id = m.clinic_id WHERE c.account_id = $1 AND m.user_id = u.id)
                   OR EXISTS (SELECT 1 FROM account_masters am WHERE am.account_id = $1 AND am.user_id = u.id AND am.revoked_at IS NULL)) AS in_account,
                  EXISTS (SELECT 1 FROM clinics c WHERE c.id = $3 AND c.account_id = $1) AS clinic_ok
             FROM users u WHERE u.id = $2`,
          [account.id, userId, clinicId],
        )
      ).rows[0];
      if (!target?.clinic_ok) throw notFound('Unidade não encontrada nesta clínica');
      if (!target.in_account) throw notFound('Esta pessoa ainda não faz parte da conta. Envie um convite.');
      if (body.role === 'dentist' && !target.cro) {
        throw badRequest('Para ser dentista, a pessoa precisa informar o CRO em Minha conta (REQ-19)');
      }
      // Daqui em diante a transação age dentro da clínica (as políticas de vínculo e de auditoria são por clínica).
      await db.query("SELECT set_config('app.clinic_id', $1, true)", [clinicId]);
      const before = (
        await db.query<{ id: string; role: Role; permissions: string[] | null; active: boolean }>(
          'SELECT id, role, permissions, active FROM memberships WHERE clinic_id = $1 AND user_id = $2',
          [clinicId, userId],
        )
      ).rows[0];
      const gaining = body.active && !before?.active;
      // Tirar acesso é sempre possível (segurança não depende de pagamento); dar acesso exige conta em dia.
      if (body.active) assertWritable(account);
      if (gaining && account.maxUsers !== null) {
        const used = (
          await db.query<{ n: number }>(
            `SELECT ((SELECT count(*) FROM memberships WHERE clinic_id = $1 AND active)
                   + (SELECT count(*) FROM clinic_invitations
                       WHERE clinic_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()))::int AS n`,
            [clinicId],
          )
        ).rows[0].n;
        if (used >= account.maxUsers) {
          throw new HttpError(403, 'PLAN_LIMIT', `O plano permite até ${account.maxUsers} usuários por unidade. Fale com o suporte.`);
        }
      }
      // Lista igual ao padrão da função é guardada como "padrão" (NULL): acompanha mudanças futuras do padrão.
      const defaults = ROLE_DEFAULTS[body.role];
      const custom = body.permissions && !(body.permissions.length === defaults.length && defaults.every((p) => body.permissions!.includes(p)))
        ? GRANTABLE.filter((p) => body.permissions!.includes(p))
        : null;
      const after = { role: body.role, permissions: custom, active: body.active };
      const id = (
        await db.query<{ id: string }>(
          `INSERT INTO memberships (clinic_id, user_id, role, permissions, active) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (clinic_id, user_id) DO UPDATE SET role = EXCLUDED.role, permissions = EXCLUDED.permissions, active = EXCLUDED.active
           RETURNING id`,
          [clinicId, userId, after.role, after.permissions, after.active],
        )
      ).rows[0].id;
      const action = !before ? 'membership.granted'
        : before.role !== after.role ? 'membership.role_changed'
        : before.active !== after.active ? 'membership.active_changed'
        : 'membership.permissions_changed';
      await audit(db, {
        clinicId, userId: auth(req).userId, action, entity: 'membership', entityId: id, ip: req.ip,
        metadata: { before: before ? { role: before.role, permissions: before.permissions, active: before.active } : null, after, via: 'workspace' },
      });
      return { ok: true, membershipId: id, effectivePermissions: effectivePermissions(after.role, after.permissions) };
    });
  });

  // Tornar Master alguém que já trabalha numa clínica da conta. Qualquer Master pode.
  app.post('/api/workspace/accounts/:accountId/masters', { preHandler: authed }, async (req, reply) => {
    const { userId } = z.object({ userId: z.string().uuid() }).parse(req.body);
    await inAccount(req, async (db, account) => {
      const target = (
        await db.query<{ member: boolean; master: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM memberships m JOIN clinics c ON c.id = m.clinic_id
                           WHERE c.account_id = $1 AND m.user_id = $2 AND m.active) AS member,
                  EXISTS (SELECT 1 FROM account_masters am WHERE am.account_id = $1 AND am.user_id = $2 AND am.revoked_at IS NULL) AS master`,
          [account.id, userId],
        )
      ).rows[0];
      if (target.master) throw conflict('Esta pessoa já é Master da conta.');
      if (!target.member) throw notFound('Só quem já trabalha numa unidade da clínica pode se tornar Master. Envie um convite primeiro.');
      const clinics = await clinicIds(db, account.id);
      await db.query('INSERT INTO account_masters (account_id, user_id, created_by) VALUES ($1, $2, $3)', [account.id, userId, auth(req).userId]);
      await auditAccount(db, req, clinics, account.id, 'account.master_added', { targetUserId: userId });
    });
    await securityEvent(req, userId, 'account.master_granted');
    reply.code(201);
    return { ok: true };
  });

  // Tirar a condição de Master: só o responsável pela assinatura tira a de outra pessoa; cada um pode sair por conta
  // própria. O responsável nunca deixa de ser Master (o banco também recusa).
  app.delete('/api/workspace/accounts/:accountId/masters/:userId', { preHandler: authed }, async (req) => {
    const { userId } = z.object({ userId: z.string().uuid() }).parse(req.params);
    const me = auth(req).userId;
    await inAccount(req, async (db, account) => {
      if (userId === account.ownerUserId) {
        throw forbidden('O responsável pela assinatura não pode deixar de ser Master. Transfira a assinatura antes.', 'ACCOUNT_OWNER');
      }
      if (userId !== me && !account.responsible) {
        throw forbidden('Só o responsável pela assinatura pode tirar a condição de Master de outra pessoa.');
      }
      const clinics = await clinicIds(db, account.id);
      const r = await db.query(
        'UPDATE account_masters SET revoked_at = now(), revoked_by = $3 WHERE account_id = $1 AND user_id = $2 AND revoked_at IS NULL',
        [account.id, userId, me],
      );
      if (!r.rowCount) throw notFound('Esta pessoa não é Master da conta.');
      await auditAccount(db, req, clinics, account.id, 'account.master_removed', { targetUserId: userId });
    });
    await securityEvent(req, userId, 'account.master_revoked');
    return { ok: true };
  });

  // Transferência da assinatura para outro Master. Só o responsável atual, confirmando com a senha.
  app.post(
    '/api/workspace/accounts/:accountId/transfer',
    { preHandler: [...authed, rateLimit(RULES.passwordChange, byUser)] },
    async (req) => {
      const body = z.object({ userId: z.string().uuid(), password: passwordInput.min(1) }).parse(req.body);
      const me = auth(req).userId;
      await confirmOwnPassword(req, body.password, 'account.transfer_denied');
      await inAccount(req, async (db, account) => {
        if (!account.responsible) throw forbidden('Só o responsável pela assinatura pode transferi-la.');
        if (body.userId === me) throw badRequest('Você já é o responsável pela assinatura.');
        const target = await db.query(
          'SELECT 1 FROM account_masters WHERE account_id = $1 AND user_id = $2 AND revoked_at IS NULL',
          [account.id, body.userId],
        );
        if (!target.rowCount) throw badRequest('A assinatura só pode ser transferida para quem já é Master da conta.');
        const clinics = await clinicIds(db, account.id);
        await db.query('SELECT transfer_account_owner($1, $2)', [account.id, body.userId]);
        await auditAccount(db, req, clinics, account.id, 'account.owner_transferred', { fromUserId: me, toUserId: body.userId });
      });
      await securityEvent(req, me, 'account.transferred_out');
      await securityEvent(req, body.userId, 'account.transferred_in');
      return { ok: true };
    },
  );

  // Cadastro da clínica, logo depois de escolher o plano (conta nova, ainda sem unidade). Numa transação:
  // grava os dados da clínica na conta, cria a 1ª unidade com os mesmos dados (e o modelo de anamnese), põe quem
  // atende como dentista e, no modo "trial", inicia o teste grátis (uma vez por conta). No modo "subscribe" o plano
  // fica para a assinatura (a conta continua parada até ela). Só o responsável pela assinatura.
  app.post('/api/workspace/accounts/:accountId/onboarding', { preHandler: authed }, async (req, reply) => {
    const required = (label: string, max: number) => z.string({ required_error: `Informe ${label}` }).trim().min(1, `Informe ${label}`).max(max);
    const body = z.object({
      plan: z.enum(PLANS, { errorMap: () => ({ message: 'Escolha o plano Simples ou o Max' }) }),
      mode: z.enum(['trial', 'subscribe']),
      attends: z.boolean().default(false),
      unitName: z.string().trim().max(120).optional().nullable(),
      clinic: z.object({
        name: z.string().trim().min(2, 'Informe o nome da clínica').max(120),
        legalName: z.string().trim().max(160).optional().nullable(),
        cnpj: z.string().trim().refine(isValidCnpj, 'CNPJ inválido. Confira os 14 números.'),
        phone: z.string().trim().refine((v) => onlyDigits(v).length >= 10, 'Informe o telefone com DDD'),
        email: z.string().trim().toLowerCase().email('Informe um e-mail válido').max(254),
        techLeadName: required('o responsável técnico', 120),
        techLeadCro: required('o CRO do responsável técnico', 30),
        address: z.object({
          cep: z.string().trim().refine((v) => onlyDigits(v).length === 8, 'Informe o CEP (8 números)'),
          street: required('a rua', 160),
          number: required('o número', 20),
          complement: z.string().trim().max(80).optional(),
          district: required('o bairro', 100),
          city: required('a cidade', 100),
          state: z.string().trim().toUpperCase().length(2, 'Informe a UF (2 letras)'),
        }),
      }),
    }).parse(req.body);
    const c = { ...body.clinic, cnpj: formatCnpj(body.clinic.cnpj) };
    const result = await inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura cadastra a clínica.');
      if ((await clinicIds(db, account.id)).length > 0) throw conflict('A clínica já está cadastrada. Para outra unidade, use Cadastrar unidade.');
      if (isPlan(account.plan)) throw conflict('A conta já tem plano.');
      const me = auth(req).userId;
      const cro = (await db.query<{ cro: string | null }>('SELECT cro FROM users WHERE id = $1', [me])).rows[0]?.cro;
      if (body.attends && !cro) throw badRequest('Para atender como dentista, informe o seu CRO em Minha conta.');

      await db.query(
        `UPDATE accounts SET name = $2, legal_name = $3, cnpj = $4, phone = $5, email = $6, address = $7,
                tech_lead_name = $8, tech_lead_cro = $9 WHERE id = $1`,
        [account.id, c.name, c.legalName || null, c.cnpj, c.phone, c.email, c.address, c.techLeadName, c.techLeadCro],
      );
      const clinicId = randomUUID();
      await db.query("SELECT set_config('app.clinic_id', $1, true)", [clinicId]);
      await db.query(
        `INSERT INTO clinics (id, account_id, name, legal_name, cnpj, tech_lead_name, tech_lead_cro, phone, email, address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [clinicId, account.id, body.unitName || c.name, c.legalName || null, c.cnpj, c.techLeadName, c.techLeadCro, c.phone, c.email, c.address],
      );
      await db.query(
        'INSERT INTO anamnesis_templates (clinic_id, version, title, questions, created_by) VALUES ($1, 1, $2, $3, $4)',
        [clinicId, DEFAULT_ANAMNESIS.title, JSON.stringify(DEFAULT_ANAMNESIS.questions), me],
      );
      if (body.attends) {
        await db.query("INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, 'dentist')", [clinicId, me]);
      }
      await audit(db, {
        clinicId, userId: me, action: 'clinic.created', entity: 'clinic', entityId: clinicId,
        metadata: { accountId: account.id, onboarding: true }, ip: req.ip,
      });
      let trialEndsAt: string | null = null;
      if (body.mode === 'trial') {
        const { rows } = await db.query<{ trial_ends_at: Date | null }>(
          'SELECT choose_account_plan($1, $2, $3) AS trial_ends_at', [account.id, body.plan, TRIAL_DAYS],
        );
        trialEndsAt = rows[0].trial_ends_at ? new Date(rows[0].trial_ends_at).toISOString() : null;
        await auditAccount(db, req, [clinicId], account.id, 'account.plan_chosen', { plan: body.plan, trialEndsAt });
      }
      return { clinicId, trialEndsAt };
    });
    reply.code(201);
    return { ok: true, mode: body.mode, plan: body.plan, ...result };
  });

  // Escolha do plano por quem se cadastrou sem escolher ("Escolha o seu plano"). Só o responsável pela assinatura,
  // e só enquanto a conta não tem plano: a escolha inicia o teste grátis, que vale uma vez por conta. Mudar de
  // plano depois é outro caminho (assinatura). O banco confere tudo de novo (choose_account_plan, migração 017).
  app.post(
    '/api/workspace/accounts/:accountId/plan',
    { preHandler: authed },
    async (req) => {
      const body = z.object({ plan: z.enum(PLANS, { errorMap: () => ({ message: 'Escolha o plano Simples ou o Max' }) }) }).parse(req.body);
      return inAccount(req, async (db, account) => {
        if (!account.responsible) throw forbidden('Só quem responde pela assinatura escolhe o plano da conta.');
        if (isPlan(account.plan)) throw conflict(`A conta já está no plano ${PLAN_LABEL[account.plan]}. Para mudar de plano, fale com o suporte.`);
        const clinics = await clinicIds(db, account.id);
        // Conta nova (sem unidade): o teste começa no cadastro da clínica (POST .../onboarding).
        if (clinics.length === 0) throw conflict('Cadastre a clínica antes de começar o teste grátis.');
        const { rows } = await db.query<{ trial_ends_at: Date | null }>(
          'SELECT choose_account_plan($1, $2, $3) AS trial_ends_at', [account.id, body.plan, TRIAL_DAYS],
        );
        const trialEndsAt = rows[0].trial_ends_at ? new Date(rows[0].trial_ends_at).toISOString() : null;
        await auditAccount(db, req, clinics, account.id, 'account.plan_chosen', { plan: body.plan, trialEndsAt });
        return { ok: true, plan: body.plan, trialEndsAt, trialDays: TRIAL_DAYS };
      });
    },
  );
}

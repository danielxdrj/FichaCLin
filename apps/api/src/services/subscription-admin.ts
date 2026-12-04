import type pg from 'pg';
import { isPlan, monthlyPrice, type Plan } from '../domain/entitlements.js';

/**
 * Operação da assinatura pela equipe do Fichaclin (papel DONO do banco): usada pelo comando account:subscription.
 * Enquanto não há meio de pagamento integrado, é aqui que o pedido do cliente vira assinatura ativa, depois de o
 * pagamento ser combinado fora do sistema. A API em execução não usa este módulo (ela não tem o papel dono).
 */
type Db = Pick<pg.Client, 'query'>;

export interface SubscriptionRequest {
  accountId: string;
  accountName: string;
  plan: string;
  requestedAt: Date;
  billingStatus: string;
  trialEndsAt: Date | null;
  ownerName: string;
  ownerEmail: string;
}

/** Pedidos de assinatura em aberto, do mais antigo para o mais novo. */
export async function listSubscriptionRequests(db: Db): Promise<SubscriptionRequest[]> {
  return (
    await db.query<SubscriptionRequest>(
      `SELECT a.id AS "accountId", a.name AS "accountName", a.subscription_requested_plan AS plan,
              a.subscription_requested_at AS "requestedAt", a.billing_status AS "billingStatus", a.trial_ends_at AS "trialEndsAt",
              u.name AS "ownerName", u.email::text AS "ownerEmail"
         FROM accounts a JOIN users u ON u.id = a.owner_user_id
        WHERE a.subscription_requested_at IS NOT NULL
        ORDER BY a.subscription_requested_at`,
    )
  ).rows;
}

export interface Activation {
  accountName: string;
  plan: Plan;
  periodStart: Date;
  periodEnd: Date;
  /** Mensalidade do primeiro ciclo (o que tem preço definido). */
  amountCents: number;
  /** false = há clínica adicional com valor a combinar. */
  amountComplete: boolean;
}

/**
 * Ativa a assinatura de uma conta.
 * - Plano: o informado, senão o do pedido, senão o que a conta já tem.
 * - Quem assina durante o teste não perde os dias que faltam: o primeiro período pago começa no fim do teste
 *   (ou em `start`, se a data combinada for outra). O período é mensal.
 * - Fica no histórico da assinatura (ativação e primeira mensalidade) e na auditoria de cada clínica da conta.
 */
export async function activateSubscription(db: Db, accountId: string, opts: { plan?: Plan; start?: Date } = {}): Promise<Activation> {
  await db.query('BEGIN');
  try {
    const a = (
      await db.query<{ id: string; name: string; billing_status: string; plan: string | null; requested: string | null; start: Date }>(
        `SELECT id, name, billing_status, plan, subscription_requested_plan AS requested,
                COALESCE($2::timestamptz,
                         CASE WHEN billing_status = 'trial' AND trial_ends_at IS NOT NULL AND trial_ends_at > now() THEN trial_ends_at ELSE now() END) AS start
           FROM accounts WHERE id::text = $1 FOR UPDATE`,
        [accountId, opts.start ?? null],
      )
    ).rows[0];
    if (!a) throw new Error('Conta não encontrada.');
    if (a.billing_status === 'active') throw new Error(`A conta "${a.name}" já tem assinatura ativa.`);
    const plan = opts.plan ?? a.requested ?? a.plan;
    if (!isPlan(plan)) throw new Error('A conta não tem plano escolhido nem pedido. Informe --plan simples ou --plan max.');

    const period = (
      await db.query<{ start: Date; end: Date }>(
        `UPDATE accounts
            SET billing_status = 'active', suspension_reason = NULL, suspended_at = NULL, plan = $2, pending_plan = NULL,
                cancel_at_period_end = false, subscription_requested_at = NULL, subscription_requested_plan = NULL,
                current_period_start = $3::timestamptz, current_period_end = $3::timestamptz + interval '1 month'
          WHERE id = $1
          RETURNING current_period_start AS start, current_period_end AS "end"`,
        [a.id, plan, a.start],
      )
    ).rows[0];
    const clinics = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM clinics WHERE account_id = $1', [a.id])).rows[0].n;
    const price = monthlyPrice(plan, clinics);
    await db.query(
      `INSERT INTO account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details)
       VALUES ($1, 'subscription_activated', $2, NULL, $3, $4, '{}'::jsonb),
              ($1, 'cycle_charge', $2, $5, $3, $4, $6)`,
      [a.id, plan, period.start, period.end, price.totalCents, { extraClinics: price.extraClinics, extraClinicUnitCents: price.extraClinicUnitCents }],
    );
    // Sem usuário autor: a ativação é feita pela operação, fora do sistema.
    await db.query(
      `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
       SELECT c.id, NULL, 'account.subscription_activated', 'account', $1, $2
         FROM clinics c WHERE c.account_id = $1 ORDER BY c.created_at, c.id`,
      [a.id, { via: 'cli', plan, periodStart: period.start, periodEnd: period.end }],
    );
    await db.query('COMMIT');
    return { accountName: a.name, plan, periodStart: period.start, periodEnd: period.end, amountCents: price.totalCents, amountComplete: price.complete };
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
}

/** Registra no histórico um pagamento recebido fora do sistema (PIX, boleto, transferência). */
export async function recordPayment(db: Db, accountId: string, amountCents: number, reference: string): Promise<string> {
  const a = (await db.query<{ id: string; name: string; plan: string | null }>('SELECT id, name, plan FROM accounts WHERE id::text = $1', [accountId])).rows[0];
  if (!a) throw new Error('Conta não encontrada.');
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Informe um valor maior que zero.');
  await db.query(
    `INSERT INTO account_billing_events (account_id, kind, plan, amount_cents, details) VALUES ($1, 'payment_recorded', $2, $3, $4)`,
    [a.id, a.plan, amountCents, { reference }],
  );
  return a.name;
}

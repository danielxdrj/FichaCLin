import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { auth, authed } from '../http/context.js';
import { conflict, forbidden, HttpError, notFound } from '../http/errors.js';
import { isPlan, monthlyPrice, PLAN_LABEL, PLANS, type Plan } from '../domain/entitlements.js';
import { isValidDocument, onlyDigits } from '../domain/cnpj.js';
import { chargeInvoiceNow, recordChargeResult } from '../services/billing.js';
import type { CardDetails, Challenge, Customer } from '../services/payments/gateway.js';
import { getGateway, RETRY_DAYS } from '../services/payments/index.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { auditAccount, clinicIds, inAccount, type AccountCtx } from './workspace.js';

/**
 * Pagamento por cartão de crédito (migração 022), pelo Workspace · Plano e assinatura.
 *
 * - Checkout em três passos na tela: plano → dados do titular → cartão. A tela tokeniza o cartão no provedor e
 *   manda só o token: o número do cartão nunca chega aqui.
 * - O cartão é verificado (valor zero e, se o banco pedir, 3DS). Fora do teste, a primeira mensalidade é cobrada
 *   na hora e a assinatura começa quando o pagamento é aprovado. Durante o teste, a assinatura vale já e a
 *   primeira cobrança é no fim do teste (os dias que faltam são mantidos).
 * - Trocar o cartão tenta de novo, na hora, as faturas recusadas (e reativa a conta suspensa por inadimplência).
 * - Os avisos do provedor (webhooks) chegam assinados e são processados uma vez só.
 * Só quem responde pela assinatura paga, troca o cartão e muda os dados de cobrança; os outros Masters consultam.
 */
const planInput = z.enum(PLANS, { errorMap: () => ({ message: 'Escolha o plano Simples ou o Max' }) });
const required = (label: string, max: number) => z.string({ required_error: `Informe ${label}` }).trim().min(1, `Informe ${label}`).max(max);

export const billingProfileInput = z.object({
  name: z.string().trim().min(2, 'Informe o nome completo do titular').max(160),
  document: z.string().trim().refine(isValidDocument, 'CPF ou CNPJ inválido. Confira os números.').transform(onlyDigits),
  email: z.string().trim().toLowerCase().email('Informe um e-mail válido').max(254),
  phone: z.string().trim().refine((v) => onlyDigits(v).length >= 10, 'Informe o telefone com DDD').pipe(z.string().max(30)),
  address: z.object({
    cep: z.string().trim().refine((v) => onlyDigits(v).length === 8, 'Informe o CEP (8 números)'),
    street: required('a rua', 160),
    number: required('o número', 20),
    complement: z.string().trim().max(80).optional(),
    district: required('o bairro', 100),
    city: required('a cidade', 100),
    state: z.string().trim().toUpperCase().length(2, 'Informe a UF (2 letras)'),
  }),
});
type BillingProfile = z.infer<typeof billingProfileInput>;

const cardInput = z.object({
  token: z.string().min(8, 'Cartão inválido').max(4000),
  holderName: z.string().trim().min(2, 'Informe o nome impresso no cartão').max(120),
});

const cardDeclined = (reason: string) => new HttpError(402, 'CARD_DECLINED', reason);
const paymentDeclined = (reason: string | null) =>
  new HttpError(402, 'PAYMENT_DECLINED', `Pagamento não aprovado${reason ? `: ${reason.replace(/\.$/, '')}` : ''}. Confira o cartão ou use outro.`);
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

async function saveProfile(db: PoolClient, accountId: string, userId: string, p: BillingProfile) {
  await db.query(
    `INSERT INTO account_billing_profiles (account_id, name, document, email, phone, address, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (account_id) DO UPDATE SET name = EXCLUDED.name, document = EXCLUDED.document, email = EXCLUDED.email,
       phone = EXCLUDED.phone, address = EXCLUDED.address, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [accountId, p.name, p.document, p.email, p.phone, p.address, userId],
  );
}

async function customerOf(db: PoolClient, accountId: string): Promise<Customer | null> {
  return (await db.query<Customer>('SELECT name, document, email FROM account_billing_profiles WHERE account_id = $1', [accountId])).rows[0] ?? null;
}

/** Guarda o cartão verificado como o ativo da conta (o anterior fica como substituído). */
async function storeCard(db: PoolClient, accountId: string, userId: string, card: CardDetails & { holderName: string }, verifiedBy: 'zero_auth' | '3ds') {
  await db.query('UPDATE account_payment_methods SET active = false, replaced_at = now() WHERE account_id = $1 AND active', [accountId]);
  await db.query(
    `INSERT INTO account_payment_methods (account_id, provider, provider_ref, brand, last4, exp_month, exp_year, holder_name, verified_by, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [accountId, getGateway().name, card.providerRef, card.brand, card.last4, card.expMonth, card.expYear, card.holderName, verifiedBy, userId],
  );
  await db.query('SELECT billing_card_changed($1, $2, $3)', [accountId, card.brand, card.last4]);
}

function assertCanSubscribe(account: AccountCtx) {
  if (!account.responsible) throw forbidden('Só quem responde pela assinatura pode assinar.');
  if (account.billingStatus === 'active') throw conflict('A conta já tem assinatura ativa.');
  if (account.billingStatus === 'suspended' && !['plan_required', 'trial_expired', 'canceled'].includes(account.suspensionReason ?? '')) {
    throw conflict('A conta está suspensa por falta de pagamento. Para regularizar, troque o cartão em Plano e assinatura.');
  }
}

type Done =
  | { status: 'active'; plan: Plan }
  | { status: 'scheduled'; plan: Plan; firstChargeAt: string | null }
  | { status: 'pending'; plan: Plan };

/** Cartão verificado: guarda e assina (durante o teste, a partir do fim dele; fora, cobrando agora). */
async function completeSubscription(req: FastifyRequest, plan: Plan, card: CardDetails & { holderName: string }, verifiedBy: 'zero_auth' | '3ds'): Promise<Done> {
  const me = auth(req).userId;
  const step = await inAccount(req, async (db, account) => {
    assertCanSubscribe(account);
    const clinics = await clinicIds(db, account.id);
    if (clinics.length === 0) throw conflict('Cadastre a clínica antes de assinar.');
    const price = monthlyPrice(plan, clinics.length).totalCents;
    await storeCard(db, account.id, me, card, verifiedBy);
    await auditAccount(db, req, clinics, account.id, 'account.payment_method_changed', { brand: card.brand, last4: card.last4 });
    const description = `Assinatura do plano ${PLAN_LABEL[plan]}`;
    if (account.billingStatus === 'trial' && account.trialEndsAt) {
      // Em teste: a assinatura vale já; a primeira cobrança é no fim do teste.
      const period = (await db.query<{ period_start: Date; period_end: Date }>('SELECT * FROM billing_activate_after_trial($1, $2, $3)', [account.id, plan, price])).rows[0];
      await db.query(
        `INSERT INTO account_invoices (account_id, kind, plan, description, amount_cents, period_start, period_end, due_at, created_by)
         VALUES ($1, 'cycle', $2, $3, $4, $5, $6, $5, $7)`,
        [account.id, plan, description, price, period.period_start, period.period_end, me],
      );
      await auditAccount(db, req, clinics, account.id, 'account.subscription_activated', { via: 'card', plan, firstChargeAt: iso(period.period_start) });
      return { scheduled: iso(period.period_start) };
    }
    const invoice = (
      await db.query<{ id: string }>(
        `INSERT INTO account_invoices (account_id, kind, plan, description, amount_cents, due_at, created_by)
         VALUES ($1, 'subscription', $2, $3, $4, now(), $5) RETURNING id`,
        [account.id, plan, description, price, me],
      )
    ).rows[0];
    return { invoiceId: invoice.id };
  });
  if ('scheduled' in step) return { status: 'scheduled', plan, firstChargeAt: step.scheduled ?? null };
  const r = await chargeInvoiceNow(me, step.invoiceId);
  if (r.outcome === 'paid') return { status: 'active', plan };
  if (r.outcome === 'pending') return { status: 'pending', plan };
  throw paymentDeclined(r.reason);
}

/** Cartão novo verificado: passa a ser o da conta e as faturas recusadas são cobradas de novo, na hora. */
async function completeCardChange(req: FastifyRequest, card: CardDetails & { holderName: string }, verifiedBy: 'zero_auth' | '3ds') {
  const me = auth(req).userId;
  const pending = await inAccount(req, async (db, account) => {
    if (!account.responsible) throw forbidden('Só quem responde pela assinatura troca o cartão.');
    const clinics = await clinicIds(db, account.id);
    await storeCard(db, account.id, me, card, verifiedBy);
    await auditAccount(db, req, clinics, account.id, 'account.payment_method_changed', { brand: card.brand, last4: card.last4 });
    return (
      await db.query<{ id: string }>(
        "SELECT id FROM account_invoices WHERE account_id = $1 AND status IN ('failed', 'uncollectible') ORDER BY number",
        [account.id],
      )
    ).rows.map((r) => r.id);
  });
  let paid = 0;
  let reason: string | null = null;
  for (const id of pending) {
    const r = await chargeInvoiceNow(me, id);
    if (r.outcome === 'paid') paid += 1;
    else reason = r.reason ?? reason;
  }
  return { ok: true, retried: pending.length, paid, reason };
}

export async function billingRoutes(app: FastifyInstance) {
  // O que a tela precisa para tokenizar o cartão (no simulado, também os cartões de teste).
  app.get('/api/payments/config', { preHandler: authed }, async () => getGateway().publicConfig());

  // Forma de pagamento, dados de cobrança e faturas. Qualquer Master da conta vê.
  app.get('/api/workspace/accounts/:accountId/billing', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => {
      const profile = (
        await db.query('SELECT name, document, email, phone, address, updated_at AS "updatedAt" FROM account_billing_profiles WHERE account_id = $1', [account.id])
      ).rows[0] ?? null;
      // Sugestão para o primeiro preenchimento: os dados da clínica.
      const suggestion = profile ? null : (
        await db.query(
          `SELECT coalesce(nullif(btrim(legal_name), ''), name) AS name, coalesce(cnpj, '') AS document, coalesce(email, '') AS email,
                  coalesce(phone, '') AS phone, coalesce(address, '{}'::jsonb) AS address
             FROM accounts WHERE id = $1`,
          [account.id],
        )
      ).rows[0];
      const card = (
        await db.query(
          `SELECT brand, last4, exp_month AS "expMonth", exp_year AS "expYear", holder_name AS "holderName", created_at AS "since"
             FROM account_payment_methods WHERE account_id = $1 AND active`,
          [account.id],
        )
      ).rows[0] ?? null;
      const invoices = (
        await db.query(
          `SELECT id, number::int AS number, kind, plan, description, amount_cents AS "amountCents", status, due_at AS "dueAt",
                  paid_at AS "paidAt", attempts, next_attempt_at AS "nextAttemptAt", last_error AS "lastError",
                  period_start AS "periodStart", period_end AS "periodEnd"
             FROM account_invoices WHERE account_id = $1 ORDER BY number DESC LIMIT 50`,
          [account.id],
        )
      ).rows;
      return { collection: account.collection, retryDays: RETRY_DAYS, profile, suggestion: suggestion ?? null, card, invoices };
    }),
  );

  // Dados de cobrança (titular). Só o responsável.
  app.put('/api/workspace/accounts/:accountId/billing/profile', { preHandler: authed }, async (req) => {
    const body = billingProfileInput.parse(req.body);
    return inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura altera os dados de cobrança.');
      await saveProfile(db, account.id, auth(req).userId, body);
      await auditAccount(db, req, await clinicIds(db, account.id), account.id, 'account.billing_profile_updated', {});
      return { ok: true };
    });
  });

  // Checkout: dados do titular + cartão tokenizado + plano.
  app.post(
    '/api/workspace/accounts/:accountId/checkout',
    { preHandler: [...authed, rateLimit(RULES.cardAttempt, (req) => req.auth?.userId ?? null)] },
    async (req, reply) => {
      const body = z.object({ plan: planInput, profile: billingProfileInput, card: cardInput }).parse(req.body);
      const gateway = getGateway();
      const customer = await inAccount(req, async (db, account) => {
        assertCanSubscribe(account);
        if ((await clinicIds(db, account.id)).length === 0) throw conflict('Cadastre a clínica antes de assinar.');
        await saveProfile(db, account.id, auth(req).userId, body.profile);
        return customerOf(db, account.id);
      });
      const v = await gateway.verifyCard(body.card, customer!);
      if (v.status === 'declined') throw cardDeclined(v.reason);
      const card = { ...v.card, holderName: body.card.holderName };
      if (v.status === 'requires_action') {
        const id = await inAccount(req, async (db, account) =>
          (
            await db.query<{ id: string }>(
              `INSERT INTO account_checkouts (account_id, purpose, plan, provider, challenge_ref, card, created_by)
               VALUES ($1, 'subscribe', $2, $3, $4, $5, $6) RETURNING id`,
              [account.id, body.plan, gateway.name, v.challengeRef, card, auth(req).userId],
            )
          ).rows[0].id,
        );
        reply.code(202);
        return { status: 'requires_action' as const, checkoutId: id, challenge: v.challenge satisfies Challenge };
      }
      return completeSubscription(req, body.plan, card, 'zero_auth');
    },
  );

  // Resultado da autenticação do banco (3DS) de um checkout ou de uma troca de cartão.
  app.post('/api/workspace/accounts/:accountId/checkout/:checkoutId/confirm', { preHandler: authed }, async (req) => {
    const { checkoutId } = z.object({ checkoutId: z.string().uuid() }).parse(req.params);
    const payload = z.object({ approved: z.boolean().optional() }).passthrough().parse(req.body ?? {});
    const co = await inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura confirma o pagamento.');
      const row = (
        await db.query<{ id: string; purpose: 'subscribe' | 'card_change'; plan: string | null; challenge_ref: string; card: CardDetails & { holderName: string }; status: string; expired: boolean }>(
          'SELECT id, purpose, plan, challenge_ref, card, status, expires_at <= now() AS expired FROM account_checkouts WHERE id = $1 AND account_id = $2 FOR UPDATE',
          [checkoutId, account.id],
        )
      ).rows[0];
      if (!row) throw notFound('Pagamento não encontrado');
      if (row.status !== 'requires_action') throw conflict('Este pagamento já foi concluído. Recomece, se precisar.');
      if (row.expired) {
        await db.query("UPDATE account_checkouts SET status = 'failed' WHERE id = $1", [row.id]);
        throw conflict('A autenticação expirou. Recomece o pagamento.');
      }
      return row;
    });
    const r = await getGateway().confirmChallenge(co.challenge_ref, payload);
    await inAccount(req, async (db) => {
      await db.query('UPDATE account_checkouts SET status = $2 WHERE id = $1', [co.id, r.status === 'verified' ? 'completed' : 'failed']);
    });
    if (r.status === 'declined') throw cardDeclined(r.reason);
    if (co.purpose === 'card_change') return completeCardChange(req, co.card, '3ds');
    if (!isPlan(co.plan)) throw conflict('Plano desconhecido.');
    return completeSubscription(req, co.plan, co.card, '3ds');
  });

  // Trocar o cartão. Faturas recusadas são cobradas de novo na hora.
  app.post(
    '/api/workspace/accounts/:accountId/payment-method',
    { preHandler: [...authed, rateLimit(RULES.cardAttempt, (req) => req.auth?.userId ?? null)] },
    async (req, reply) => {
      const body = z.object({ card: cardInput }).parse(req.body);
      const gateway = getGateway();
      const customer = await inAccount(req, async (db, account) => {
        if (!account.responsible) throw forbidden('Só quem responde pela assinatura troca o cartão.');
        if (account.billingStatus !== 'active' && account.suspensionReason !== 'nonpayment') {
          throw conflict('O cartão é cadastrado ao assinar.');
        }
        const c = await customerOf(db, account.id);
        if (!c) throw conflict('Preencha os dados de cobrança antes de cadastrar o cartão.');
        return c;
      });
      const v = await gateway.verifyCard(body.card, customer);
      if (v.status === 'declined') throw cardDeclined(v.reason);
      const card = { ...v.card, holderName: body.card.holderName };
      if (v.status === 'requires_action') {
        const id = await inAccount(req, async (db, account) =>
          (
            await db.query<{ id: string }>(
              `INSERT INTO account_checkouts (account_id, purpose, provider, challenge_ref, card, created_by)
               VALUES ($1, 'card_change', $2, $3, $4, $5) RETURNING id`,
              [account.id, gateway.name, v.challengeRef, card, auth(req).userId],
            )
          ).rows[0].id,
        );
        reply.code(202);
        return { status: 'requires_action' as const, checkoutId: id, challenge: v.challenge };
      }
      return completeCardChange(req, card, 'zero_auth');
    },
  );

  // Avisos do provedor. Sem sessão nem cabeçalho do aplicativo: valem a assinatura do aviso e o id único do evento.
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.post('/api/payments/webhooks/:provider', async (req, reply) => {
      const { provider } = z.object({ provider: z.string().max(40) }).parse(req.params);
      const gateway = getGateway();
      if (provider !== gateway.name) throw notFound('Provedor desconhecido');
      const raw = typeof req.body === 'string' ? req.body : '';
      const event = gateway.parseWebhook(raw, req.headers);
      if (!event) {
        req.log.warn({ provider }, 'aviso de pagamento com assinatura inválida');
        return reply.code(401).send({ code: 'INVALID_SIGNATURE', message: 'Assinatura do aviso inválida' });
      }
      const inserted = (
        await getPool().query<{ id: number }>(
          `INSERT INTO payment_webhook_events (provider, event_id, type, payload) VALUES ($1, $2, $3, $4)
           ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
          [provider, event.id, event.type, raw],
        )
      ).rows[0];
      if (!inserted) return { ok: true, duplicate: true };
      const result = event.type === 'charge.succeeded' ? 'paid' : event.type === 'charge.failed' ? 'failed' : event.type === 'charge.pending' ? 'pending' : null;
      let outcome: string = 'ignored';
      if (result && event.invoiceId && /^[0-9a-f-]{36}$/i.test(event.invoiceId)) {
        try {
          outcome = await recordChargeResult(event.invoiceId, result, event.chargeRef, event.reason);
        } catch (err) {
          if ((err as { code?: string }).code !== 'P0002') throw err;
          outcome = 'unknown_invoice';
        }
      }
      await getPool().query('UPDATE payment_webhook_events SET processed_at = now(), outcome = $2 WHERE id = $1', [inserted.id, outcome]);
      return { ok: true, outcome };
    });
  });
}

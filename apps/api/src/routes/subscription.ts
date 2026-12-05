import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { auth, authed } from '../http/context.js';
import { conflict, forbidden } from '../http/errors.js';
import { INCLUDED_CLINICS, isPlan, monthlyPrice, PLAN_CHANGE_REASONS, PLAN_LABEL, PLAN_PRICE_CENTS, PLANS, TRIAL_DAYS } from '../domain/entitlements.js';
import { getMailer } from '../services/mailer.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { passwordInput } from './auth.js';
import { assertWritable, auditAccount, clinicIds, confirmOwnPassword, inAccount } from './workspace.js';

/**
 * Assinatura da conta (Workspace · Plano e assinatura), ainda sem meio de pagamento integrado.
 *
 * - "Assinar agora" registra o PEDIDO; a operação do Fichaclin combina o pagamento e ativa a conta
 *   (comando account:subscription). Nenhuma cobrança é feita por aqui.
 * - Trocar de plano, cancelar e desistir do cancelamento são de quem responde pela assinatura. O banco confere de
 *   novo em cada função (migração 018); aqui a conferência serve para a mensagem certa.
 * - Qualquer Master da conta vê a assinatura e o histórico.
 * - Cada mudança fica na auditoria de todas as clínicas da conta e no histórico da assinatura.
 */
const planInput = z.enum(PLANS, { errorMap: () => ({ message: 'Escolha o plano Simples ou o Max' }) });
const byUser = (req: FastifyRequest) => req.auth?.userId ?? null;
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/** Avisa a operação do pedido de assinatura. Só com provedor de e-mail e destino configurados; nunca simula. */
async function notifyRequest(req: FastifyRequest, p: { accountId: string; accountName: string; plan: string; ownerName: string; ownerEmail: string }) {
  const mailer = getMailer();
  const to = config.contactEmail;
  if (!mailer || !to) return false;
  try {
    await mailer.send({
      to,
      subject: `Pedido de assinatura: ${p.accountName} (plano ${isPlan(p.plan) ? PLAN_LABEL[p.plan] : p.plan})`,
      text: [
        'Um cliente pediu a assinatura pelo Workspace.',
        '',
        `Conta: ${p.accountName}`,
        `Identificador da conta: ${p.accountId}`,
        `Plano pedido: ${isPlan(p.plan) ? PLAN_LABEL[p.plan] : p.plan}`,
        `Responsável pela assinatura: ${p.ownerName} <${p.ownerEmail}>`,
        '',
        'Depois de combinar o pagamento, ative a conta:',
        `npm run account:subscription -- activate --account ${p.accountId}`,
      ].join('\n'),
    });
    return true;
  } catch (err) {
    req.log.error({ err: (err as Error).message }, 'falha ao avisar a operação do pedido de assinatura');
    return false;
  }
}

export async function subscriptionRoutes(app: FastifyInstance) {
  // Situação da assinatura, valor mensal e histórico.
  app.get('/api/workspace/accounts/:accountId/subscription', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => {
      const clinics = (await clinicIds(db, account.id)).length;
      const events = (
        await db.query(
          `SELECT e.id::int AS id, e.kind, e.plan, e.amount_cents AS "amountCents", e.period_start AS "periodStart",
                  e.period_end AS "periodEnd", e.details, e.created_at AS "createdAt", u.name AS "createdByName"
             FROM account_billing_events e LEFT JOIN users u ON u.id = e.created_by
            WHERE e.account_id = $1 ORDER BY e.id DESC LIMIT 100`,
          [account.id],
        )
      ).rows;
      return {
        plan: account.plan,
        billingStatus: account.billingStatus,
        suspensionReason: account.suspensionReason,
        trialEndsAt: account.trialEndsAt,
        trialDaysLeft: account.trialDaysLeft,
        responsible: account.responsible,
        period: account.periodEnd ? { start: account.periodStart, end: account.periodEnd } : null,
        pendingPlan: account.pendingPlan,
        cancelAtPeriodEnd: account.cancelAtPeriodEnd,
        request: account.request,
        clinics,
        includedClinics: INCLUDED_CLINICS,
        monthly: isPlan(account.plan) ? monthlyPrice(account.plan, clinics) : null,
        events,
      };
    }),
  );

  // "Assinar agora": registra o pedido de assinatura. Conta sem plano recebe o plano pedido e começa o teste
  // (uma vez por conta), para ser usada enquanto o pagamento é combinado.
  app.post('/api/workspace/accounts/:accountId/subscription/request', { preHandler: authed }, async (req) => {
    const body = z.object({ plan: planInput }).parse(req.body);
    const info = await inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura pode assinar.');
      if (account.billingStatus === 'active') throw conflict('A conta já tem assinatura ativa.');
      if (account.billingStatus === 'suspended' && !['plan_required', 'trial_expired', 'canceled'].includes(account.suspensionReason ?? '')) {
        throw conflict('A conta está suspensa. Para regularizar, fale com o suporte.');
      }
      const clinics = await clinicIds(db, account.id);
      // Conta nova (sem unidade): a assinatura vem depois do cadastro da clínica (POST .../onboarding).
      if (clinics.length === 0) throw conflict('Cadastre a clínica antes de assinar.');
      await db.query('SELECT request_account_subscription($1, $2, $3)', [account.id, body.plan, TRIAL_DAYS]);
      await auditAccount(db, req, clinics, account.id, 'account.subscription_requested', { plan: body.plan });
      const owner = (await db.query<{ name: string; email: string }>('SELECT name, email::text AS email FROM users WHERE id = $1', [auth(req).userId])).rows[0];
      return { accountId: account.id, accountName: account.name, ownerName: owner.name, ownerEmail: owner.email };
    });
    const notified = await notifyRequest(req, { ...info, plan: body.plan });
    return { ok: true, plan: body.plan, notified };
  });

  // Troca de plano. Para o plano maior vale na hora (com o proporcional do ciclo); para o menor, no ciclo seguinte.
  // Em teste, a troca é livre. Pedir o plano atual quando há troca agendada desfaz o agendamento.
  // Na ida para o plano menor a tela pergunta o motivo (opcional): fica no histórico da assinatura e na auditoria.
  app.post('/api/workspace/accounts/:accountId/subscription/plan', { preHandler: authed }, async (req) => {
    const body = z.object({
      plan: planInput,
      reason: z.enum(PLAN_CHANGE_REASONS).optional(),
      reasonNote: z.string().trim().max(500, 'O comentário pode ter até 500 caracteres').optional(),
    }).parse(req.body);
    return inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura muda o plano.');
      if (!isPlan(account.plan)) throw conflict('A conta ainda não tem plano. Escolha o plano para começar.');
      assertWritable(account);
      if (account.plan === body.plan && !account.pendingPlan) throw conflict(`A conta já está no plano ${PLAN_LABEL[body.plan]}.`);
      const clinics = await clinicIds(db, account.id);
      const diff = PLAN_PRICE_CENTS[body.plan] - PLAN_PRICE_CENTS[account.plan];
      // O motivo só vale para a ida ao plano menor.
      const why: { reason?: string; reasonNote?: string } =
        diff < 0 ? { ...(body.reason ? { reason: body.reason } : {}), ...(body.reasonNote ? { reasonNote: body.reasonNote } : {}) } : {};
      const r = (
        await db.query<{ effect: 'immediate' | 'next_cycle' | 'kept'; amount_cents: number | null; effective_at: Date }>(
          'SELECT * FROM change_account_plan($1, $2, $3, $4, $5)',
          [account.id, body.plan, diff, why.reason ?? null, why.reasonNote ?? null],
        )
      ).rows[0];
      await auditAccount(db, req, clinics, account.id, 'account.plan_changed', {
        from: account.plan, to: body.plan, effect: r.effect, amountCents: r.amount_cents, ...why,
      });
      return { ok: true, plan: body.plan, effect: r.effect, amountCents: r.amount_cents, effectiveAt: iso(r.effective_at) };
    });
  });

  // Cancelamento: só o responsável, confirmando com a senha. A assinatura segue ativa até o fim do período pago;
  // depois a conta fica somente leitura. Nenhum dado é apagado.
  app.post(
    '/api/workspace/accounts/:accountId/subscription/cancel',
    { preHandler: [...authed, rateLimit(RULES.passwordChange, byUser)] },
    async (req) => {
      const body = z.object({ password: passwordInput.min(1) }).parse(req.body);
      await confirmOwnPassword(req, body.password, 'account.cancel_denied');
      return inAccount(req, async (db, account) => {
        if (!account.responsible) throw forbidden('Só quem responde pela assinatura pode cancelá-la.');
        if (account.billingStatus !== 'active') throw conflict('Só uma assinatura ativa pode ser cancelada.');
        const clinics = await clinicIds(db, account.id);
        const endsAt = iso((await db.query<{ ends_at: Date | null }>('SELECT set_account_cancellation($1, true) AS ends_at', [account.id])).rows[0].ends_at);
        if (!account.cancelAtPeriodEnd) await auditAccount(db, req, clinics, account.id, 'account.cancel_requested', { endsAt });
        return { ok: true, endsAt };
      });
    },
  );

  // Desistir do cancelamento, enquanto o período pago não terminou.
  app.post('/api/workspace/accounts/:accountId/subscription/resume', { preHandler: authed }, async (req) =>
    inAccount(req, async (db, account) => {
      if (!account.responsible) throw forbidden('Só quem responde pela assinatura pode mantê-la.');
      if (account.billingStatus !== 'active' || !account.cancelAtPeriodEnd) throw conflict('Não há cancelamento pedido para esta assinatura.');
      const clinics = await clinicIds(db, account.id);
      await db.query('SELECT set_account_cancellation($1, false)', [account.id]);
      await auditAccount(db, req, clinics, account.id, 'account.cancel_undone', {});
      return { ok: true };
    }),
  );
}

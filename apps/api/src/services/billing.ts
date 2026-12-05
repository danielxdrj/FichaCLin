import type { FastifyBaseLogger } from 'fastify';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import type { ChargeResult, Customer } from './payments/gateway.js';
import { getGateway, RETRY_DAYS } from './payments/index.js';

/**
 * Cobrança das faturas no cartão da conta (migração 022). A reserva da fatura, o cartão e o resultado ficam no
 * banco (funções billing_*); aqui fica só a conversa com o provedor, fora de qualquer transação.
 */
interface Claimed {
  invoice_id: string;
  account_id: string;
  amount_cents: number;
  description: string;
  attempts: number;
  provider: string;
  provider_ref: string;
}

export type ChargeOutcome = 'paid' | 'pending' | 'declined' | 'retry' | 'suspended' | 'ignored' | 'busy';

async function callProvider(c: Claimed, customer: Customer | null): Promise<ChargeResult> {
  try {
    return await getGateway().charge({
      providerRef: c.provider_ref, amountCents: c.amount_cents, description: c.description,
      // Uma chave por tentativa: repetir a mesma tentativa nunca cobra duas vezes.
      idempotencyKey: `${c.invoice_id}:${c.attempts + 1}`, invoiceId: c.invoice_id, customer,
    });
  } catch (err) {
    return { status: 'failed', chargeRef: null, reason: `Falha de comunicação com o provedor de pagamento. ${(err as Error).message}`.trim() };
  }
}

/** Cobra agora uma fatura da conta, em nome do responsável pela assinatura (assinar, migrar de plano, trocar o cartão). */
export async function chargeInvoiceNow(userId: string, invoiceId: string): Promise<{ outcome: ChargeOutcome; reason: string | null }> {
  const claimed = await withTenant({ userId }, async (db) => {
    const c = (await db.query<Claimed>('SELECT * FROM billing_claim_invoice($1)', [invoiceId])).rows[0];
    if (!c) return null;
    const p = (await db.query<Customer>('SELECT name, document, email FROM account_billing_profiles WHERE account_id = $1', [c.account_id])).rows[0];
    return { c, customer: p ?? null };
  });
  if (!claimed) return { outcome: 'busy', reason: null };
  const r = await callProvider(claimed.c, claimed.customer);
  const reason = r.status === 'failed' ? r.reason : null;
  const outcome = await withTenant({ userId }, async (db) =>
    (await db.query<{ o: ChargeOutcome }>('SELECT billing_record_charge($1, $2, $3, $4, $5) AS o', [invoiceId, r.status, r.chargeRef, reason, RETRY_DAYS])).rows[0].o,
  );
  return { outcome, reason };
}

/** Resultado vindo de um aviso do provedor (já conferido). */
export async function recordChargeResult(invoiceId: string, result: 'paid' | 'failed' | 'pending', chargeRef: string | null, reason: string | null): Promise<ChargeOutcome> {
  return (
    await getPool().query<{ o: ChargeOutcome }>('SELECT billing_record_charge($1, $2, $3, $4, $5) AS o', [invoiceId, result, chargeRef, reason, RETRY_DAYS])
  ).rows[0].o;
}

/**
 * Rotina: cobra as faturas vencidas das contas pagas no cartão, e as que chegaram à data da nova tentativa
 * (1, 3 e 7 dias depois do vencimento). Sem sucesso na última, a conta fica suspensa por inadimplência.
 */
export async function runInvoiceCharges(log?: FastifyBaseLogger, limit = 20): Promise<number> {
  try {
    const { rows } = await getPool().query<Claimed>('SELECT * FROM billing_claim_due_invoices($1)', [limit]);
    for (const c of rows) {
      const r = await callProvider(c, null);
      const outcome = await recordChargeResult(c.invoice_id, r.status, r.chargeRef, r.status === 'failed' ? r.reason : null);
      if (log && outcome !== 'paid') log.warn({ invoice: c.invoice_id, outcome }, 'cobrança de fatura não aprovada');
    }
    if (rows.length && log) log.info(`${rows.length} fatura(s) cobrada(s) no cartão`);
    return rows.length;
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na rotina de cobrança das faturas');
    return 0;
  }
}

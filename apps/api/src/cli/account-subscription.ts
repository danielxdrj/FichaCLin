/**
 * Operação da assinatura pela equipe do Fichaclin, enquanto não há meio de pagamento integrado.
 *
 * O cliente pede a assinatura no Workspace ("Assinar agora"). A equipe combina o pagamento fora do sistema e,
 * com o pagamento confirmado, ativa a conta por aqui.
 *
 * Uso:
 *   npm run account:subscription -- requests
 *       Lista os pedidos de assinatura em aberto.
 *   npm run account:subscription -- activate --account <id-da-conta> [--plan simples|max] [--start 2026-12-10]
 *       Ativa a assinatura. Sem --plan, vale o plano do pedido (ou o que a conta já tem). Sem --start, o primeiro
 *       período pago começa agora, ou no fim do teste grátis se ele ainda não terminou (não se perdem dias).
 *   npm run account:subscription -- payment --account <id-da-conta> --amount 149,90 --ref "PIX de 10/12/2026"
 *       Registra no histórico um pagamento recebido.
 *
 * Tudo fica no histórico da assinatura (Workspace · Plano e assinatura) e a ativação, na auditoria de cada clínica.
 */
import pg from 'pg';
import { ownerConfig } from '../config.js';
import { isPlan, PLAN_LABEL } from '../domain/entitlements.js';
import { activateSubscription, listSubscriptionRequests, recordPayment } from '../services/subscription-admin.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const when = (d: Date) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(d);

/** "149,90", "149.90" ou "149" → centavos. */
function parseAmount(raw: string | undefined): number {
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec((raw ?? '').trim());
  if (!m) throw new Error('Informe --amount no formato 149,90.');
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

async function main() {
  const command = process.argv[2];
  const db = new pg.Client({ connectionString: ownerConfig.databaseUrl });
  await db.connect();
  try {
    if (command === 'requests') {
      const rows = await listSubscriptionRequests(db);
      if (!rows.length) return console.log('Nenhum pedido de assinatura em aberto.');
      for (const r of rows) {
        console.log(`${when(r.requestedAt)}  ${r.accountName}  (plano ${isPlan(r.plan) ? PLAN_LABEL[r.plan] : r.plan})`);
        console.log(`    conta ${r.accountId} · ${r.ownerName} <${r.ownerEmail}> · situação: ${r.billingStatus}`);
      }
      return;
    }
    const accountId = arg('account')?.trim();
    if (command === 'activate') {
      if (!accountId) throw new Error('Informe --account <id-da-conta>.');
      const plan = arg('plan')?.trim();
      if (plan !== undefined && !isPlan(plan)) throw new Error('Em --plan, use simples ou max.');
      const startRaw = arg('start')?.trim();
      const start = startRaw ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(startRaw) ? `${startRaw}T00:00:00-03:00` : startRaw) : undefined;
      if (start && Number.isNaN(start.getTime())) throw new Error('Em --start, use a data no formato 2026-12-10.');
      const r = await activateSubscription(db, accountId, { plan: plan as 'simples' | 'max' | undefined, start });
      console.log(`Assinatura de "${r.accountName}" ativa no plano ${PLAN_LABEL[r.plan]}.`);
      console.log(`Primeiro período: de ${when(r.periodStart)} a ${when(r.periodEnd)}.`);
      console.log(`Mensalidade: ${money(r.amountCents)}${r.amountComplete ? '' : ' + clínica(s) adicional(is) com valor a combinar'}.`);
      return;
    }
    if (command === 'payment') {
      if (!accountId) throw new Error('Informe --account <id-da-conta>.');
      const reference = arg('ref')?.trim();
      if (!reference || reference.length < 5) throw new Error('Informe em --ref como o pagamento foi recebido (mínimo de 5 caracteres).');
      const cents = parseAmount(arg('amount'));
      const name = await recordPayment(db, accountId, cents, reference);
      console.log(`Pagamento de ${money(cents)} registrado no histórico de "${name}".`);
      return;
    }
    throw new Error('Comando desconhecido. Use: requests, activate ou payment.');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});

import type { FastifyBaseLogger } from 'fastify';
import { runInvoiceCharges } from './billing.js';
import { SITE_CONTACT_RETENTION_DAYS } from './site-contacts.js';
import { getPool } from '../db/pool.js';
import { config } from '../config.js';
import { ADDITIONAL_CLINIC_PRICE_CENTS, INCLUDED_CLINICS, isPlan, PLAN_LABEL, PLAN_PRICE_CENTS } from '../domain/entitlements.js';
import { getMailer } from './mailer.js';

/**
 * Rotinas periódicas da API (sem agendador externo).
 *
 * Fim do período de teste: a cada 15 minutos, `expire_trials()` grava a passagem dos testes vencidos para
 * "suspenso (teste encerrado)", com auditoria, uma única vez por conta. A função é idempotente e segura
 * com várias réplicas (o UPDATE trava as linhas e reavalia a condição). Mesmo que a rotina atrase, a API já
 * trata o teste vencido como somente leitura em cada requisição (http/context.ts) — não há janela de uso indevido.
 *
 * Lembretes do teste: na mesma cadência, quem responde pela assinatura recebe um e-mail no 5º e outro no 7º dia
 * do teste (ver `runTrialReminders`).
 *
 * Virada do ciclo da assinatura: também a cada 15 minutos (ver `runSubscriptionCycles`).
 */
const TRIAL_EVERY_MS = 15 * 60_000;

export async function runTrialExpiration(log?: FastifyBaseLogger): Promise<number> {
  try {
    const { rows } = await getPool().query<{ n: number }>('SELECT expire_trials() AS n');
    if (rows[0].n && log) log.info(`período de teste encerrado em ${rows[0].n} conta(s)`);
    return rows[0].n;
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na rotina de fim do período de teste');
    return 0;
  }
}

interface TrialReminder {
  kind: 'trial_day5' | 'trial_day7';
  account_name: string;
  plan: string | null;
  trial_ends_at: Date;
  owner_name: string;
  owner_email: string;
}

const whenBr = (d: Date) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'long', timeStyle: 'short' }).format(d);

/** Texto do lembrete. Sem dado de paciente; só o nome da conta, o plano e a data de fim do teste. */
export function trialReminderMessage(r: TrialReminder): { to: string; subject: string; text: string } {
  const last = r.kind === 'trial_day7';
  const plan = isPlan(r.plan) ? ` do plano ${PLAN_LABEL[r.plan]}` : '';
  return {
    to: r.owner_email,
    subject: last ? 'Último dia do seu teste grátis do Fichaclin' : 'Seu teste grátis do Fichaclin está acabando',
    text: [
      `Olá, ${r.owner_name}.`,
      '',
      last
        ? `Hoje é o último dia do teste grátis${plan} da conta ${r.account_name}. Ele termina em ${whenBr(r.trial_ends_at)} (horário de Brasília).`
        : `O teste grátis${plan} da conta ${r.account_name} termina em ${whenBr(r.trial_ends_at)} (horário de Brasília).`,
      '',
      'Para continuar usando sem interrupção, assine pelo Workspace:',
      `${config.publicUrl}/workspace`,
      '',
      'Se o teste terminar sem assinatura, a conta fica somente leitura. Nenhum dado é apagado: a consulta e a exportação de todos os prontuários continuam disponíveis.',
      '',
      'Equipe Fichaclin',
    ].join('\n'),
  };
}

/**
 * Lembretes do teste grátis (5º e 7º dia). O banco marca cada aviso antes do envio (`claim_trial_reminders`,
 * migração 017): com várias réplicas, só uma envia. É um aviso de cortesia — se o envio falhar, a falha vai para
 * o log e o aviso não é repetido; a contagem do teste também aparece dentro do aplicativo. Sem provedor de e-mail
 * configurado, nada é marcado nem enviado.
 */
export async function runTrialReminders(log?: FastifyBaseLogger): Promise<number> {
  const mailer = getMailer();
  if (!mailer) return 0;
  let sent = 0;
  try {
    const { rows } = await getPool().query<TrialReminder>('SELECT * FROM claim_trial_reminders()');
    for (const r of rows) {
      try {
        await mailer.send(trialReminderMessage(r));
        sent += 1;
      } catch (err) {
        log?.error({ err: (err as Error).message, kind: r.kind }, 'falha ao enviar o lembrete do teste grátis');
      }
    }
    if (sent && log) log.info(`lembrete do teste grátis enviado para ${sent} conta(s)`);
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na rotina de lembretes do teste grátis');
  }
  return sent;
}

/**
 * Virada do ciclo mensal das assinaturas ativas (`roll_account_periods`, migração 018): encerra a assinatura
 * cancelada (somente leitura), aplica a troca agendada para o plano menor, abre o ciclo seguinte e registra a
 * mensalidade no histórico. Não cobra ninguém: enquanto não há meio de pagamento, a cobrança é feita pela operação.
 */
export async function runSubscriptionCycles(log?: FastifyBaseLogger): Promise<number> {
  try {
    const { rows } = await getPool().query<{ n: number }>('SELECT roll_account_periods($1, $2, $3, $4) AS n', [
      PLAN_PRICE_CENTS.simples, PLAN_PRICE_CENTS.max, ADDITIONAL_CLINIC_PRICE_CENTS, INCLUDED_CLINICS,
    ]);
    if (rows[0].n && log) log.info(`ciclo da assinatura virado em ${rows[0].n} conta(s)`);
    return rows[0].n;
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na rotina de virada do ciclo da assinatura');
    return 0;
  }
}

/** Apaga as mensagens do "Fale conosco" do site que passaram do prazo de guarda (migração 019). */
export async function runSiteContactPurge(log?: FastifyBaseLogger): Promise<number> {
  try {
    const { rows } = await getPool().query<{ n: number }>('SELECT purge_site_contacts($1) AS n', [SITE_CONTACT_RETENTION_DAYS]);
    if (rows[0].n && log) log.info(`${rows[0].n} mensagem(ns) do site apagada(s) pelo prazo de guarda`);
    return rows[0].n;
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na limpeza das mensagens do site');
    return 0;
  }
}

export function startJobs(log: FastifyBaseLogger): void {
  const tick = () => {
    void runTrialExpiration(log);
    void runTrialReminders(log);
    // A virada do ciclo cria a fatura da mensalidade; a cobrança vem logo depois.
    void runSubscriptionCycles(log).then(() => runInvoiceCharges(log));
    void runSiteContactPurge(log);
  };
  tick();
  setInterval(tick, TRIAL_EVERY_MS).unref();
}

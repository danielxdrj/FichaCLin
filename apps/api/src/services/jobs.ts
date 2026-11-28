import type { FastifyBaseLogger } from 'fastify';
import { getPool } from '../db/pool.js';

/**
 * Rotinas periódicas da API (sem agendador externo).
 *
 * Fim do período de teste: a cada 15 minutos, `expire_trials()` grava a passagem dos testes vencidos para
 * "suspenso (teste encerrado)", com auditoria, uma única vez por consultório. A função é idempotente e segura
 * com várias réplicas (o UPDATE trava as linhas e reavalia a condição). Mesmo que a rotina atrase, a API já
 * trata o teste vencido como somente leitura em cada requisição (http/context.ts) — não há janela de uso indevido.
 */
const TRIAL_EVERY_MS = 15 * 60_000;

export async function runTrialExpiration(log?: FastifyBaseLogger): Promise<number> {
  try {
    const { rows } = await getPool().query<{ n: number }>('SELECT expire_trials() AS n');
    if (rows[0].n && log) log.info(`período de teste encerrado em ${rows[0].n} consultório(s)`);
    return rows[0].n;
  } catch (err) {
    log?.error({ err: (err as Error).message }, 'falha na rotina de fim do período de teste');
    return 0;
  }
}

export function startJobs(log: FastifyBaseLogger): void {
  void runTrialExpiration(log);
  setInterval(() => void runTrialExpiration(log), TRIAL_EVERY_MS).unref();
}

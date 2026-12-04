import pg from 'pg';
import { config } from '../config.js';

// DATE vem como string 'YYYY-MM-DD' (evita deslocamento de fuso em datas de nascimento).
pg.types.setTypeParser(1082, (v) => v);

let pool: pg.Pool | null = null;

type PoolErrorLogger = (err: Error, where: 'ociosa' | 'em uso') => void;

let logPoolError: PoolErrorLogger = (err, where) => {
  console.error(`conexão ${where} com o banco caiu: ${err.message}`);
};

/** Troca o destino do aviso de conexão perdida (a API usa o log do servidor). */
export function setPoolErrorLogger(fn: PoolErrorLogger): void {
  logPoolError = fn;
}

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
      // Sem conexão livre em 10 s, a requisição falha em vez de ficar presa para sempre.
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      // Nenhuma consulta isolada pode prender o banco; transação esquecida aberta é encerrada.
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    // Banco reiniciado, failover ou rede cortada derrubam conexões abertas. Sem ouvinte, o Node trata o
    // evento 'error' como exceção não capturada e encerra a API. Com ele, a conexão é só descartada:
    // o pool abre outra na próxima requisição e a API volta sozinha quando o banco volta.
    pool.on('error', (err) => logPoolError(err, 'ociosa'));
    // Enquanto a conexão está emprestada (transação aberta, entre uma consulta e outra), o pool retira o
    // ouvinte dele; este fica na conexão a vida inteira. A consulta seguinte falha, vira erro da requisição,
    // e a conexão é descartada ao ser devolvida.
    pool.on('connect', (client) => {
      client.on('error', (err) => logPoolError(err, 'em uso'));
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) await pool.end();
  pool = null;
}

/**
 * Confere, ao subir, que a API usa um papel sujeito ao RLS (REQ-26): sem superusuário, sem BYPASSRLS
 * e sem ser dono de tabelas. Devolve os problemas encontrados (lista vazia = seguro).
 */
export async function dbRoleProblems(db: Pick<pg.Pool, 'query'> = getPool()): Promise<string[]> {
  const { rows } = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; owned: number }>(
    `SELECT r.rolsuper, r.rolbypassrls,
            (SELECT count(*) FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = current_user)::int AS owned
       FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const r = rows[0];
  const problems: string[] = [];
  if (!r) return ['papel do banco não encontrado'];
  if (r.rolsuper) problems.push('o papel do banco é SUPERUSER');
  if (r.rolbypassrls) problems.push('o papel do banco tem BYPASSRLS');
  if (r.owned > 0) problems.push(`o papel do banco é dono de ${r.owned} tabela(s)`);
  return problems;
}

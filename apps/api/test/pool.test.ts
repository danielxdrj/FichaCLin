import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, getPool, setPoolErrorLogger } from '../src/db/pool.js';

const OWNER_URL = 'postgres://fichaclin_owner:dev_owner_password@localhost:5434/fichaclin_test';

afterAll(async () => {
  await closePool();
});

/** Derruba, pelo lado do banco, a conexão de PID informado (o mesmo efeito de um reinício ou failover). */
async function terminate(pid: number): Promise<void> {
  const owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  try {
    await owner.query('SELECT pg_terminate_backend($1)', [pid]);
  } finally {
    await owner.end();
  }
}

const settle = () => new Promise((r) => setTimeout(r, 300));

describe('conexão com o banco derrubada não encerra a API', () => {
  it('conexão ociosa derrubada é descartada e a consulta seguinte funciona', async () => {
    const seen: string[] = [];
    setPoolErrorLogger((_err, where) => seen.push(where));
    const pool = getPool();
    const pid = (await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;

    await terminate(pid);
    await settle();

    expect(seen).toContain('ociosa');
    const again = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(again.rows[0].pid).not.toBe(pid);
  });

  it('conexão derrubada no meio de uma transação vira erro da consulta, não exceção solta', async () => {
    const seen: string[] = [];
    setPoolErrorLogger((_err, where) => seen.push(where));
    const pool = getPool();
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;

      // Cai enquanto a conexão está emprestada e sem consulta em andamento.
      await terminate(pid);
      await settle();

      expect(seen).toContain('em uso');
      await expect(client.query('SELECT 1')).rejects.toThrow();
    } finally {
      await client.query('ROLLBACK').catch((e) => { broken = e as Error; });
      client.release(broken);
    }

    // A conexão quebrada não volta ao pool: a próxima consulta abre outra.
    expect((await pool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
  });
});

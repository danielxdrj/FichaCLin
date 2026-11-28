import type { PoolClient } from 'pg';
import type { FastifyRequest } from 'fastify';
import { getPool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';

type Db = Pick<PoolClient, 'query'>;

/**
 * REQ-03: sem Termos de Uso e Política de Privacidade publicados não há o que aceitar,
 * então o cadastro de novas contas fica fechado (evita registrar aceite de documento inexistente).
 */
export async function assertLegalPublished(db: Db = getPool()): Promise<void> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(DISTINCT kind)::int AS n FROM legal_documents WHERE kind IN ('terms', 'privacy')",
  );
  if (rows[0].n < 2) {
    throw new HttpError(503, 'SIGNUP_UNAVAILABLE',
      'Cadastro indisponível no momento: os Termos de Uso e a Política de Privacidade ainda não foram publicados.');
  }
}

/** Registra o aceite das versões vigentes de Termos e Política (versão, data, IP e navegador). */
export async function acceptCurrentLegal(db: Db, userId: string, req: FastifyRequest): Promise<void> {
  await db.query(
    `INSERT INTO legal_acceptances (document_id, user_id, ip, user_agent)
     SELECT d.id, $1, $2, $3 FROM legal_documents d
      WHERE d.kind IN ('terms', 'privacy')
        AND d.version = (SELECT max(version) FROM legal_documents x WHERE x.kind = d.kind)`,
    [userId, req.ip, req.headers['user-agent'] ?? null],
  );
}

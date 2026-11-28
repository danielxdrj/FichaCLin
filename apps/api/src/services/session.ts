import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { getPool } from '../db/pool.js';
import { sha256 } from '../domain/hash.js';
import { config } from '../config.js';

export interface SessionRow {
  id: string;
  user_id: string;
  clinic_id: string | null;
  mfa_verified: boolean;
  mfa_required: boolean;
}

type Db = Pick<PoolClient, 'query'>;

/** Token opaco no cookie; só o hash fica no banco (sessão revogável). */
/** `mfaRequired` é decidido no login (2FA ativado pelo usuário ou exigido por consultório). */
export async function createSession(userId: string, ip: string, userAgent: string | undefined, mfaRequired = false) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.session.ttlHours * 3600_000);
  const { rows } = await getPool().query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, ip, user_agent, expires_at, mfa_required) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [userId, sha256(token), ip, userAgent ?? null, expires, mfaRequired],
  );
  return { token, sessionId: rows[0].id, expires };
}

export async function findSession(token: string): Promise<SessionRow | null> {
  const { rows } = await getPool().query<SessionRow>(
    `SELECT id, user_id, clinic_id, mfa_verified, mfa_required FROM sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

export async function updateSession(id: string, patch: { clinicId?: string | null; mfaVerified?: boolean }) {
  if (patch.clinicId !== undefined) {
    await getPool().query('UPDATE sessions SET clinic_id = $2 WHERE id = $1', [id, patch.clinicId]);
  }
  if (patch.mfaVerified !== undefined) {
    await getPool().query('UPDATE sessions SET mfa_verified = $2 WHERE id = $1', [id, patch.mfaVerified]);
  }
}

export async function revokeSession(id: string) {
  await getPool().query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [id]);
}

/** Encerra as sessões do usuário (todas, ou todas menos a atual). Devolve quantas foram encerradas. */
export async function revokeUserSessions(userId: string, exceptSessionId?: string, db: Db = getPool()): Promise<number> {
  const r = await db.query(
    'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND id IS DISTINCT FROM $2',
    [userId, exceptSessionId ?? null],
  );
  return r.rowCount ?? 0;
}

export async function countActiveSessions(userId: string): Promise<number> {
  const { rows } = await getPool().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()',
    [userId],
  );
  return rows[0].n;
}

/**
 * Eventos de segurança da conta (login, falhas, 2FA, senha). Sem dados de pacientes.
 * Falha ao registrar não derruba a operação principal de autenticação, mas fica no log técnico.
 */
export async function securityEvent(
  req: FastifyRequest,
  userId: string,
  event: string,
  metadata: Record<string, unknown> = {},
  db: Db = getPool(),
): Promise<void> {
  try {
    await db.query(
      'INSERT INTO security_events (user_id, event, ip, user_agent, metadata) VALUES ($1, $2, $3, $4, $5)',
      [userId, event, req.ip, req.headers['user-agent']?.slice(0, 300) ?? null, metadata],
    );
  } catch (err) {
    req.log.error({ err: (err as Error).message }, 'falha ao registrar evento de segurança');
  }
}

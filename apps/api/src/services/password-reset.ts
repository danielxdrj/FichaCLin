import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool } from '../db/pool.js';
import { sha256 } from '../domain/hash.js';
import { config } from '../config.js';

type Db = Pick<PoolClient, 'query'>;

/** Validade do link: curta quando vai por e-mail; maior quando o suporte entrega por canal verificado. */
export const RESET_TTL_MINUTES = { email: 60, suporte: 24 * 60 } as const;

/**
 * Cria um token de redefinição de senha (aleatório, 256 bits, uso único; só o hash fica no banco)
 * e devolve o link completo. Links anteriores ainda não usados do mesmo usuário deixam de valer.
 */
export async function createResetLink(userId: string, via: 'email' | 'suporte', ip: string | null, db: Db = getPool()): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    "UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()",
    [userId],
  );
  await db.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, created_via, ip, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
    [userId, sha256(token), via, ip, RESET_TTL_MINUTES[via]],
  );
  // Token no fragmento (#): o navegador não o envia ao servidor, então ele não aparece em log de proxy.
  return `${config.publicUrl}/redefinir-senha#token=${token}`;
}

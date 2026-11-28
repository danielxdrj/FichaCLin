import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { auth, requireMfa, requireSession } from '../http/context.js';
import { badRequest, unauthorized } from '../http/errors.js';
import { hashPassword, passwordProblems, verifyPassword } from '../services/password.js';
import { countTrustedDevices } from '../services/trusted-device.js';
import { countActiveSessions, revokeUserSessions, securityEvent } from '../services/session.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { inTransaction, lockedError, passwordInput, registerFailure, type UserRow } from './auth.js';
import { appearanceSchema } from '../domain/appearance.js';

/** "Minha conta": dados do próprio usuário, senha e sessões. Independe do consultório selecionado. */
export async function accountRoutes(app: FastifyInstance) {
  const base = [requireSession, requireMfa];

  app.get('/api/account', { preHandler: base }, async (req) => {
    const a = auth(req);
    const user = (await getPool().query<UserRow>('SELECT * FROM users WHERE id = $1', [a.userId])).rows[0];
    const recovery = (
      await getPool().query<{ n: number }>('SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [a.userId])
    ).rows[0].n;
    const events = (
      await getPool().query(
        `SELECT event, ip, created_at AS "createdAt", user_agent AS "userAgent"
           FROM security_events WHERE user_id = $1 ORDER BY id DESC LIMIT 15`,
        [a.userId],
      )
    ).rows;
    return {
      profile: { name: user.name, email: user.email, cro: user.cro },
      security: {
        mfaEnabled: user.totp_enabled,
        recoveryCodesLeft: user.totp_enabled ? recovery : 0,
        trustedDevices: user.totp_enabled ? await countTrustedDevices(a.userId) : 0,
        activeSessions: await countActiveSessions(a.userId),
      },
      events,
    };
  });

  // Nome e CRO (o CRO sai nos registros clínicos que a pessoa assinar daqui em diante; os antigos não mudam).
  app.put('/api/account/profile', { preHandler: base }, async (req) => {
    const a = auth(req);
    const body = z
      .object({
        name: z.string().trim().min(3, 'Informe seu nome completo').max(120),
        cro: z.string().trim().max(30).nullable().optional(),
      })
      .parse(req.body);
    await getPool().query('UPDATE users SET name = $2, cro = $3 WHERE id = $1', [a.userId, body.name, body.cro || null]);
    await securityEvent(req, a.userId, 'profile.updated');
    return { ok: true };
  });

  // Aparência pessoal (modo, paleta e menu): só da própria conta; não muda nada para o restante da equipe.
  app.put('/api/account/appearance', { preHandler: base }, async (req) => {
    const a = auth(req);
    const appearance = appearanceSchema.parse(req.body);
    await getPool().query('UPDATE users SET appearance = $2 WHERE id = $1', [a.userId, appearance]);
    return { ok: true, appearance };
  });

  // Troca de senha: exige a senha atual; encerra as outras sessões e os dispositivos lembrados.
  app.post(
    '/api/account/password',
    { preHandler: [...base, rateLimit(RULES.passwordChange, (r) => r.auth?.userId ?? null)] },
    async (req) => {
      const a = auth(req);
      const body = z.object({ currentPassword: passwordInput.min(1), newPassword: passwordInput }).parse(req.body);
      const user = (await getPool().query<UserRow>('SELECT * FROM users WHERE id = $1', [a.userId])).rows[0];
      if (user.locked_until && user.locked_until > new Date()) throw lockedError(user.locked_until);
      if (!(await verifyPassword(user.password_hash, body.currentPassword))) {
        await registerFailure(user.id);
        await securityEvent(req, user.id, 'password.change_failed');
        throw unauthorized('INVALID_CREDENTIALS', 'Senha atual incorreta');
      }
      const problem = passwordProblems(body.newPassword);
      if (problem) throw badRequest(problem);
      if (body.newPassword === body.currentPassword) throw badRequest('A nova senha precisa ser diferente da atual');
      const hash = await hashPassword(body.newPassword);
      // Tudo ou nada: senha nova, outras sessões encerradas e dispositivos lembrados esquecidos.
      const closed = await inTransaction(async (db) => {
        await db.query('UPDATE users SET password_hash = $2, failed_logins = 0 WHERE id = $1', [user.id, hash]);
        await db.query('UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
        return revokeUserSessions(user.id, a.sessionId, db);
      });
      await securityEvent(req, user.id, 'password.changed', { otherSessionsClosed: closed });
      return { ok: true, otherSessionsClosed: closed };
    },
  );

  app.post('/api/account/sessions/revoke-others', { preHandler: base }, async (req) => {
    const a = auth(req);
    const closed = await revokeUserSessions(a.userId, a.sessionId);
    await securityEvent(req, a.userId, 'sessions.revoked', { closed });
    return { ok: true, closed };
  });
}

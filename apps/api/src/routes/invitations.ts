import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import { auditFor, auth, guards, requireMfa, requirePermission, requireSession, requireTerms, requireWritable, tenant } from '../http/context.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../http/errors.js';
import { sha256 } from '../domain/hash.js';
import { ROLES, type Role } from '../domain/permissions.js';
import { hashPassword, passwordProblems } from '../services/password.js';
import { acceptCurrentLegal, assertLegalPublished } from '../services/legal.js';
import { securityEvent, updateSession } from '../services/session.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { emailSchema, passwordInput, startSession } from './auth.js';

/**
 * Convites para a equipe (REQ-22; corrige o S1 da auditoria de 28/11/2026).
 *
 * - O Master gera um link de uso único (7 dias). Só o hash do token fica no banco.
 * - O token vai no FRAGMENTO do link (/convite#<token>): o navegador não o envia ao servidor, então ele não
 *   aparece em log de proxy. A API recebe o token sempre no corpo de um POST.
 * - Quem ainda não tem conta cria a PRÓPRIA senha pelo link; quem já tem entra e aceita.
 *   O Master nunca define nem conhece a senha de outra pessoa, e ninguém é vinculado sem aceitar.
 * - O convite é para um e-mail: só a conta com aquele e-mail pode aceitá-lo.
 * - Nenhuma resposta diz se o e-mail já tem conta (a tela oferece os dois caminhos).
 * - Se o consultório exige 2FA, a sessão de quem entra pelo convite passa a exigir 2FA na hora.
 */
const INVITE_DAYS = 7;
const roleEnum = z.enum(ROLES);
const tokenBody = z.object({ token: z.string().min(20).max(200) });

interface InvitationRow {
  id: string;
  clinic_id: string;
  clinic_name: string;
  email: string;
  role: Role;
  name: string | null;
  cro: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

function status(inv: Pick<InvitationRow, 'accepted_at' | 'revoked_at' | 'expires_at'>) {
  if (inv.accepted_at) return 'aceito';
  if (inv.revoked_at) return 'revogado';
  if (new Date(inv.expires_at) <= new Date()) return 'expirado';
  return 'pendente';
}

/** Lê o convite pelo token (política RLS "by_token": só quem tem o link enxerga). */
async function loadByToken(db: PoolClient, token: string): Promise<InvitationRow | null> {
  await db.query("SELECT set_config('app.invite_token', $1, true)", [sha256(token)]);
  const { rows } = await db.query<InvitationRow>('SELECT * FROM clinic_invitations WHERE token_hash = $1', [sha256(token)]);
  return rows[0] ?? null;
}

function assertUsable(inv: InvitationRow | null): asserts inv is InvitationRow {
  if (!inv) throw notFound('Convite não encontrado. Peça um novo link a quem convidou você.');
  const s = status(inv);
  if (s !== 'pendente') {
    throw new HttpError(410, 'INVITATION_CLOSED', s === 'aceito' ? 'Este convite já foi usado.' : 'Este convite expirou ou foi cancelado. Peça um novo link.');
  }
}

/**
 * Cria ou reativa o vínculo e marca o convite como aceito, dentro do consultório do convite (RLS).
 * Devolve se o consultório exige 2FA (para a sessão de quem entrou passar a exigir também).
 */
async function join(db: PoolClient, req: FastifyRequest, inv: InvitationRow, userId: string): Promise<{ requireMfa: boolean }> {
  await db.query("SELECT set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)", [inv.clinic_id, userId]);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (clinic_id, user_id) DO UPDATE SET role = EXCLUDED.role, active = true, permissions = NULL
     RETURNING id`,
    [inv.clinic_id, userId, inv.role],
  );
  const accepted = await db.query(
    'UPDATE clinic_invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
    [inv.id, userId],
  );
  if (!accepted.rowCount) throw new HttpError(410, 'INVITATION_CLOSED', 'Este convite já foi usado.');
  // Dentista assina registros com CRO (REQ-19): o CRO do convite completa a conta que ainda não tem.
  if (inv.role === 'dentist') {
    const u = await db.query<{ cro: string | null }>('UPDATE users SET cro = coalesce(cro, $2) WHERE id = $1 RETURNING cro', [userId, inv.cro]);
    if (!u.rows[0]?.cro) throw badRequest('Para entrar como dentista, informe o seu CRO (REQ-19).');
  }
  await db.query(
    `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata, ip)
     VALUES ($1, $2, 'invitation.accept', 'membership', $3, $4, $5)`,
    [inv.clinic_id, userId, rows[0].id, { role: inv.role, invitationId: inv.id }, req.ip],
  );
  const c = await db.query<{ require_mfa: boolean }>('SELECT require_mfa FROM clinics WHERE id = $1', [inv.clinic_id]);
  return { requireMfa: Boolean(c.rows[0]?.require_mfa) };
}

export async function invitationRoutes(app: FastifyInstance) {
  // --- Lado do consultório (quem gerencia usuários) ---
  app.get('/api/invitations', { preHandler: guards(requirePermission('users:manage')) }, async (req) =>
    tenant(req, async (db) => {
      const { rows } = await db.query<InvitationRow & { created_by_name: string; created_at: Date }>(
        `SELECT i.*, u.name AS created_by_name FROM clinic_invitations i JOIN users u ON u.id = i.created_by
          ORDER BY i.created_at DESC LIMIT 100`,
      );
      return {
        invitations: rows.map((i) => ({
          id: i.id, email: i.email, role: i.role, name: i.name, createdAt: i.created_at, createdBy: i.created_by_name,
          expiresAt: i.expires_at, acceptedAt: i.accepted_at, revokedAt: i.revoked_at, status: status(i),
        })),
      };
    }),
  );

  app.post('/api/invitations', { preHandler: guards(requirePermission('users:manage'), requireWritable) }, async (req, reply) => {
    const body = z
      .object({
        email: emailSchema,
        role: roleEnum,
        name: z.string().trim().max(120).optional().nullable(),
        cro: z.string().trim().max(30).optional().nullable(),
      })
      .parse(req.body);
    if (body.role === 'dentist' && !body.cro) throw badRequest('Informe o CRO do dentista (REQ-19)');
    const a = auth(req);
    const token = randomBytes(32).toString('base64url');
    const result = await tenant(req, async (db) => {
      const member = await db.query(
        `SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.clinic_id = app_clinic_id() AND m.active AND u.email = $1`,
        [body.email],
      );
      if (member.rowCount) throw conflict('Esta pessoa já faz parte da equipe deste consultório.');
      // Limite de usuários do plano (quando houver): ativos + convites pendentes.
      if (a.limits.maxUsers !== null) {
        const used = (
          await db.query<{ n: number }>(
            `SELECT (SELECT count(*) FROM memberships WHERE clinic_id = app_clinic_id() AND active)
                  + (SELECT count(*) FROM clinic_invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS n`,
          )
        ).rows[0].n;
        if (Number(used) >= a.limits.maxUsers) {
          throw new HttpError(403, 'PLAN_LIMIT', `O plano do consultório permite até ${a.limits.maxUsers} usuários. Fale com o suporte.`);
        }
      }
      // Um convite aberto por e-mail: o anterior (vencido ou não) é cancelado e substituído.
      await db.query(
        'UPDATE clinic_invitations SET revoked_at = now(), revoked_by = $2 WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
        [body.email, a.userId],
      );
      const clinicName = (await db.query<{ name: string }>('SELECT name FROM clinics WHERE id = app_clinic_id()')).rows[0].name;
      const { rows } = await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO clinic_invitations (clinic_id, clinic_name, email, role, name, cro, token_hash, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9)) RETURNING id, expires_at`,
        [a.clinicId, clinicName, body.email, body.role, body.name || null, body.cro || null, sha256(token), a.userId, INVITE_DAYS],
      );
      // Auditoria sem o e-mail (minimização): o convite guarda os dados.
      await auditFor(req, db, { action: 'invitation.create', entity: 'invitation', entityId: rows[0].id, metadata: { role: body.role } });
      return rows[0];
    });
    reply.code(201);
    // O link aparece uma única vez para quem convidou (o banco guarda só o hash). Token no fragmento (#).
    return { id: result.id, expiresAt: result.expires_at, link: `${config.publicUrl}/convite#${token}` };
  });

  app.post('/api/invitations/:id/revoke', { preHandler: guards(requirePermission('users:manage'), requireWritable) }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const a = auth(req);
    return tenant(req, async (db) => {
      const r = await db.query(
        'UPDATE clinic_invitations SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL',
        [id, a.userId],
      );
      if (!r.rowCount) throw notFound('Convite não encontrado ou já encerrado');
      await auditFor(req, db, { action: 'invitation.revoke', entity: 'invitation', entityId: id });
      return { ok: true };
    });
  });

  // --- Lado de quem recebeu o link ---
  // POST (não GET): o token viaja no corpo e não aparece em URL nem em log de acesso.
  app.post('/api/invitations/lookup', { preHandler: rateLimit(RULES.tokenIp, (r) => r.ip) }, async (req) => {
    const { token } = tokenBody.parse(req.body);
    return withTenant({}, async (db) => {
      const inv = await loadByToken(db, token);
      if (!inv) throw notFound('Convite não encontrado. Peça um novo link a quem convidou você.');
      return {
        clinicName: inv.clinic_name, role: inv.role, email: inv.email, name: inv.name, cro: inv.cro,
        expiresAt: inv.expires_at, status: status(inv),
      };
    });
  });

  // Quem já tem conta: entra e aceita (a conta precisa ser a do e-mail convidado).
  app.post(
    '/api/invitations/accept',
    { preHandler: [requireSession, requireMfa, requireTerms, rateLimit(RULES.tokenIp, (r) => r.ip)] },
    async (req) => {
      const { token } = tokenBody.parse(req.body);
      const a = auth(req);
      const me = (await getPool().query<{ email: string }>('SELECT email FROM users WHERE id = $1', [a.userId])).rows[0];
      const { clinicId, requireMfa: clinicRequiresMfa } = await withTenant({ userId: a.userId }, async (db) => {
        const inv = await loadByToken(db, token);
        assertUsable(inv);
        if (inv.email !== me.email) {
          throw forbidden(`Este convite é para ${inv.email}. Entre com essa conta para aceitar.`, 'INVITATION_EMAIL_MISMATCH');
        }
        const r = await join(db, req, inv, a.userId);
        return { clinicId: inv.clinic_id, requireMfa: r.requireMfa };
      });
      await updateSession(a.sessionId, { clinicId });
      // O consultório exige 2FA e esta sessão ainda não passou por ele: passa a exigir agora.
      if (clinicRequiresMfa && !a.mfaVerified) {
        await getPool().query('UPDATE sessions SET mfa_required = true WHERE id = $1', [a.sessionId]);
      }
      await securityEvent(req, a.userId, 'invitation.accepted');
      return { ok: true, clinicId, mfaRequired: clinicRequiresMfa && !a.mfaVerified };
    },
  );

  // Quem ainda não tem conta: cria a própria senha e já entra no consultório.
  app.post('/api/invitations/register', { preHandler: rateLimit(RULES.tokenIp, (r) => r.ip) }, async (req, reply) => {
    const body = z
      .object({
        token: z.string().min(20).max(200),
        name: z.string().trim().min(3, 'Informe seu nome completo').max(120),
        cro: z.string().trim().max(30).optional().nullable(),
        password: passwordInput,
        acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Aceite os Termos de Uso e a Política de Privacidade' }) }),
      })
      .parse(req.body);
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest(problem);
    await assertLegalPublished();
    const passwordHash = await hashPassword(body.password);
    const { userId, clinicId, requireMfa: clinicRequiresMfa } = await withTenant({}, async (db) => {
      const inv = await loadByToken(db, body.token);
      assertUsable(inv);
      if (inv.role === 'dentist' && !(body.cro || inv.cro)) throw badRequest('Informe seu CRO (REQ-19)');
      const exists = await db.query('SELECT 1 FROM users WHERE email = $1', [inv.email]);
      if (exists.rowCount) {
        throw conflict('Não foi possível criar a conta com este convite. Se você já usa o Fichaclin, escolha "Já tenho conta" e entre com a sua senha.');
      }
      const uid = (
        await db.query<{ id: string }>(
          'INSERT INTO users (email, name, cro, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
          [inv.email, body.name, body.cro || inv.cro || null, passwordHash],
        )
      ).rows[0].id;
      await acceptCurrentLegal(db, uid, req);
      const r = await join(db, req, inv, uid);
      return { userId: uid, clinicId: inv.clinic_id, requireMfa: r.requireMfa };
    });
    // Consultório que exige 2FA: a primeira sessão já pede o cadastro do aplicativo autenticador.
    const sessionId = await startSession(reply, userId, req, clinicRequiresMfa);
    await updateSession(sessionId, { clinicId });
    await securityEvent(req, userId, 'account.created', { via: 'invitation' });
    reply.code(201);
    return { ok: true, clinicId, mfaRequired: clinicRequiresMfa };
  });
}

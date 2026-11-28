import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditFor, auth, guards, requirePermission, requireWritable, tenant } from '../http/context.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { effectivePermissions, PERMISSIONS, ROLE_DEFAULTS, type Role } from '../domain/permissions.js';

const roleEnum = z.enum(['owner', 'dentist', 'reception']);

/**
 * 08 — Usuários e papéis (REQ-22).
 * Novas pessoas entram por convite (routes/invitations.ts): o dono não define senha de ninguém.
 */
export async function userRoutes(app: FastifyInstance) {
  app.get('/api/users', { preHandler: guards(requirePermission('users:manage')) }, async (req) =>
    tenant(req, async (db) => {
      const { rows } = await db.query(
        `SELECT m.id AS "membershipId", m.role, m.permissions, m.active, u.id AS "userId", u.name, u.email, u.cro,
                u.totp_enabled AS "mfaEnabled"
           FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.clinic_id = $1 ORDER BY u.name`,
        [auth(req).clinicId],
      );
      return {
        users: rows.map((r) => ({ ...r, effectivePermissions: effectivePermissions(r.role, r.permissions) })),
        catalog: { permissions: PERMISSIONS, roleDefaults: ROLE_DEFAULTS },
      };
    }),
  );

  // Alterações de papel/permissão são auditadas com valor anterior e novo (REQ-22).
  app.patch('/api/memberships/:id', { preHandler: guards(requirePermission('users:manage'), requireWritable) }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({
        role: roleEnum.optional(),
        permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).nullable().optional(),
        active: z.boolean().optional(),
      })
      .parse(req.body);
    const a = auth(req);
    return tenant(req, async (db) => {
      // Só vínculos DESTE consultório (o RLS também permitiria enxergar o vínculo do próprio usuário em outro).
      const { rows } = await db.query<{ user_id: string; role: Role; permissions: string[] | null; active: boolean; cro: string | null }>(
        `SELECT m.user_id, m.role, m.permissions, m.active, u.cro
           FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.id = $1 AND m.clinic_id = app_clinic_id()`,
        [id],
      );
      const before = rows[0];
      if (!before) throw notFound();
      if (before.user_id === a.userId && ((body.role && body.role !== 'owner') || body.active === false)) {
        throw forbidden('Você não pode remover o seu próprio acesso de proprietário(a)');
      }
      if (body.role === 'dentist' && !before.cro) {
        throw badRequest('Para ser dentista, a pessoa precisa informar o CRO em Minha conta (REQ-19)');
      }
      const after = {
        role: body.role ?? before.role,
        permissions: body.permissions === undefined ? before.permissions : body.permissions,
        active: body.active ?? before.active,
      };
      await db.query(
        'UPDATE memberships SET role = $2, permissions = $3, active = $4 WHERE id = $1 AND clinic_id = app_clinic_id()',
        [id, after.role, after.permissions, after.active],
      );
      const action = before.role !== after.role ? 'membership.role_changed' : before.active !== after.active ? 'membership.active_changed' : 'membership.permissions_changed';
      await auditFor(req, db, {
        action, entity: 'membership', entityId: id,
        metadata: { before: { role: before.role, permissions: before.permissions, active: before.active }, after },
      });
      return { ok: true, effectivePermissions: effectivePermissions(after.role, after.permissions) };
    });
  });
}

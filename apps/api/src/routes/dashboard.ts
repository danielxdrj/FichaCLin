import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditFor, auth, guards, inClinic, requirePermission, requireWritable, tenant } from '../http/context.js';

/**
 * Painel inicial e primeiros passos (auditoria de 28/11/2026 — W4).
 * Tudo vem do banco, respeita o RLS e as permissões de quem vê:
 *  - agenda e pacientes só com `patients:read`;
 *  - rascunhos clínicos (só a contagem) só com `clinical:read`;
 *  - atividade recente só com `audit:read` (dono);
 *  - nenhum conteúdo clínico em nenhum caso.
 */
/** Nome de fuso IANA (ex.: America/Sao_Paulo, UTC). O Postgres valida o nome de fato. */
const TZ = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+){0,2}$/;

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/api/dashboard', { preHandler: inClinic }, async (req) => {
    const { tz } = z.object({ tz: z.string().regex(TZ).max(64).default('America/Sao_Paulo') }).parse(req.query);
    const a = auth(req);
    const can = (p: string) => a.permissions.includes(p as never);
    return tenant(req, async (db) => {
      // Limites do "hoje" calculados no banco, no fuso de quem está vendo.
      const day = (
        await db.query<{ start: Date; end: Date }>(
          `SELECT (date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1) AS start,
                  ((date_trunc('day', now() AT TIME ZONE $1) + interval '1 day') AT TIME ZONE $1) AS "end"`,
          [tz],
        )
      ).rows[0];

      let agenda = null;
      let patients = null;
      if (can('patients:read')) {
        const counts = (
          await db.query<Record<string, number>>(
            `SELECT count(*) FILTER (WHERE kind IN ('consulta', 'retorno') AND status <> 'cancelado')::int AS total,
                    count(*) FILTER (WHERE kind IN ('consulta', 'retorno') AND status = 'confirmado')::int AS confirmed,
                    count(*) FILTER (WHERE kind IN ('consulta', 'retorno') AND status = 'agendado')::int AS pending,
                    count(*) FILTER (WHERE kind IN ('consulta', 'retorno') AND status = 'concluido')::int AS done,
                    count(*) FILTER (WHERE status = 'faltou')::int AS "noShow",
                    count(*) FILTER (WHERE status = 'cancelado')::int AS cancelled
               FROM agenda_events WHERE starts_at >= $1 AND starts_at < $2`,
            [day.start, day.end],
          )
        ).rows[0];
        const upcoming = (
          await db.query(
            `SELECT e.id, e.kind, e.title, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.status,
                    e.patient_id AS "patientId", p.full_name AS "patientName", p.social_name AS "patientSocialName",
                    pu.name AS "professionalName"
               FROM agenda_events e LEFT JOIN patients p ON p.id = e.patient_id LEFT JOIN users pu ON pu.id = e.professional_id
              WHERE e.ends_at > now() AND e.starts_at < now() + interval '7 days' AND e.status IN ('agendado', 'confirmado')
              ORDER BY e.starts_at LIMIT 8`,
          )
        ).rows;
        const noShows30 = (
          await db.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM agenda_events WHERE status = 'faltou' AND starts_at >= now() - interval '30 days'",
          )
        ).rows[0].n;
        agenda = { today: counts, upcoming, noShows30 };
        patients = (
          await db.query(
            `SELECT count(*) FILTER (WHERE active)::int AS active,
                    count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS "new30",
                    count(*) FILTER (WHERE created_at >= $1)::int AS "newToday"
               FROM patients`,
            [day.start],
          )
        ).rows[0];
      }

      // Rascunhos do próprio profissional ainda não assinados: só quem são e quando (nunca o conteúdo).
      const clinical = can('clinical:read')
        ? {
            drafts: (
              await db.query<{ n: number }>('SELECT count(*)::int AS n FROM clinical_entries WHERE signed_at IS NULL AND author_id = $1', [a.userId])
            ).rows[0].n,
            items: (
              await db.query(
                `SELECT e.id, e.patient_id AS "patientId", p.full_name AS "patientName", e.kind, e.created_at AS "createdAt"
                   FROM clinical_entries e JOIN patients p ON p.id = e.patient_id
                  WHERE e.signed_at IS NULL AND e.author_id = $1 ORDER BY e.created_at DESC LIMIT 5`,
                [a.userId],
              )
            ).rows,
          }
        : null;

      const support = (
        await db.query<{ open: number; waiting: number }>(
          `SELECT count(*) FILTER (WHERE status IN ('aberta', 'em_analise', 'aguardando_cliente'))::int AS open,
                  count(*) FILTER (WHERE status = 'aguardando_cliente')::int AS waiting
             FROM support_tickets ${can('support:manage') ? '' : 'WHERE created_by = $1'}`,
          can('support:manage') ? [] : [a.userId],
        )
      ).rows[0];

      const activity = can('audit:read')
        ? (
            await db.query(
              `SELECT l.id, l.action, l.created_at AS "createdAt", u.name AS "userName", p.full_name AS "patientName", l.patient_id AS "patientId"
                 FROM audit_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN patients p ON p.id = l.patient_id
                WHERE l.action NOT IN ('session.enter_clinic', 'patient.view', 'clinical.view', 'odontogram.view', 'anamnesis.view')
                ORDER BY l.id DESC LIMIT 8`,
            )
          ).rows
        : null;

      return { today: { start: day.start, end: day.end, tz }, agenda, patients, clinical, support, activity };
    });
  });

  // Primeiros passos: progresso calculado a partir dos dados reais (não é um tutorial obrigatório).
  app.get('/api/onboarding', { preHandler: guards(requirePermission('clinic:manage')) }, async (req) =>
    tenant(req, async (db) => {
      const r = (
        await db.query<Record<string, boolean | Date | null>>(
          `SELECT
             (c.phone IS NOT NULL OR c.email IS NOT NULL) AND coalesce(c.address->>'city', '') <> ''
               AND c.tech_lead_cro IS NOT NULL AS clinic,
             EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                      WHERE m.clinic_id = c.id AND m.active AND m.role IN ('owner', 'dentist') AND u.cro IS NOT NULL) AS professionals,
             ((SELECT count(*) FROM memberships m WHERE m.clinic_id = c.id AND m.active) > 1
               OR EXISTS (SELECT 1 FROM clinic_invitations i WHERE i.revoked_at IS NULL)) AS team,
             EXISTS (SELECT 1 FROM patients) AS patient,
             EXISTS (SELECT 1 FROM anamnesis_responses) AS anamnesis,
             EXISTS (SELECT 1 FROM clinical_entries WHERE kind = 'odontogram') AS odontogram,
             EXISTS (SELECT 1 FROM agenda_events) AS appointment,
             c.onboarding_dismissed_at AS "dismissedAt"
           FROM clinics c WHERE c.id = app_clinic_id()`,
        )
      ).rows[0];
      const keys = ['clinic', 'professionals', 'team', 'patient', 'anamnesis', 'odontogram', 'appointment'] as const;
      const steps = keys.map((k) => ({ key: k, done: Boolean(r[k]) }));
      return { steps, done: steps.filter((s) => s.done).length, total: steps.length, dismissedAt: r.dismissedAt };
    }),
  );

  app.post('/api/onboarding/dismiss', { preHandler: guards(requirePermission('clinic:manage'), requireWritable) }, async (req) => {
    const { dismissed } = z.object({ dismissed: z.boolean().default(true) }).parse(req.body ?? {});
    return tenant(req, async (db) => {
      await db.query('UPDATE clinics SET onboarding_dismissed_at = $2 WHERE id = $1', [auth(req).clinicId, dismissed ? new Date() : null]);
      await auditFor(req, db, { action: 'clinic.onboarding', entity: 'clinic', entityId: auth(req).clinicId, metadata: { dismissed } });
      return { ok: true };
    });
  });
}

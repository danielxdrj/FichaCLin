import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditFor, auth, guards, requireFeature, requirePermission, requireWritable, tenant } from '../http/context.js';
import { getMailer } from '../services/mailer.js';

/**
 * Automações (plano Master): o proprietário liga ou desliga, de forma geral, o lembrete de consulta por e-mail e
 * por WhatsApp, e consulta o histórico de execução (para quem foi, quando e de qual consulta).
 * O envio é feito pelo executor das automações (services/automations.ts descreve o contrato); estas rotas
 * só guardam a escolha e mostram o histórico. Nada é simulado.
 */
export const AUTOMATIONS = ['lembrete_consulta'] as const;
export const CHANNELS = ['email', 'whatsapp'] as const;
const target = z.object({ automation: z.enum(AUTOMATIONS), channel: z.enum(CHANNELS) });

/** Provedor de envio disponível neste servidor (WhatsApp ainda não tem integração). */
function providerReady(channel: (typeof CHANNELS)[number]): boolean {
  return channel === 'email' ? getMailer() !== null : false;
}

export async function automationRoutes(app: FastifyInstance) {
  const manage = requirePermission('clinic:manage');

  app.get('/api/automations', { preHandler: guards(manage) }, async (req) => {
    const a = auth(req);
    const available = a.features.includes('automations');
    return tenant(req, async (db) => {
      const settings = (await db.query<{ automation: string; channel: string; enabled: boolean; updated_at: Date }>(
        'SELECT automation, channel, enabled, updated_at FROM clinic_automations',
      )).rows;
      const stats = (await db.query<{ automation: string; channel: string; last: Date; sent: number; failed: number }>(
        `SELECT automation, channel, max(created_at) AS last,
                count(*) FILTER (WHERE status = 'enviado')::int AS sent, count(*) FILTER (WHERE status = 'falhou')::int AS failed
           FROM automation_runs WHERE created_at > now() - interval '30 days' GROUP BY automation, channel`,
      )).rows;
      const items = AUTOMATIONS.flatMap((automation) => CHANNELS.map((channel) => {
        const s = settings.find((x) => x.automation === automation && x.channel === channel);
        const st = stats.find((x) => x.automation === automation && x.channel === channel);
        return {
          automation, channel, enabled: available && Boolean(s?.enabled), updatedAt: s?.updated_at ?? null,
          providerReady: providerReady(channel), lastRunAt: st?.last ?? null, sent30d: st?.sent ?? 0, failed30d: st?.failed ?? 0,
        };
      }));
      return { available, items };
    });
  });

  app.put('/api/automations/:automation/:channel', { preHandler: guards(manage, requireWritable, requireFeature('automations')) }, async (req) => {
    const { automation, channel } = target.parse(req.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const a = auth(req);
    return tenant(req, async (db) => {
      await db.query(
        `INSERT INTO clinic_automations (clinic_id, automation, channel, enabled, updated_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (clinic_id, automation, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [a.clinicId, automation, channel, enabled, a.userId],
      );
      await auditFor(req, db, { action: 'automation.toggle', entity: 'clinic', entityId: a.clinicId, metadata: { automation, channel, enabled } });
      return { ok: true, enabled };
    });
  });

  // Histórico de execução: cada linha leva à consulta (agenda) e ao paciente.
  app.get('/api/automations/:automation/:channel/runs', { preHandler: guards(manage) }, async (req) => {
    const { automation, channel } = target.parse(req.params);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return tenant(req, async (db) => {
      const { rows } = await db.query(
        `SELECT r.id, r.status, r.recipient, r.detail, r.created_at AS "createdAt", r.patient_id AS "patientId",
                p.full_name AS "patientName", r.agenda_event_id AS "eventId", e.title AS "eventTitle", e.starts_at AS "eventStartsAt"
           FROM automation_runs r
           LEFT JOIN patients p ON p.id = r.patient_id
           LEFT JOIN agenda_events e ON e.id = r.agenda_event_id
          WHERE r.automation = $1 AND r.channel = $2
          ORDER BY r.id DESC LIMIT $3`,
        [automation, channel, limit],
      );
      return { runs: rows };
    });
  });
}

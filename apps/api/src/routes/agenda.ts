import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { auditFor, auth, guards, requirePermission, requireWritable, tenant } from '../http/context.js';
import { badRequest, HttpError, notFound } from '../http/errors.js';

/**
 * Agenda do consultório.
 * - Conceito separado da auditoria: aqui ficam compromissos planejados, não o registro do que aconteceu.
 * - Sem permissão nova: agenda é atividade administrativa ligada ao cadastro de pacientes, então usa
 *   `patients:read` / `patients:write` (recepção agenda, mas continua sem acesso a dados clínicos — REQ-22).
 * - Isolamento por consultório via RLS (REQ-26). Sem exclusão: compromisso é cancelado.
 * - Conflito de horário (mesmo profissional ou mesmo paciente) é barrado pelo BANCO (migração 010), inclusive
 *   com gravações simultâneas; a API só traduz o erro e oferece uma checagem prévia para a tela avisar antes.
 * - Auditoria registra criação e alterações sem título nem observações (minimização — REQ-36).
 */
export const KINDS = ['consulta', 'retorno', 'compromisso', 'lembrete'] as const;
export const AGENDA_STATUSES = ['agendado', 'confirmado', 'concluido', 'cancelado', 'faltou'] as const;
/** Motivos de cancelamento (justificativa opcional, vai para a auditoria). "outro" aceita texto livre. */
export const CANCEL_REASONS = ['desmarcou', 'reagendamento', 'falta', 'profissional', 'imprevisto', 'outro'] as const;
const cancelReasonSchema = z.object({
  code: z.enum(CANCEL_REASONS),
  text: z.string().trim().max(300).optional().nullable(),
});
const MAX_RANGE_DAYS = 42;

const EVENT_COLUMNS = `e.id, e.kind, e.title, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.status, e.notes,
  e.patient_id AS "patientId", p.full_name AS "patientName", p.social_name AS "patientSocialName",
  e.professional_id AS "professionalId", pu.name AS "professionalName", e.updated_at AS "updatedAt"`;
const EVENT_FROM = `agenda_events e LEFT JOIN patients p ON p.id = e.patient_id LEFT JOIN users pu ON pu.id = e.professional_id`;

const eventSchema = z
  .object({
    kind: z.enum(KINDS),
    title: z.string().trim().min(2, 'Informe um título').max(120),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    patientId: z.string().uuid().nullable().optional(),
    professionalId: z.string().uuid().nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .refine((e) => new Date(e.endsAt) > new Date(e.startsAt), { message: 'O término deve ser depois do início', path: ['endsAt'] })
  .refine((e) => new Date(e.endsAt).getTime() - new Date(e.startsAt).getTime() <= 24 * 3600_000, {
    message: 'Um compromisso pode durar no máximo 24 horas', path: ['endsAt'],
  });

/** Paciente e profissional precisam ser do mesmo consultório (RLS) e o profissional precisa estar ativo. */
async function checkLinks(db: PoolClient, patientId?: string | null, professionalId?: string | null) {
  if (patientId) {
    const p = await db.query('SELECT active FROM patients WHERE id = $1', [patientId]);
    if (!p.rowCount) throw badRequest('Paciente não encontrado');
    if (!p.rows[0].active) throw badRequest('Paciente inativo: reative o cadastro antes de agendar');
  }
  if (professionalId) {
    const m = await db.query(
      "SELECT 1 FROM memberships WHERE user_id = $1 AND clinic_id = app_clinic_id() AND active AND role IN ('owner', 'dentist')",
      [professionalId],
    );
    if (!m.rowCount) throw badRequest('Profissional não encontrado neste consultório');
  }
}

async function loadEvent(db: PoolClient, id: string) {
  const { rows } = await db.query(`SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE e.id = $1`, [id]);
  if (!rows[0]) throw notFound('Compromisso não encontrado');
  return rows[0];
}

/** Mesmas regras do gatilho do banco, para a tela avisar antes de salvar. */
async function findConflicts(
  db: PoolClient,
  e: { startsAt: string; endsAt: string; professionalId?: string | null; patientId?: string | null; excludeId?: string | null },
) {
  if (!e.professionalId && !e.patientId) return [];
  const { rows } = await db.query(
    `SELECT CASE WHEN $3::uuid IS NOT NULL AND e.professional_id = $3::uuid THEN 'professional' ELSE 'patient' END AS scope,
            ${EVENT_COLUMNS}
       FROM ${EVENT_FROM}
      WHERE agenda_blocks(e.kind, e.status) AND e.starts_at < $2 AND e.ends_at > $1
        AND ($5::uuid IS NULL OR e.id <> $5::uuid)
        AND (($3::uuid IS NOT NULL AND e.professional_id = $3::uuid) OR ($4::uuid IS NOT NULL AND e.patient_id = $4::uuid))
      ORDER BY e.starts_at LIMIT 5`,
    [e.startsAt, e.endsAt, e.professionalId ?? null, e.patientId ?? null, e.excludeId ?? null],
  );
  return rows;
}

/** Traduz a recusa do banco (23P01) em 409 com o compromisso que ocupa o horário. */
async function withConflictInfo<T>(req: FastifyRequest, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const e = err as Error & { code?: string; detail?: string };
    if (e.code !== '23P01') throw err;
    const [scope, id] = String(e.detail ?? '').split(':');
    const conflict = id ? await tenant(req, (db) => loadEvent(db, id)).catch(() => null) : null;
    throw new HttpError(409, 'AGENDA_CONFLICT', e.message, { scope, conflict });
  }
}

export async function agendaRoutes(app: FastifyInstance) {
  app.get('/api/agenda', { preHandler: guards(requirePermission('patients:read')) }, async (req) => {
    const q = z
      .object({
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
        professionalId: z.string().uuid().optional(),
      })
      .parse(req.query);
    const days = (new Date(q.to).getTime() - new Date(q.from).getTime()) / 86400000;
    if (days <= 0 || days > MAX_RANGE_DAYS) throw badRequest(`Período inválido (máximo ${MAX_RANGE_DAYS} dias)`);
    return tenant(req, async (db) => {
      const params: unknown[] = [q.from, q.to];
      let where = 'e.starts_at < $2 AND e.ends_at > $1';
      if (q.professionalId) {
        params.push(q.professionalId);
        where += ` AND e.professional_id = $${params.length}`;
      }
      const { rows } = await db.query(`SELECT ${EVENT_COLUMNS} FROM ${EVENT_FROM} WHERE ${where} ORDER BY e.starts_at`, params);
      return { events: rows };
    });
  });

  // Lista mínima de profissionais (só id e nome) para agendar — não exige `users:manage`.
  app.get('/api/agenda/professionals', { preHandler: guards(requirePermission('patients:read')) }, async (req) =>
    tenant(req, async (db) => {
      const { rows } = await db.query(
        `SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.clinic_id = $1 AND m.active AND m.role IN ('owner', 'dentist') ORDER BY u.name`,
        [auth(req).clinicId],
      );
      return { professionals: rows };
    }),
  );

  // Checagem prévia de conflito (a tela avisa enquanto a pessoa escolhe horário, profissional e paciente).
  app.get('/api/agenda/conflicts', { preHandler: guards(requirePermission('patients:read')) }, async (req) => {
    const q = z
      .object({
        startsAt: z.string().datetime({ offset: true }),
        endsAt: z.string().datetime({ offset: true }),
        kind: z.enum(KINDS).optional(),
        professionalId: z.string().uuid().optional(),
        patientId: z.string().uuid().optional(),
        excludeId: z.string().uuid().optional(),
      })
      .parse(req.query);
    if (q.kind === 'lembrete' || new Date(q.endsAt) <= new Date(q.startsAt)) return { conflicts: [] };
    return tenant(req, async (db) => ({ conflicts: await findConflicts(db, q) }));
  });

  app.post('/api/agenda', { preHandler: guards(requirePermission('patients:write'), requireWritable) }, async (req, reply) => {
    const body = eventSchema.parse(req.body);
    const a = auth(req);
    const result = await withConflictInfo(req, () =>
      tenant(req, async (db) => {
        await checkLinks(db, body.patientId, body.professionalId);
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO agenda_events (clinic_id, kind, title, starts_at, ends_at, patient_id, professional_id, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [a.clinicId, body.kind, body.title, body.startsAt, body.endsAt, body.patientId ?? null, body.professionalId ?? null,
           body.notes || null, a.userId],
        );
        await auditFor(req, db, {
          action: 'agenda.create', entity: 'agenda_event', entityId: rows[0].id, patientId: body.patientId ?? null,
          // Sem o título (texto livre, pode trazer informação sensível; a auditoria é permanente).
          metadata: { kind: body.kind, startsAt: body.startsAt },
        });
        return loadEvent(db, rows[0].id);
      }),
    );
    reply.code(201);
    return result;
  });

  app.patch('/api/agenda/:id', { preHandler: guards(requirePermission('patients:write'), requireWritable) }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z
      .object({ status: z.enum(AGENDA_STATUSES).optional(), event: eventSchema.optional(), reason: cancelReasonSchema.optional() })
      .refine((b) => b.status || b.event, 'Nada para alterar')
      .refine((b) => !b.reason || b.status === 'cancelado', 'A justificativa vale só para o cancelamento')
      .parse(req.body);
    return withConflictInfo(req, () =>
      tenant(req, async (db) => {
        const before = await loadEvent(db, id);
        if (body.event) {
          await checkLinks(db, body.event.patientId, body.event.professionalId);
          const e = body.event;
          await db.query(
            `UPDATE agenda_events SET kind=$2, title=$3, starts_at=$4, ends_at=$5, patient_id=$6, professional_id=$7,
                    notes=$8, updated_at = now() WHERE id = $1`,
            [id, e.kind, e.title, e.startsAt, e.endsAt, e.patientId ?? null, e.professionalId ?? null, e.notes || null],
          );
        }
        if (body.status && body.status !== before.status) {
          await db.query('UPDATE agenda_events SET status = $2, updated_at = now() WHERE id = $1', [id, body.status]);
        }
        // Detalhes para a Auditoria: o compromisso (título, horário), o que mudou e, no cancelamento, a justificativa.
        const statusChanged = Boolean(body.status && body.status !== before.status);
        // Sem o título: só tipo e horário identificam o compromisso na auditoria (minimização).
        const base = { kind: before.kind, startsAt: new Date(before.startsAt).toISOString() };
        let metadata: Record<string, unknown> = base;
        if (statusChanged) {
          metadata = { ...base, from: before.status, to: body.status };
          if (body.status === 'cancelado' && body.reason) {
            metadata.reason = body.reason.code;
            if (body.reason.text) metadata.reasonText = body.reason.text;
          }
        } else if (body.event) {
          const e = body.event;
          const changed: string[] = [];
          if (e.kind !== before.kind) changed.push('tipo');
          if (e.title !== before.title) changed.push('título');
          if (new Date(e.startsAt).getTime() !== new Date(before.startsAt).getTime()
            || new Date(e.endsAt).getTime() !== new Date(before.endsAt).getTime()) changed.push('horário');
          if ((e.patientId ?? null) !== (before.patientId ?? null)) changed.push('paciente');
          if ((e.professionalId ?? null) !== (before.professionalId ?? null)) changed.push('profissional');
          if ((e.notes || null) !== (before.notes || null)) changed.push('observação');
          metadata = { ...base, changed };
          if (changed.includes('horário')) metadata.newStartsAt = new Date(e.startsAt).toISOString();
        }
        await auditFor(req, db, {
          action: statusChanged ? 'agenda.status' : 'agenda.update',
          entity: 'agenda_event', entityId: id, patientId: body.event?.patientId ?? before.patientId,
          metadata,
        });
        return loadEvent(db, id);
      }),
    );
  });
}

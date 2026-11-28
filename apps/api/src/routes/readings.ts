import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { auditFor, auth, guards, requireFeature, requirePermission, requireWritable, tenant } from '../http/context.js';
import { badRequest, conflict, HttpError, notFound } from '../http/errors.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { READING_PROMPT_VERSION, readRadiograph } from '../services/radiograph-reading.js';
import { loadPatient } from './patients.js';

/**
 * Leitura de radiografia por IA (recurso do plano Master, desligado no servidor por padrão). A leitura é uma
 * sugestão guardada para rastreio; o dentista revisa no Modelo 3D e, se aplicar, assina uma nova versão do
 * odontograma pela rota normal do prontuário. Auditoria: leitura, abertura das leituras e revisão — sem o conteúdo.
 */
const MAX_AI_BYTES = 5 * 1024 * 1024; // limite de imagem da API do Claude
const ids = z.object({ id: z.string().uuid(), aid: z.string().uuid() });
const COLUMNS = `r.id, r.attachment_id AS "attachmentId", r.model, r.prompt_version AS "promptVersion", r.findings, r.status,
  r.created_at AS "createdAt", u.name AS "createdByName", r.reviewed_at AS "reviewedAt", r.applied_entry_id AS "appliedEntryId"`;

/** Idade em anos completos (a data vem do banco como "AAAA-MM-DD"). */
function ageYears(birth: unknown): number | null {
  const m = typeof birth === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(birth) : null;
  if (!m) return null;
  const now = new Date();
  let age = now.getFullYear() - Number(m[1]);
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) age--;
  return age >= 0 && age < 130 ? age : null;
}

export async function readingRoutes(app: FastifyInstance) {
  const read = guards(requirePermission('clinical:read'));
  const review = guards(requirePermission('clinical:read'), requirePermission('clinical:write'), requireWritable);
  const create = guards(requirePermission('clinical:read'), requirePermission('clinical:write'), requireWritable, requireFeature('ai_radiografia'));

  // Para a tela: o plano inclui o recurso e o servidor está com a leitura ligada?
  app.get('/api/readings/status', { preHandler: read }, async (req) => {
    const plan = auth(req).features.includes('ai_radiografia');
    const server = config.aiRadiograph.enabled;
    return { available: plan && server, plan, server };
  });

  app.post(
    '/api/patients/:id/attachments/:aid/readings',
    { preHandler: [...create, rateLimit(RULES.aiReading, (r) => r.auth?.userId ?? null)] },
    async (req, reply) => {
      if (!config.aiRadiograph.enabled) throw new HttpError(503, 'AI_DISABLED', 'A leitura por IA está desligada neste servidor.');
      const { id, aid } = ids.parse(req.params);
      const source = await tenant(req, async (db) => {
        const patient = await loadPatient(db, id);
        if (!patient.active) throw badRequest('Paciente inativo: reative antes de registrar atendimento');
        const image = (await db.query<{ bytes: Buffer; mime: string }>(
          'SELECT bytes, mime FROM patient_attachments WHERE id = $1 AND patient_id = $2 AND removed_at IS NULL', [aid, id],
        )).rows[0];
        if (!image) throw notFound('Radiografia não encontrada');
        const chart = (await db.query<{ content: { teeth?: Record<string, Record<string, unknown>> } }>(
          `SELECT content FROM clinical_entries WHERE patient_id = $1 AND kind = 'odontogram' ORDER BY created_at DESC LIMIT 1`, [id],
        )).rows[0];
        return { ...image, birthDate: patient.birthDate as unknown, teeth: chart?.content?.teeth ?? {} };
      });
      if (source.bytes.length > MAX_AI_BYTES) {
        throw badRequest('Para a leitura por IA a imagem precisa ter até 5 MB. Exporte a radiografia em JPEG.');
      }
      // Para a IA vão só a imagem, a idade e a situação dos dentes: sem nome, CPF nem observações livres.
      const teeth = Object.fromEntries(Object.entries(source.teeth).map(([n, t]) => {
        const { note: _note, ...rest } = t;
        return [n, rest];
      }));
      const result = await readRadiograph({ image: source.bytes, mime: source.mime, ageYears: ageYears(source.birthDate), teeth });
      const a = auth(req);
      const saved = await tenant(req, async (db) => {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO radiograph_readings (clinic_id, patient_id, attachment_id, model, prompt_version, findings, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [a.clinicId, id, aid, result.model, READING_PROMPT_VERSION, result.reading, a.userId],
        );
        await auditFor(req, db, {
          action: 'radiograph.read', entity: 'radiograph_reading', entityId: rows[0].id, patientId: id,
          metadata: { model: result.model, teeth: result.reading.dentes.length },
        });
        return (await db.query(`SELECT ${COLUMNS} FROM radiograph_readings r JOIN users u ON u.id = r.created_by WHERE r.id = $1`, [rows[0].id])).rows[0];
      });
      reply.code(201);
      return saved;
    },
  );

  app.get('/api/patients/:id/readings', { preHandler: read }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return tenant(req, async (db) => {
      await loadPatient(db, id);
      const { rows } = await db.query(
        `SELECT ${COLUMNS} FROM radiograph_readings r JOIN users u ON u.id = r.created_by
          WHERE r.patient_id = $1 ORDER BY r.created_at DESC LIMIT 20`,
        [id],
      );
      if (rows.length) await auditFor(req, db, { action: 'radiograph.reading.view', entity: 'patient', entityId: id, patientId: id, metadata: { count: rows.length } });
      return { readings: rows };
    });
  });

  // Revisão, uma vez só: aplicada (com a versão do odontograma que o dentista assinou) ou descartada.
  app.post('/api/readings/:rid/review', { preHandler: review }, async (req) => {
    const { rid } = z.object({ rid: z.string().uuid() }).parse(req.params);
    const body = z.discriminatedUnion('status', [
      z.object({ status: z.literal('aplicada'), entryId: z.string().uuid() }),
      z.object({ status: z.literal('descartada') }),
    ]).parse(req.body);
    const a = auth(req);
    return tenant(req, async (db) => {
      const reading = (await db.query<{ patient_id: string; status: string }>(
        'SELECT patient_id, status FROM radiograph_readings WHERE id = $1', [rid],
      )).rows[0];
      if (!reading) throw notFound('Leitura não encontrada');
      if (reading.status !== 'pendente') throw conflict('Esta leitura já foi revisada.');
      const entryId = body.status === 'aplicada' ? body.entryId : null;
      if (entryId) {
        const entry = (await db.query(
          `SELECT 1 FROM clinical_entries WHERE id = $1 AND patient_id = $2 AND kind = 'odontogram' AND signed_at IS NOT NULL`,
          [entryId, reading.patient_id],
        )).rows[0];
        if (!entry) throw badRequest('Informe a versão assinada do odontograma deste paciente.');
      }
      const updated = await db.query(
        `UPDATE radiograph_readings SET status = $2, reviewed_by = $3, reviewed_at = now(), applied_entry_id = $4
          WHERE id = $1 AND status = 'pendente'`,
        [rid, body.status, a.userId, entryId],
      );
      if (!updated.rowCount) throw conflict('Esta leitura já foi revisada.');
      await auditFor(req, db, { action: 'radiograph.review', entity: 'radiograph_reading', entityId: rid, patientId: reading.patient_id, metadata: { status: body.status } });
      return { ok: true };
    });
  });
}

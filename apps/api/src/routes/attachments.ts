import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditFor, auth, guards, requirePermission, requireWritable, tenant } from '../http/context.js';
import { badRequest, notFound } from '../http/errors.js';
import { sha256 } from '../domain/hash.js';
import { rateLimit, RULES } from '../services/rate-limit.js';
import { detectImage } from './clinic.js';
import { loadPatient } from './patients.js';

/**
 * Radiografias anexadas à ficha (carrossel abaixo do odontograma). Dado de saúde: exige acesso clínico,
 * fica sob o RLS do consultório e nada é apagado — "retirar da ficha" só esconde, com quem, quando e por quê.
 * Auditoria: envio, abertura da galeria (uma vez por abertura) e retirada.
 */
const MAX_BYTES = 8 * 1024 * 1024;
const ids = z.object({ id: z.string().uuid(), aid: z.string().uuid() });

export async function attachmentRoutes(app: FastifyInstance) {
  const read = guards(requirePermission('clinical:read'));
  const write = guards(requirePermission('clinical:read'), requirePermission('clinical:write'), requireWritable);

  app.get('/api/patients/:id/attachments', { preHandler: read }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return tenant(req, async (db) => {
      await loadPatient(db, id);
      const { rows } = await db.query(
        `SELECT a.id, a.title, a.taken_on AS "takenOn", a.mime, octet_length(a.bytes) AS size, a.created_at AS "createdAt",
                u.name AS "createdByName"
           FROM patient_attachments a JOIN users u ON u.id = a.created_by
          WHERE a.patient_id = $1 AND a.removed_at IS NULL ORDER BY coalesce(a.taken_on, a.created_at::date) DESC, a.created_at DESC`,
        [id],
      );
      if (rows.length) await auditFor(req, db, { action: 'attachment.view', entity: 'patient', entityId: id, patientId: id, metadata: { count: rows.length } });
      return { attachments: rows };
    });
  });

  // A imagem em si (a tela busca com o cabeçalho da API e mostra como blob; nada fica em cache).
  app.get('/api/patients/:id/attachments/:aid/file', { preHandler: read }, async (req, reply) => {
    const { id, aid } = ids.parse(req.params);
    const row = await tenant(req, async (db) =>
      (await db.query<{ bytes: Buffer; mime: string }>(
        'SELECT bytes, mime FROM patient_attachments WHERE id = $1 AND patient_id = $2 AND removed_at IS NULL', [aid, id],
      )).rows[0]);
    if (!row) throw notFound('Imagem não encontrada');
    reply.header('Content-Type', row.mime).header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
    return reply.send(row.bytes);
  });

  app.post(
    '/api/patients/:id/attachments',
    { preHandler: [...write, rateLimit(RULES.upload, (r) => r.auth?.userId ?? null)], bodyLimit: 12 * 1024 * 1024 },
    async (req, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const body = z.object({
        dataUrl: z.string().max(11_500_000),
        title: z.string().trim().max(120).optional().nullable(),
        takenOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      }).parse(req.body);
      const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.dataUrl);
      if (!m) throw badRequest('Envie uma imagem PNG, JPEG ou WebP.');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > MAX_BYTES) throw badRequest('A imagem deve ter no máximo 8 MB.');
      const mime = detectImage(buf);
      if (!mime || mime !== m[1]) throw badRequest('Arquivo não reconhecido como PNG, JPEG ou WebP.');
      const a = auth(req);
      const created = await tenant(req, async (db) => {
        await loadPatient(db, id);
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO patient_attachments (clinic_id, patient_id, title, taken_on, mime, bytes, sha256, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [a.clinicId, id, body.title || null, body.takenOn || null, mime, buf, sha256(buf.toString('base64')), a.userId],
        );
        await auditFor(req, db, {
          action: 'attachment.upload', entity: 'patient_attachment', entityId: rows[0].id, patientId: id,
          metadata: { title: body.title || null, bytes: buf.length },
        });
        return rows[0];
      });
      reply.code(201);
      return created;
    },
  );

  app.post('/api/patients/:id/attachments/:aid/remove', { preHandler: write }, async (req) => {
    const { id, aid } = ids.parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().max(300).optional().nullable() }).parse(req.body ?? {});
    const a = auth(req);
    return tenant(req, async (db) => {
      const r = await db.query(
        'UPDATE patient_attachments SET removed_at = now(), removed_by = $3, remove_reason = $4 WHERE id = $1 AND patient_id = $2 AND removed_at IS NULL',
        [aid, id, a.userId, reason || null],
      );
      if (!r.rowCount) throw notFound('Imagem não encontrada');
      await auditFor(req, db, { action: 'attachment.remove', entity: 'patient_attachment', entityId: aid, patientId: id, metadata: { reason: reason || null } });
      return { ok: true };
    });
  });
}

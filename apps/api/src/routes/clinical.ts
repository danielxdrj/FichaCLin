import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { auditFor, auth, guards, requirePermission, requireWritable, tenant } from '../http/context.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { signatureHash } from '../domain/hash.js';
import { loadPatient } from './patients.js';

const idParam = z.object({ id: z.string().uuid() });

/** Numeração FDI da dentição permanente (11–18, 21–28, 31–38, 41–48). Decídua: ver AUDITORIA-E-PLANO.md (P2). */
export const PERMANENT_TEETH = /^[1-4][1-8]$/;
export const TOOTH_STATUSES = ['higido', 'carie', 'restaurado', 'tratamento_canal', 'coroa', 'ausente'] as const;
const FACES = ['M', 'D', 'V', 'L', 'O'] as const;
/** Até onde a cárie chegou em cada face marcada, do esmalte à polpa. Opcional: versões antigas não têm. */
export const CARIES_DEPTHS = ['esmalte', 'dentina_superficial', 'dentina_profunda', 'polpa'] as const;

/**
 * Marcação de cárie pintada à mão no dente isolado do Modelo 3D (auxiliar; a tomografia detalha mais). Pontos do
 * pincel no espaço do dente do modelo: na superfície [x, y, z, raio] e na face de cada corte [u, y, raio]
 * (vl = vestibulolingual, md = mesiodistal). Limites para o registro não crescer demais.
 */
const coord = z.number().finite().min(-5).max(5);
const brush = z.number().finite().min(0.005).max(0.5);
const toothMarks = z
  .object({
    surface: z.array(z.tuple([coord, coord, coord, brush])).max(2000).optional(),
    vl: z.array(z.tuple([coord, coord, brush])).max(2000).optional(),
    md: z.array(z.tuple([coord, coord, brush])).max(2000).optional(),
  })
  .strict()
  .transform((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v && v.length)) as typeof m);

const toothState = z
  .object({
    status: z.enum(TOOTH_STATUSES),
    faces: z.array(z.enum(FACES)).max(5).default([]),
    depth: z.record(z.enum(FACES), z.enum(CARIES_DEPTHS)).optional(),
    // Posição (opcional): semi-incluso ou incluso, inclinação mesiodistal em graus (+ = coroa para a mesial) e lesão
    // no ápice. Vem do exame clínico ou da leitura de radiografia revisada pelo dentista.
    eruption: z.enum(['parcial', 'incluso']).optional(),
    tilt: z.number().int().min(-90).max(90).optional(),
    periapical: z.boolean().optional(),
    marks: toothMarks.optional(),
    note: z.string().max(500).optional(),
  })
  .superRefine((t, ctx) => {
    const withDepth = Object.keys(t.depth ?? {}) as (typeof FACES)[number][];
    if (withDepth.length && t.status !== 'carie') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['depth'], message: 'Profundidade só vale para cárie' });
    } else if (withDepth.some((f) => !t.faces.includes(f))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['depth'], message: 'Profundidade só nas faces marcadas' });
    }
    if (t.status === 'ausente' && (t.eruption || t.tilt || t.periapical)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['status'], message: 'Dente ausente não tem posição' });
    }
    if (t.status === 'ausente' && t.marks && Object.keys(t.marks).length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['marks'], message: 'Dente ausente não tem marcação' });
    }
  })
  // Guarda só o que foi informado (sem profundidade vazia, inclinação zero, lesão desmarcada ou marcação vazia).
  .transform(({ depth, tilt, periapical, marks, ...t }) => ({
    ...t,
    ...(depth && Object.keys(depth).length ? { depth } : {}),
    ...(tilt ? { tilt } : {}),
    ...(periapical ? { periapical } : {}),
    ...(marks && Object.keys(marks).length ? { marks } : {}),
  }));

const odontogramContent = z.object({
  teeth: z
    .record(z.string().regex(PERMANENT_TEETH, 'Dente fora da numeração FDI'), toothState)
    .refine((t) => Object.keys(t).length <= 32, 'Dentes demais'),
  procedures: z
    .array(
      z.object({
        // Dente (FDI) ou região/arcada, para procedimentos que não são de um dente só (ex.: profilaxia).
        tooth: z.string().trim().max(20),
        description: z.string().trim().min(2, 'Descreva o procedimento').max(300),
        status: z.enum(['planejado', 'realizado']),
      }),
    )
    .max(200)
    .default([]),
});
const evolutionContent = z.object({
  title: z.string().trim().min(2, 'Informe um título').max(200),
  text: z.string().trim().min(2, 'Descreva o atendimento').max(20000),
});

const ENTRY_COLUMNS = `id, patient_id AS "patientId", kind, content, author_id AS "authorId", author_name AS "authorName",
  author_cro AS "authorCro", amends_id AS "amendsId", created_at AS "createdAt", signed_at AS "signedAt",
  content_hash AS "contentHash", signature_method AS "signatureMethod"`;

interface EntryRow {
  id: string;
  patientId: string;
  kind: string;
  content: unknown;
  authorId: string;
  authorCro: string | null;
  amendsId: string | null;
  createdAt: Date;
  signedAt: Date | null;
  contentHash: string | null;
}

async function loadEntry(db: PoolClient, id: string): Promise<EntryRow> {
  const { rows } = await db.query<EntryRow>(`SELECT ${ENTRY_COLUMNS} FROM clinical_entries WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Registro clínico não encontrado');
  return rows[0];
}

function hashOf(e: EntryRow, signedAt: Date) {
  return signatureHash({
    entryId: e.id,
    patientId: e.patientId,
    kind: e.kind,
    content: e.content,
    authorId: e.authorId,
    authorCro: e.authorCro,
    amendsId: e.amendsId,
    createdAt: new Date(e.createdAt).toISOString(),
    signedAt: signedAt.toISOString(),
  });
}

/**
 * REQ-04 / REQ-19: assina (hash + carimbo de tempo). Depois disso o banco trava o registro.
 * O método registra se a sessão foi confirmada com 2FA ('simples-2fa') ou não ('simples'),
 * já que o 2FA é opcional por decisão de produto (divergência documentada em MATRIZ.md).
 */
async function signEntry(db: PoolClient, entry: EntryRow, mfaVerified: boolean) {
  const signedAt = new Date();
  const hash = hashOf(entry, signedAt);
  await db.query(
    `UPDATE clinical_entries SET signed_at = $2, content_hash = $3, signature_method = $4 WHERE id = $1`,
    [entry.id, signedAt, hash, mfaVerified ? 'simples-2fa' : 'simples'],
  );
  return { signedAt, hash };
}

async function authorInfo(userId: string) {
  const { rows } = await getPool().query<{ name: string; cro: string | null }>('SELECT name, cro FROM users WHERE id = $1', [userId]);
  return rows[0];
}

export async function clinicalRoutes(app: FastifyInstance) {
  // 06 — Histórico / evolução (ordem cronológica — REQ-19)
  app.get('/api/patients/:id/entries', { preHandler: guards(requirePermission('clinical:read')) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return tenant(req, async (db) => {
      await loadPatient(db, id);
      const { rows } = await db.query(`SELECT ${ENTRY_COLUMNS} FROM clinical_entries WHERE patient_id = $1 ORDER BY created_at`, [id]);
      await auditFor(req, db, { action: 'clinical.view', entity: 'patient', entityId: id, patientId: id });
      return { entries: rows };
    });
  });

  // 05 — Odontograma: último registro do tipo odontograma.
  app.get('/api/patients/:id/odontogram', { preHandler: guards(requirePermission('clinical:read')) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return tenant(req, async (db) => {
      await loadPatient(db, id);
      const { rows } = await db.query(
        `SELECT ${ENTRY_COLUMNS} FROM clinical_entries WHERE patient_id = $1 AND kind = 'odontogram'
          ORDER BY created_at DESC LIMIT 1`,
        [id],
      );
      await auditFor(req, db, { action: 'odontogram.view', entity: 'patient', entityId: id, patientId: id });
      return { entry: rows[0] ?? null };
    });
  });

  app.post('/api/patients/:id/entries', { preHandler: guards(requirePermission('clinical:write'), requireWritable) }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ kind: z.enum(['evolution', 'odontogram']), content: z.unknown(), sign: z.boolean().default(false) })
      .parse(req.body);
    const content = body.kind === 'evolution' ? evolutionContent.parse(body.content) : odontogramContent.parse(body.content);
    const a = auth(req);
    const author = await authorInfo(a.userId); // REQ-19: autor e CRO automáticos
    const result = await tenant(req, async (db) => {
      const p = await loadPatient(db, id);
      if (!p.active) throw badRequest('Paciente inativo: reative antes de registrar atendimento');
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO clinical_entries (clinic_id, patient_id, kind, content, author_id, author_name, author_cro)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [a.clinicId, id, body.kind, content, a.userId, author.name, author.cro],
      );
      const entry = await loadEntry(db, rows[0].id);
      await auditFor(req, db, { action: 'clinical.create', entity: 'clinical_entry', entityId: entry.id, patientId: id, metadata: { kind: body.kind } });
      if (body.sign) {
        await signEntry(db, entry, a.mfaVerified);
        await auditFor(req, db, { action: 'clinical.sign', entity: 'clinical_entry', entityId: entry.id, patientId: id });
      }
      return loadEntry(db, entry.id);
    });
    reply.code(201);
    return result;
  });

  // Rascunho pode ser editado só pelo autor e só antes de assinar.
  app.put('/api/entries/:id', { preHandler: guards(requirePermission('clinical:write'), requireWritable) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const a = auth(req);
    return tenant(req, async (db) => {
      const entry = await loadEntry(db, id);
      if (entry.authorId !== a.userId) throw forbidden('Somente o autor pode editar o rascunho');
      if (entry.signedAt) throw forbidden('Registro assinado não pode ser alterado; use um adendo (REQ-19)', 'ENTRY_SIGNED');
      const content = entry.kind === 'evolution' ? evolutionContent.parse((req.body as any)?.content) : odontogramContent.parse((req.body as any)?.content);
      await db.query('UPDATE clinical_entries SET content = $2 WHERE id = $1', [id, content]);
      await auditFor(req, db, { action: 'clinical.update', entity: 'clinical_entry', entityId: id, patientId: entry.patientId });
      return loadEntry(db, id);
    });
  });

  app.post('/api/entries/:id/sign', { preHandler: guards(requirePermission('clinical:write'), requireWritable) }, async (req) => {
    const { id } = idParam.parse(req.params);
    const a = auth(req);
    return tenant(req, async (db) => {
      const entry = await loadEntry(db, id);
      if (entry.authorId !== a.userId) throw forbidden('Somente o autor pode assinar o registro');
      if (entry.signedAt) throw forbidden('Registro já assinado', 'ENTRY_SIGNED');
      await signEntry(db, entry, a.mfaVerified);
      await auditFor(req, db, { action: 'clinical.sign', entity: 'clinical_entry', entityId: id, patientId: entry.patientId });
      return loadEntry(db, id);
    });
  });

  // REQ-19: correção por adendo (novo registro assinado, vinculado ao original).
  app.post('/api/entries/:id/addendum', { preHandler: guards(requirePermission('clinical:write'), requireWritable) }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { text } = z.object({ text: z.string().trim().min(2, 'Escreva o adendo').max(20000) }).parse(req.body);
    const a = auth(req);
    const author = await authorInfo(a.userId);
    const result = await tenant(req, async (db) => {
      const original = await loadEntry(db, id);
      if (!original.signedAt) throw badRequest('Rascunhos podem ser editados diretamente; adendo é para registros assinados');
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO clinical_entries (clinic_id, patient_id, kind, content, author_id, author_name, author_cro, amends_id)
         VALUES ($1,$2,'addendum',$3,$4,$5,$6,$7) RETURNING id`,
        [a.clinicId, original.patientId, { text }, a.userId, author.name, author.cro, id],
      );
      const entry = await loadEntry(db, rows[0].id);
      await signEntry(db, entry, a.mfaVerified);
      await auditFor(req, db, { action: 'clinical.addendum', entity: 'clinical_entry', entityId: entry.id, patientId: original.patientId, metadata: { amends: id } });
      return loadEntry(db, entry.id);
    });
    reply.code(201);
    return result;
  });

  // Confere a integridade do registro (REQ-04: hash).
  app.get('/api/entries/:id/verify', { preHandler: guards(requirePermission('clinical:read')) }, async (req) => {
    const { id } = idParam.parse(req.params);
    return tenant(req, async (db) => {
      const entry = await loadEntry(db, id);
      if (!entry.signedAt) return { signed: false, valid: false };
      return { signed: true, valid: hashOf(entry, new Date(entry.signedAt)) === entry.contentHash };
    });
  });
}

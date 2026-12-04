import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { auditFor, auth, guards, requirePermission, tenant, type Guard } from '../http/context.js';
import { forbidden } from '../http/errors.js';
import { currentConsents, loadPatient } from './patients.js';
import { recordToHtml } from '../services/record-html.js';
import { clinicBrandHex } from '../domain/appearance.js';
import { rateLimit, RULES } from '../services/rate-limit.js';

/**
 * REQ-06: exportação completa do prontuário (dados estruturados + versão imprimível).
 * REQ-32/REQ-35: disponível mesmo com o consultório suspenso (sem requireWritable) — o cliente que encerra
 * o contrato precisa levar os dados. Cada prontuário exportado gera um evento de auditoria (REQ-07).
 * O prontuário contém dado clínico: exige `export` E `clinical:read` (a recepção não leva dado clínico).
 */
const NOTICE =
  'Assinatura eletrônica simples (login + carimbo de tempo + hash SHA-256; "simples-2fa" quando confirmada com 2FA). ' +
  'Sem certificado ICP-Brasil, mantenha a via em papel assinada (Res. CFO 91/2009).';

/**
 * Identificação do consultório no documento: dados do controlador, responsável técnico e, com o recurso de
 * identidade visual do plano, logotipo e cor da marca.
 */
async function clinicInfo(db: PoolClient, clinicId: string, withBranding: boolean) {
  const c = (
    await db.query(
      `SELECT c.name, c.legal_name AS "legalName", c.cnpj, c.tech_lead_name AS "techLeadName", c.tech_lead_cro AS "techLeadCro",
              c.phone, c.email, c.address, c.accent_color AS "accentColor", b.logo, b.logo_mime AS "logoMime"
         FROM clinics c LEFT JOIN clinic_branding b ON b.clinic_id = c.id WHERE c.id = $1`,
      [clinicId],
    )
  ).rows[0];
  const { logo, logoMime, accentColor, ...rest } = c;
  return {
    ...rest,
    logo: withBranding && logo ? `data:${logoMime};base64,${Buffer.from(logo).toString('base64')}` : null,
    brandColor: withBranding ? clinicBrandHex(accentColor) : null,
  };
}

/** Monta o prontuário completo de um paciente (RLS garante o consultório). */
export async function buildRecord(db: PoolClient, id: string, clinic: unknown) {
  const patient = await loadPatient(db, id);
  const consents = await currentConsents(db, id);
  const anamnesis = (
    await db.query(
      `SELECT id, template_version AS "templateVersion", questions_snapshot AS questions, answers,
              signed_by_name AS "signedByName", signed_by_relation AS "signedByRelation",
              content_hash AS "contentHash", created_at AS "createdAt"
         FROM anamnesis_responses WHERE patient_id = $1 ORDER BY created_at`,
      [id],
    )
  ).rows;
  const entries = (
    await db.query(
      `SELECT id, kind, content, author_name AS "authorName", author_cro AS "authorCro", amends_id AS "amendsId",
              created_at AS "createdAt", signed_at AS "signedAt", content_hash AS "contentHash",
              signature_method AS "signatureMethod"
         FROM clinical_entries WHERE patient_id = $1 ORDER BY created_at`,
      [id],
    )
  ).rows;
  return {
    format: 'fichaclin-prontuario-v1',
    generatedAt: new Date().toISOString(),
    clinic,
    patient,
    consents,
    anamnesis,
    entries,
    notice: NOTICE,
  };
}

export type PatientRecord = Awaited<ReturnType<typeof buildRecord>>;

const slug = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/**
 * CSV com separador ";" e BOM, para abrir direto no Excel em português.
 * Texto que começa com = + - @ TAB ou CR recebe um apóstrofo na frente, para o Excel não o executar como
 * fórmula (injeção de fórmula em CSV: os campos são texto livre digitado no cadastro).
 */
export function csv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    let t = v == null ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
}

const exportGuards = (extra: ReturnType<typeof rateLimit>) =>
  [...guards(requirePermission('export'), requirePermission('clinical:read')), extra];

/**
 * Exportação em LOTE: quem atende com acesso aos dados clínicos, ou o Master da conta mesmo sem função de
 * atendimento. Quem responde pela conta sempre pode levar todos os dados (REQ-32), inclusive se a equipe clínica
 * tiver saído; abrir um prontuário no dia a dia continua dependendo da função. A exportação é auditada.
 */
const bulkAccess: Guard = async (req) => {
  const a = auth(req);
  if (!a.permissions.includes('clinical:read') && !a.master) throw forbidden();
};
const bulkExportGuards = (extra: ReturnType<typeof rateLimit>) => [...guards(requirePermission('export'), bulkAccess), extra];

export async function exportRoutes(app: FastifyInstance) {
  app.get(
    '/api/patients/:id/export',
    { preHandler: exportGuards(rateLimit(RULES.exportOne, (r) => r.auth?.userId ?? null)) },
    async (req) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
      const a = auth(req);
      return tenant(req, async (db) => {
        const record = await buildRecord(db, id, await clinicInfo(db, a.clinicId!, a.features.includes('branding')));
        await auditFor(req, db, { action: 'record.export', entity: 'patient', entityId: id, patientId: id });
        return record;
      });
    },
  );

  // Exportação em lote (todos, ativos ou inativos) — usada em Pacientes (Sistema) e na clínica do Workspace.
  app.get(
    '/api/patients/export-all',
    { preHandler: bulkExportGuards(rateLimit(RULES.exportBulk, (r) => r.auth?.clinicId ?? null)) },
    async (req, reply) => {
      const { status } = z.object({ status: z.enum(['all', 'active', 'inactive']).default('all') }).parse(req.query);
      const a = auth(req);
      // 1) Leitura e auditoria numa transação. Os eventos de auditoria são gravados todos de uma vez no fim,
      //    para o lock da cadeia de auditoria do consultório ficar preso o menor tempo possível.
      const { records, clinic, exporter } = await tenant(req, async (db) => {
        const clinic = await clinicInfo(db, a.clinicId!, a.features.includes('branding'));
        const exporter = (await db.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [a.userId])).rows[0]?.name ?? '—';
        const where = status === 'all' ? '' : 'WHERE active = $1';
        const ids = (
          await db.query<{ id: string }>(`SELECT id FROM patients ${where} ORDER BY full_name`, status === 'all' ? [] : [status === 'active'])
        ).rows.map((r) => r.id);
        const records: PatientRecord[] = [];
        for (const id of ids) records.push(await buildRecord(db, id, clinic));
        // REQ-07: cada prontuário exportado fica na trilha do paciente (uma linha por paciente, em um só comando).
        await db.query(
          `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, patient_id, metadata, ip)
           SELECT $1, $2, 'record.export', 'patient', pid, pid, '{"bulk": true}'::jsonb, $3 FROM unnest($4::uuid[]) AS pid`,
          [a.clinicId, a.userId, req.ip, ids],
        );
        await auditFor(req, db, { action: 'record.export_bulk', entity: 'clinic', entityId: a.clinicId, metadata: { status, count: ids.length } });
        return { records, clinic, exporter };
      });

      // 2) Montagem do ZIP fora da transação (não segura conexão nem lock enquanto comprime).
      const files: Zippable = {};
      const index: (string | number | null)[][] = [
        ['Nome', 'Nome social', 'Nascimento', 'CPF', 'Telefone', 'E-mail', 'Situação', 'Responsável legal', 'Registros clínicos', 'Anamneses', 'Pasta'],
      ];
      for (const r of records) {
        const p = r.patient;
        const folder = `pacientes/${slug(p.fullName)}-${String(p.id).slice(0, 8)}`;
        files[`${folder}/prontuario.json`] = strToU8(JSON.stringify({ ...r, clinic: { ...(r.clinic as object), logo: undefined } }, null, 2));
        files[`${folder}/prontuario.html`] = strToU8(recordToHtml(r));
        index.push([
          p.fullName, p.socialName, p.birthDate, p.cpf, p.phone, p.email, p.active ? 'Ativo' : 'Inativo',
          p.guardian?.name ?? null, r.entries.length, r.anamnesis.length, folder,
        ]);
      }
      const generatedAt = new Date();
      files['pacientes.csv'] = strToU8(csv(index));
      files['LEIA-ME.txt'] = strToU8(
        [
          `Exportação de prontuários — ${clinic.legalName || clinic.name}`,
          `Gerada em ${generatedAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} por ${exporter}`,
          `Pacientes: ${records.length} (${status === 'all' ? 'todos' : status === 'active' ? 'ativos' : 'inativos'})`,
          '',
          'Conteúdo:',
          '  pacientes.csv                       índice de pacientes (abre no Excel)',
          '  pacientes/<nome>/prontuario.json    dados estruturados completos (formato fichaclin-prontuario-v1)',
          '  pacientes/<nome>/prontuario.html    versão para leitura e impressão (abra no navegador e use "Salvar como PDF")',
          '',
          'Integridade: cada registro assinado traz o hash SHA-256 calculado no momento da assinatura.',
          '',
          'ATENÇÃO: este arquivo contém dados pessoais sensíveis de saúde (LGPD art. 5º, II).',
          'Guarde em local seguro e criptografado. O prontuário deve ser mantido por no mínimo 20 anos',
          'a partir do último registro (Lei 13.787/2018).',
          '',
          NOTICE,
        ].join('\r\n'),
      );
      const zip = zipSync(files, { level: 6 });
      const date = generatedAt.toISOString().slice(0, 10);
      reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="fichaclin-${slug(clinic.name)}-${status}-${date}.zip"`)
        .header('x-fichaclin-count', String(records.length))
        .header('cache-control', 'no-store');
      return reply.send(Buffer.from(zip));
    },
  );
}

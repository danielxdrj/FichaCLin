import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { auditFor, auth, guards, inClinic, requireFeature, requirePermission, requireWritable, tenant } from '../http/context.js';
import { addressSchema } from '../domain/patient.js';
import { sha256 } from '../domain/hash.js';
import { CLINIC_BRAND_COLORS } from '../domain/appearance.js';
import { badRequest, HttpError, notFound } from '../http/errors.js';
import { rateLimit, RULES } from '../services/rate-limit.js';

const opt = (max: number) => z.string().trim().max(max).nullable().optional();

/** Dados cadastrais da clínica (controlador e responsável técnico). Também usados ao cadastrar uma clínica nova no Workspace. */
export const clinicSchema = z.object({
  name: z.string().trim().min(2).max(120),
  legalName: opt(160), // REQ-31
  cnpj: opt(20),
  techLeadName: opt(120),
  techLeadCro: opt(30),
  phone: opt(30),
  email: opt(254),
  address: addressSchema,
  reminderLegalBasis: z.enum(['tutela_saude', 'consentimento']).nullable().optional(), // REQ-16
});

/** Paleta controlada de cores de destaque (contraste conferido no front, temas claro e escuro). */
/** Cor da marca do consultório (identidade institucional): monograma e documentos, não a interface de cada pessoa. */
export const ACCENT_COLORS = CLINIC_BRAND_COLORS;

const LOGO_MAX_BYTES = 512 * 1024;

/** Identifica o formato pelo conteúdo do arquivo (não confia na extensão nem no tipo declarado). SVG não é aceito. */
export function detectImage(buf: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export async function clinicRoutes(app: FastifyInstance) {
  app.get('/api/clinic', { preHandler: inClinic }, async (req) => {
    const a = auth(req);
    return tenant(req, async (db) => {
      const { rows } = await db.query(
        `SELECT c.id, c.name, c.legal_name AS "legalName", c.cnpj, c.tech_lead_name AS "techLeadName",
                c.tech_lead_cro AS "techLeadCro", c.phone, c.email, c.address,
                c.reminder_legal_basis AS "reminderLegalBasis", c.require_mfa AS "requireMfa",
                c.accent_color AS "accentColor", (b.clinic_id IS NOT NULL) AS "hasLogo"
           FROM clinics c LEFT JOIN clinic_branding b ON b.clinic_id = c.id
          WHERE c.id = $1`,
        [a.clinicId],
      );
      // REQ-02: situação do aceite do DPA vigente. Mesma conexão da transação (sem segunda conexão do pool).
      const dpa = await db.query(
        `SELECT d.id, d.version, d.title, la.accepted_at AS "acceptedAt", u.name AS "acceptedBy"
           FROM legal_documents d
           LEFT JOIN legal_acceptances la ON la.document_id = d.id AND la.clinic_id = $1
           LEFT JOIN users u ON u.id = la.user_id
          WHERE d.kind = 'dpa' ORDER BY d.version DESC, la.accepted_at DESC LIMIT 1`,
        [a.clinicId],
      );
      return {
        ...rows[0],
        // Plano, teste e situação são da conta. Situação efetiva: teste vencido aparece como suspenso antes
        // mesmo da rotina gravar.
        plan: a.plan,
        trialEndsAt: a.trialEndsAt,
        billingStatus: a.billingStatus,
        suspensionReason: a.suspensionReason,
        trialDaysLeft: a.trialDaysLeft,
        features: a.features,
        dpa: dpa.rows[0] ?? null,
      };
    });
  });

  app.put('/api/clinic', { preHandler: guards(requirePermission('clinic:manage'), requireWritable) }, async (req) => {
    const body = clinicSchema.parse(req.body);
    const a = auth(req);
    return tenant(req, async (db) => {
      const before = (await db.query('SELECT name, legal_name, cnpj, tech_lead_name, tech_lead_cro FROM clinics WHERE id = $1', [a.clinicId])).rows[0];
      await db.query(
        `UPDATE clinics SET name = $2, legal_name = $3, cnpj = $4, tech_lead_name = $5, tech_lead_cro = $6,
                phone = $7, email = $8, address = $9, reminder_legal_basis = $10 WHERE id = $1`,
        [
          a.clinicId, body.name, body.legalName ?? null, body.cnpj ?? null, body.techLeadName ?? null,
          body.techLeadCro ?? null, body.phone ?? null, body.email ?? null, body.address, body.reminderLegalBasis ?? null,
        ],
      );
      // Campos de identificação do controlador e do responsável técnico: antes e depois na trilha (REQ-31).
      const after = { name: body.name, legal_name: body.legalName ?? null, cnpj: body.cnpj ?? null, tech_lead_name: body.techLeadName ?? null, tech_lead_cro: body.techLeadCro ?? null };
      const changed = Object.keys(after).filter((k) => (before as Record<string, unknown>)[k] !== (after as Record<string, unknown>)[k]);
      await auditFor(req, db, { action: 'clinic.update', entity: 'clinic', entityId: a.clinicId, metadata: { changed } });
      return { ok: true };
    });
  });

  // REQ-24 (divergência documentada): o consultório decide se exige 2FA de todos os usuários.
  // Segurança não é bloqueada pela situação de pagamento (por isso sem requireWritable).
  app.put('/api/clinic/security', { preHandler: guards(requirePermission('clinic:manage')) }, async (req) => {
    const { requireMfa } = z.object({ requireMfa: z.boolean() }).parse(req.body);
    const a = auth(req);
    // Evita o Master se trancar fora: só exige da equipe quem já usa 2FA. Vale a partir do próximo login.
    if (requireMfa) {
      const me = await getPool().query<{ totp_enabled: boolean }>('SELECT totp_enabled FROM users WHERE id = $1', [a.userId]);
      if (!me.rows[0]?.totp_enabled) {
        throw new HttpError(409, 'OWNER_MFA_REQUIRED', 'Ative o 2FA na sua conta antes de exigir da equipe.');
      }
    }
    return tenant(req, async (db) => {
      await db.query('UPDATE clinics SET require_mfa = $2 WHERE id = $1', [a.clinicId, requireMfa]);
      await auditFor(req, db, { action: 'clinic.require_mfa', entity: 'clinic', entityId: a.clinicId, metadata: { requireMfa } });
      return { ok: true };
    });
  });

  // REQ-02: aceite do DPA por um Master da conta, em nome do consultório (controlador). Documento legal: não depende da situação de pagamento.
  app.post('/api/clinic/dpa/accept', { preHandler: guards(requirePermission('clinic:manage')) }, async (req) => {
    const a = auth(req);
    const { documentId } = z.object({ documentId: z.string().uuid() }).parse(req.body);
    return tenant(req, async (db) => {
      const doc = await db.query(
        `SELECT id, version FROM legal_documents WHERE id = $1 AND kind = 'dpa'
            AND version = (SELECT max(version) FROM legal_documents WHERE kind = 'dpa')`,
        [documentId],
      );
      if (!doc.rows[0]) throw badRequest('DPA informado não é a versão vigente');
      await db.query(
        'INSERT INTO legal_acceptances (document_id, user_id, clinic_id, ip, user_agent) VALUES ($1, $2, $3, $4, $5)',
        [documentId, a.userId, a.clinicId, req.ip, req.headers['user-agent'] ?? null],
      );
      await auditFor(req, db, { action: 'dpa.accept', entity: 'legal_document', entityId: documentId, metadata: { version: doc.rows[0].version } });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------------------
  // Personalização (recurso EXTRA do plano): logotipo e cor de destaque do consultório.
  // ---------------------------------------------------------------------------
  const brandingGuards = guards(requirePermission('clinic:manage'), requireWritable, requireFeature('branding'));

  app.put('/api/clinic/appearance', { preHandler: brandingGuards }, async (req) => {
    const { accentColor } = z.object({ accentColor: z.enum(ACCENT_COLORS).nullable() }).parse(req.body);
    const a = auth(req);
    return tenant(req, async (db) => {
      await db.query('UPDATE clinics SET accent_color = $2 WHERE id = $1', [a.clinicId, accentColor]);
      await auditFor(req, db, { action: 'clinic.branding', entity: 'clinic', entityId: a.clinicId, metadata: { accentColor } });
      return { ok: true };
    });
  });

  app.put(
    '/api/clinic/logo',
    { preHandler: [...brandingGuards, rateLimit(RULES.upload, (r) => r.auth?.clinicId ?? null)], bodyLimit: 800 * 1024 },
    async (req) => {
      const { dataUrl } = z.object({ dataUrl: z.string().max(760_000) }).parse(req.body);
      const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
      if (!m) throw badRequest('Envie uma imagem PNG, JPEG ou WebP.');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > LOGO_MAX_BYTES) throw badRequest('O logotipo deve ter no máximo 512 KB.');
      const mime = detectImage(buf);
      if (!mime || mime !== m[1]) throw badRequest('Arquivo não reconhecido como PNG, JPEG ou WebP.');
      const a = auth(req);
      const hash = sha256(buf.toString('base64'));
      return tenant(req, async (db) => {
        await db.query(
          `INSERT INTO clinic_branding (clinic_id, logo, logo_mime, logo_sha256, updated_by) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (clinic_id) DO UPDATE SET logo = EXCLUDED.logo, logo_mime = EXCLUDED.logo_mime,
             logo_sha256 = EXCLUDED.logo_sha256, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [a.clinicId, buf, mime, hash, a.userId],
        );
        await auditFor(req, db, { action: 'clinic.logo', entity: 'clinic', entityId: a.clinicId, metadata: { bytes: buf.length, mime } });
        return { ok: true, logoVersion: hash.slice(0, 12) };
      });
    },
  );

  app.delete('/api/clinic/logo', { preHandler: brandingGuards }, async (req) => {
    const a = auth(req);
    return tenant(req, async (db) => {
      await db.query('DELETE FROM clinic_branding WHERE clinic_id = $1', [a.clinicId]);
      await auditFor(req, db, { action: 'clinic.logo_removed', entity: 'clinic', entityId: a.clinicId });
      return { ok: true };
    });
  });

  // Imagem do logotipo do consultório ATUAL da sessão (RLS). Usada em <img>, por isso dispensa o cabeçalho
  // x-fichaclin (ver server.ts): é só leitura, sem efeito colateral e sem dado pessoal.
  app.get('/api/clinic/logo', { preHandler: inClinic }, async (req, reply) => {
    const row = await tenant(req, async (db) =>
      (await db.query<{ logo: Buffer; logo_mime: string }>('SELECT logo, logo_mime FROM clinic_branding WHERE clinic_id = app_clinic_id()')).rows[0],
    );
    if (!row || !auth(req).features.includes('branding')) throw notFound('Sem logotipo');
    reply
      .header('content-type', row.logo_mime)
      .header('cache-control', 'private, max-age=86400')
      .header('content-security-policy', "default-src 'none'");
    return reply.send(row.logo);
  });
}

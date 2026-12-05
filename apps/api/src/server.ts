import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { ZodError } from 'zod';
import { getPool } from './db/pool.js';
import { loadAuth } from './http/context.js';
import { HttpError } from './http/errors.js';
import { enforce, RULES } from './services/rate-limit.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/account.js';
import { invitationRoutes } from './routes/invitations.js';
import { legalRoutes } from './routes/legal.js';
import { clinicRoutes } from './routes/clinic.js';
import { patientRoutes } from './routes/patients.js';
import { clinicalRoutes } from './routes/clinical.js';
import { anamnesisRoutes } from './routes/anamnesis.js';
import { exportRoutes } from './routes/export.js';
import { userRoutes } from './routes/users.js';
import { auditRoutes } from './routes/audit.js';
import { supportRoutes } from './routes/support.js';
import { agendaRoutes } from './routes/agenda.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { automationRoutes } from './routes/automations.js';
import { attachmentRoutes } from './routes/attachments.js';
import { readingRoutes } from './routes/readings.js';
import { workspaceRoutes } from './routes/workspace.js';
import { planRoutes } from './routes/plans.js';
import { subscriptionRoutes } from './routes/subscription.js';
import { billingRoutes } from './routes/billing.js';
import { siteRoutes } from './routes/site.js';

const HEALTH = '/api/health';
/**
 * Leituras sem efeito colateral e sem dado pessoal que o navegador busca direto (ex.: <img>), sem poder
 * enviar o cabeçalho x-fichaclin. Todo o resto da API exige o cabeçalho.
 */
const HEADER_EXEMPT_GET = new Set([HEALTH, '/api/clinic/logo']);

/** Erros do banco traduzidos em mensagens neutras (sem nomes internos de tabelas e políticas). */
function databaseError(err: Error & { code?: string; detail?: string }) {
  switch (err.code) {
    case '42501':
      // Gatilhos de imutabilidade têm mensagens próprias para o usuário; violação de RLS não.
      return /row-level security/i.test(err.message)
        ? { status: 403, code: 'DB_FORBIDDEN', message: 'Operação não permitida nesta unidade.' }
        : { status: 403, code: 'DB_FORBIDDEN', message: err.message };
    case '23P01':
      return { status: 409, code: 'CONFLICT', message: err.message };
    case '23505':
      return { status: 409, code: 'CONFLICT', message: 'Registro duplicado. Atualize a página e tente novamente.' };
    case '23503':
      return { status: 400, code: 'BAD_REFERENCE', message: 'Registro relacionado não encontrado.' };
    case '22P02':
    case '22007':
    case '22008':
    case '22001':
    case '22023':
      return { status: 400, code: 'VALIDATION', message: 'Dados inválidos.' };
    case '57014':
      return { status: 503, code: 'TIMEOUT', message: 'A operação demorou demais. Tente novamente em instantes.' };
    default:
      return null;
  }
}

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: true,
    // REQ-13 / REQ-36: logs técnicos sem dados de pacientes e sem credenciais.
    logger: opts.logger
      ? {
          redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
          serializers: {
            req: (r) => ({ method: r.method, url: r.routeOptions?.url ?? 'desconhecida' }),
          },
        }
      : false,
  });

  await app.register(cookie);
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (path === HEALTH) return;
    // Proteção contra CSRF: toda chamada à API (inclusive leitura) precisa deste cabeçalho, que um formulário,
    // link ou imagem de outro site não consegue enviar. Assim, nem a exportação pode ser disparada por um link externo.
    const exempt = ((req.method === 'GET' || req.method === 'HEAD') && HEADER_EXEMPT_GET.has(path))
      // Avisos do provedor de pagamento: vêm de fora do navegador; valem a assinatura do aviso (routes/billing.ts).
      || (req.method === 'POST' && path.startsWith('/api/payments/webhooks/'));
    if (!exempt && req.method !== 'OPTIONS' && req.headers['x-fichaclin'] !== '1') {
      reply.code(403).send({ code: 'CSRF', message: 'Requisição sem cabeçalho de origem do aplicativo' });
      return reply;
    }
    enforce(RULES.global, req.ip, reply);
    await loadAuth(req);
  });

  // REQ-08: registro de acesso (IP, data e hora) — Marco Civil art. 15. A checagem de saúde não entra.
  app.addHook('onResponse', async (req, reply) => {
    if (req.url.split('?')[0] === HEALTH) return;
    try {
      await getPool().query(
        'INSERT INTO access_log (user_id, clinic_id, ip, method, route, status) VALUES ($1,$2,$3,$4,$5,$6)',
        [req.auth?.userId ?? null, req.auth?.clinicId ?? null, req.ip, req.method, req.routeOptions?.url ?? 'desconhecida', reply.statusCode],
      );
    } catch (err) {
      req.log.error({ err: (err as Error).message }, 'falha ao gravar access_log');
    }
  });

  app.setErrorHandler((err: Error, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ code: err.code, message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({
        code: 'VALIDATION',
        message: first?.message ?? 'Dados inválidos',
        details: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    // Gatilhos de imutabilidade e de agenda (REQ-05/07/19/21), RLS (REQ-26) e restrições do banco.
    const db = databaseError(err as Error & { code?: string });
    if (db) return reply.code(db.status).send({ code: db.code, message: db.message });
    const statusCode = (err as Error & { statusCode?: number }).statusCode;
    if (statusCode && statusCode < 500) {
      return reply.code(statusCode).send({ code: 'BAD_REQUEST', message: err.message });
    }
    req.log.error({ err: err.message }, 'erro interno');
    return reply.code(500).send({ code: 'INTERNAL', message: 'Erro interno. Tente novamente.' });
  });

  app.get(HEALTH, async () => ({ ok: true }));

  await app.register(authRoutes);
  await app.register(accountRoutes);
  await app.register(invitationRoutes);
  await app.register(legalRoutes);
  await app.register(clinicRoutes);
  await app.register(patientRoutes);
  await app.register(clinicalRoutes);
  await app.register(anamnesisRoutes);
  await app.register(exportRoutes);
  await app.register(userRoutes);
  await app.register(auditRoutes);
  await app.register(supportRoutes);
  await app.register(agendaRoutes);
  await app.register(dashboardRoutes);
  await app.register(automationRoutes);
  await app.register(attachmentRoutes);
  await app.register(readingRoutes);
  await app.register(workspaceRoutes);
  await app.register(planRoutes);
  await app.register(subscriptionRoutes);
  await app.register(billingRoutes);
  await app.register(siteRoutes);

  return app;
}

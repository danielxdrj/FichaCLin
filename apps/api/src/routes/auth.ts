import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { getPool } from '../db/pool.js';
import { withTenant } from '../db/tenant.js';
import { auth, requireMfa, requireSession, requireTerms } from '../http/context.js';
import { badRequest, conflict, forbidden, HttpError, unauthorized } from '../http/errors.js';
import { DEFAULT_ANAMNESIS } from '../domain/anamnesis-default.js';
import { effectiveStatusSql, planPendingSql, PLANS, TRIAL_DAYS } from '../domain/entitlements.js';
import { requiresMfa } from '../domain/permissions.js';
import { sha256 } from '../domain/hash.js';
import { storedAppearance } from '../domain/appearance.js';
import { hashPassword, passwordProblems, verifyPassword } from '../services/password.js';
import { countTrustedDevices, isTrustedDevice, revokeTrustedDevices, trustDevice, TRUSTED_COOKIE } from '../services/trusted-device.js';
import { createSession, revokeSession, revokeUserSessions, securityEvent, updateSession } from '../services/session.js';
import { newRecoveryCodes, newTotpSecret, recoveryCodeHash, totpStep, totpUri } from '../services/totp.js';
import { needsReseal, open, seal } from '../services/secret-box.js';
import { acceptCurrentLegal, assertLegalPublished } from '../services/legal.js';
import { createResetLink } from '../services/password-reset.js';
import { getMailer } from '../services/mailer.js';
import { rateLimit, RULES } from '../services/rate-limit.js';

// Hash fixo para igualar o tempo de resposta quando o e-mail não existe.
const dummyHash = hashPassword('senha-inexistente-0');

export const emailSchema = z.string().trim().toLowerCase().email('E-mail inválido').max(254);
/** Limita o tamanho da senha: o custo do argon2 cresce com a entrada. */
export const passwordInput = z.string().max(200, 'Senha longa demais');

export interface UserRow {
  id: string;
  email: string;
  name: string;
  cro: string | null;
  password_hash: string;
  totp_secret: string | null;
  totp_enabled: boolean;
  failed_logins: number;
  locked_until: Date | null;
  appearance: unknown;
}

/**
 * REQ-25: conta a falha de forma ATÔMICA (tentativas simultâneas não "furam" o limite) e bloqueia
 * ao atingir o máximo. Devolve true se a conta ficou bloqueada.
 */
export async function registerFailure(userId: string): Promise<boolean> {
  const { rows } = await getPool().query<{ locked: boolean }>(
    `UPDATE users SET
        failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
        locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
      WHERE id = $1
      RETURNING (locked_until IS NOT NULL AND locked_until > now()) AS locked`,
    [userId, config.login.maxAttempts, config.login.lockMinutes],
  );
  return rows[0]?.locked ?? false;
}

export function lockedError(until: Date | null) {
  const minutes = until ? Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 60000)) : config.login.lockMinutes;
  return new HttpError(423, 'ACCOUNT_LOCKED', `Conta bloqueada por excesso de tentativas. Tente novamente em ${minutes} min.`);
}

async function lockedUntil(userId: string): Promise<Date | null> {
  return (await getPool().query<{ locked_until: Date | null }>('SELECT locked_until FROM users WHERE id = $1', [userId])).rows[0]
    ?.locked_until ?? null;
}

/**
 * Abre a sessão e grava o cookie. `remember` ("Lembrar meu acesso" na tela de entrada):
 * - true (padrão): cookie com validade, a sessão continua depois de fechar o navegador, até o prazo da sessão.
 * - false: cookie de sessão do navegador, que some ao fechar o navegador. O prazo no servidor é o mesmo.
 */
export async function startSession(reply: FastifyReply, userId: string, req: FastifyRequest, mfaRequired = false, remember = true) {
  const { token, expires, sessionId } = await createSession(userId, req.ip, req.headers['user-agent'], mfaRequired);
  reply.setCookie(config.session.cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure, // REQ-27: HTTPS em produção
    path: '/',
    ...(remember ? { expires } : {}),
  });
  return sessionId;
}

async function loadUser(userId: string): Promise<UserRow> {
  return (await getPool().query<UserRow>('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
}

/**
 * Confere um código TOTP com anti-reuso: o passo de tempo aceito é gravado e um passo igual ou anterior
 * é recusado (o mesmo código não serve duas vezes). Segredos antigos em texto claro são cifrados aqui.
 * Devolve 'ok', 'invalid' (código errado) ou 'reused' (código já usado).
 */
async function checkTotp(user: UserRow, code: string): Promise<'ok' | 'invalid' | 'reused'> {
  if (!user.totp_secret) return 'invalid';
  const secret = open(user.totp_secret, user.id);
  const step = totpStep(secret, code.trim());
  if (step === null) return 'invalid';
  const r = await getPool().query(
    `UPDATE users SET totp_last_step = $2, failed_logins = 0
      WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`,
    [user.id, step],
  );
  if (!r.rowCount) return 'reused';
  if (needsReseal(user.totp_secret)) {
    await getPool().query('UPDATE users SET totp_secret = $2 WHERE id = $1', [user.id, seal(secret, user.id)]);
  }
  return 'ok';
}

/** Exige um código TOTP válido e inédito (ações sensíveis com sessão já aberta). Código errado conta como falha. */
async function assertTotp(user: UserRow, code: string): Promise<void> {
  const result = await checkTotp(user, code);
  if (result === 'reused') throw unauthorized('MFA_CODE_REUSED', 'Este código já foi usado. Aguarde o próximo código do aplicativo.');
  if (result !== 'ok') {
    await registerFailure(user.id);
    throw unauthorized('INVALID_MFA', 'Código inválido');
  }
}

/** Executa `fn` numa transação de uma conexão própria (operações de segurança: tudo ou nada). */
export async function inTransaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { broken = e as Error; });
    throw err;
  } finally {
    client.release(broken);
  }
}

/** Gera novos códigos de recuperação (os anteriores deixam de valer) e devolve os códigos em claro, uma única vez. */
async function issueRecoveryCodes(db: PoolClient, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await db.query('UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
  for (const c of codes) {
    await db.query('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [userId, recoveryCodeHash(userId, c)]);
  }
  return codes;
}

const byUser = (req: FastifyRequest) => req.auth?.userId ?? null;
const byBodyEmail = (req: FastifyRequest) => {
  const e = (req.body as { email?: unknown } | undefined)?.email;
  return typeof e === 'string' ? e.trim().toLowerCase().slice(0, 254) : null;
};

export async function authRoutes(app: FastifyInstance) {
  app.post(
    '/api/auth/login',
    { preHandler: [rateLimit(RULES.loginIp, (r) => r.ip), rateLimit(RULES.loginAccount, byBodyEmail)] },
    async (req, reply) => {
      const body = z.object({ email: emailSchema, password: passwordInput.min(1), remember: z.boolean().default(true) }).parse(req.body);
      const { rows } = await getPool().query<UserRow>('SELECT * FROM users WHERE email = $1', [body.email]);
      const user = rows[0];
      if (!user) {
        await verifyPassword(await dummyHash, body.password);
        throw unauthorized('INVALID_CREDENTIALS', 'E-mail ou senha incorretos');
      }
      if (user.locked_until && user.locked_until > new Date()) throw lockedError(user.locked_until);
      if (!(await verifyPassword(user.password_hash, body.password))) {
        const locked = await registerFailure(user.id);
        await securityEvent(req, user.id, locked ? 'login.locked' : 'login.failed');
        throw unauthorized('INVALID_CREDENTIALS', 'E-mail ou senha incorretos');
      }
      // Dispositivo marcado como confiável: não pede o código de novo.
      const trusted = user.totp_enabled && (await isTrustedDevice(user.id, req.cookies?.[TRUSTED_COOKIE]));
      // A senha certa só vale se a conta não foi bloqueada no meio tempo por tentativas simultâneas.
      // As falhas só são zeradas com a autenticação COMPLETA: com o código do 2FA ainda pendente, elas continuam
      // contando (refazer o login não "limpa" tentativas erradas de código).
      const ok = await getPool().query(
        `UPDATE users SET failed_logins = CASE WHEN $2 THEN 0 ELSE failed_logins END, locked_until = NULL
          WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now())`,
        [user.id, !user.totp_enabled || trusted],
      );
      if (!ok.rowCount) throw lockedError(await lockedUntil(user.id));

      // REQ-24 (D-01): a exigência é decidida aqui, no login, e fica fixa na sessão.
      // Vale para os consultórios em que a pessoa atende e para os que ela administra como Master.
      const clinicRequires = await withTenant({ userId: user.id }, async (db) =>
        Boolean((await db.query(
          `SELECT 1 FROM clinics c
            WHERE c.require_mfa
              AND (app_is_master(c.account_id)
                   OR EXISTS (SELECT 1 FROM memberships m WHERE m.clinic_id = c.id AND m.user_id = $1 AND m.active))
            LIMIT 1`,
          [user.id],
        )).rowCount),
      );
      const mfaRequired = requiresMfa({ userEnabled: user.totp_enabled, clinicRequires });
      const sessionId = await startSession(reply, user.id, req, mfaRequired, body.remember);
      if (trusted) await updateSession(sessionId, { mfaVerified: true });
      await securityEvent(req, user.id, 'login.success', { mfaRequired });
      return { ok: true };
    },
  );

  // Cadastro do cliente: cria a pessoa e a CONTA dela (a clínica), numa transação. Quem se cadastra é o Master
  // responsável pela assinatura (o banco cria esse vínculo).
  // - Sem `clinicName` (caminho das telas): a conta nasce sem unidade e sem plano, em modo visualização. A pessoa
  //   escolhe o plano e, antes do teste ou da assinatura, cadastra a clínica (POST .../onboarding).
  // - Com `clinicName` (caminho antigo, usado pela operação e pelos testes): cria também a 1ª unidade e, com plano,
  //   já começa o teste grátis.
  // - "Você também atende?" (`attends`): quem atende informa o CRO e já entra como dentista do consultório; quem
  //   só administra fica Master, sem função de atendimento. Sem a resposta, vale o que o CRO indicar.
  app.post('/api/auth/signup', { preHandler: rateLimit(RULES.signupIp, (r) => r.ip) }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(3, 'Informe seu nome completo').max(120),
        email: emailSchema,
        password: passwordInput,
        clinicName: z.string().trim().min(2, 'Informe o nome da clínica').max(120).optional().nullable(),
        cro: z.string().trim().max(30).optional().nullable(),
        attends: z.boolean().optional(),
        plan: z.enum(PLANS, { errorMap: () => ({ message: 'Escolha o plano Simples ou o Max' }) }).optional().nullable(),
        acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Aceite os Termos de Uso e a Política de Privacidade' }) }),
      })
      .parse(req.body);
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest(problem);
    const attends = body.attends ?? Boolean(body.cro);
    if (attends && !body.cro) throw badRequest('Para atender como dentista, informe o seu CRO.');
    const withUnit = Boolean(body.clinicName);
    // Sem unidade não há teste: o plano escolhido no site só é lembrado pela tela (endereço).
    const plan = withUnit ? body.plan ?? null : null;
    await assertLegalPublished();
    const exists = await getPool().query('SELECT 1 FROM users WHERE email = $1', [body.email]);
    if (exists.rowCount) throw conflict('Já existe uma conta com este e-mail. Entre com sua senha.');

    const passwordHash = await hashPassword(body.password);
    const clinicId = randomUUID();
    const userId = await withTenant({ clinicId }, async (db) => {
      const uid = (
        await db.query<{ id: string }>(
          'INSERT INTO users (email, name, cro, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
          [body.email, body.name, body.cro || null, passwordHash],
        )
      ).rows[0].id;
      // A partir daqui a transação age em nome da pessoa recém-criada: as políticas de `accounts` e `clinics`
      // conferem que ela só cria a própria conta e só põe clínica numa conta de que é Master.
      await db.query("SELECT set_config('app.user_id', $1, true)", [uid]);
      // REQ-03: o aceite marcado no cadastro é registrado com versão, data, IP e navegador.
      await acceptCurrentLegal(db, uid, req);
      const accountId = (
        await db.query<{ id: string }>(
          `INSERT INTO accounts (name, owner_user_id, plan, trial_ends_at)
           VALUES ($1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE now() + make_interval(days => $4) END) RETURNING id`,
          [body.clinicName || 'Nova clínica', uid, plan, TRIAL_DAYS],
        )
      ).rows[0].id;
      if (!withUnit) return uid;
      await db.query(
        'INSERT INTO clinics (id, account_id, name, tech_lead_name, tech_lead_cro) VALUES ($1, $2, $3, $4, $5)',
        [clinicId, accountId, body.clinicName, body.name, body.cro || null],
      );
      // Função no consultório: quem informou o CRO atende como dentista. Sem CRO, a pessoa é só Master
      // (administra a conta pelo workspace) e define a própria função depois, se for atender.
      if (attends) await db.query("INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, 'dentist')", [clinicId, uid]);
      await db.query(
        'INSERT INTO anamnesis_templates (clinic_id, version, title, questions, created_by) VALUES ($1, 1, $2, $3, $4)',
        [clinicId, DEFAULT_ANAMNESIS.title, JSON.stringify(DEFAULT_ANAMNESIS.questions), uid],
      );
      await db.query(
        "INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, metadata, ip) VALUES ($1, $2, 'clinic.signup', 'clinic', $1, $3, $4)",
        [clinicId, uid, JSON.stringify({ plan }), req.ip],
      );
      return uid;
    });
    const sessionId = await startSession(reply, userId, req);
    // Quem atende já entra no consultório; quem só administra começa pelo workspace.
    if (attends && withUnit) await updateSession(sessionId, { clinicId });
    await securityEvent(req, userId, 'account.created', { via: 'signup' });
    reply.code(201);
    return { ok: true, trialDays: TRIAL_DAYS, attends, plan };
  });

  app.post('/api/auth/logout', { preHandler: [requireSession] }, async (req, reply) => {
    const a = auth(req);
    await revokeSession(a.sessionId);
    await securityEvent(req, a.userId, 'logout');
    reply.clearCookie(config.session.cookieName, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: [requireSession] }, async (req) => {
    const a = auth(req);
    const user = await loadUser(a.userId);
    const mfaDone = !a.mfaRequired || a.mfaVerified;
    const data = mfaDone
      ? await withTenant({ userId: a.userId, clinicId: a.clinicId }, async (db) => {
          const clinics = (
            await db.query(
              `SELECT c.id, c.name, c.account_id AS "accountId", ${effectiveStatusSql('a')} AS "billingStatus", m.role, c.address->>'city' AS city
                 FROM memberships m JOIN clinics c ON c.id = m.clinic_id JOIN accounts a ON a.id = c.account_id
                WHERE m.user_id = $1 AND m.active ORDER BY c.name`,
              [a.userId],
            )
          ).rows;
          // Contas que a pessoa administra (workspace). `responsible`: é quem responde pela assinatura.
          // `planPending`: a conta ainda não escolheu o plano (a tela leva o responsável a "Escolha o seu plano").
          const masterOf = (
            await db.query(
              `SELECT a.id AS "accountId", a.name, (a.owner_user_id = $1) AS responsible, ${planPendingSql('a')} AS "planPending"
                 FROM account_masters m JOIN accounts a ON a.id = m.account_id
                WHERE m.user_id = $1 AND m.revoked_at IS NULL ORDER BY a.created_at, a.id`,
              [a.userId],
            )
          ).rows;
          const branding = a.clinicId
            ? (
                await db.query<{ accentColor: string | null; logoVersion: string | null }>(
                  `SELECT c.accent_color AS "accentColor", b.logo_sha256 AS "logoVersion"
                     FROM clinics c LEFT JOIN clinic_branding b ON b.clinic_id = c.id WHERE c.id = $1`,
                  [a.clinicId],
                )
              ).rows[0] ?? null
            : null;
          return { clinics, masterOf, branding };
        })
      : { clinics: [], masterOf: [], branding: null };
    return {
      // Aparência pessoal: null enquanto a pessoa não escolher (a interface usa o padrão).
      user: { id: user.id, name: user.name, email: user.email, cro: user.cro, appearance: storedAppearance(user.appearance) },
      mfa: {
        required: a.mfaRequired,
        verified: a.mfaVerified,
        enabled: user.totp_enabled,
        trustedDevices: user.totp_enabled ? await countTrustedDevices(user.id) : 0,
      },
      pendingLegal: mfaDone ? a.pendingLegal : [],
      clinics: data.clinics,
      masterOf: data.masterOf,
      current: a.clinicId
        ? {
            clinicId: a.clinicId,
            accountId: a.accountId,
            master: a.master,
            role: a.role,
            permissions: a.permissions,
            billingStatus: a.billingStatus,
            suspensionReason: a.suspensionReason,
            trialEndsAt: a.trialEndsAt,
            trialDaysLeft: a.trialDaysLeft,
            plan: a.plan,
            features: a.features,
            limits: a.limits,
            // Identidade do consultório (recurso do plano, como o logotipo): cor da marca no monograma.
            accentColor: a.features.includes('branding') ? data.branding?.accentColor ?? null : null,
            // Muda quando o logotipo muda (evita cache antigo no navegador).
            logoVersion: a.features.includes('branding') ? data.branding?.logoVersion?.slice(0, 12) ?? null : null,
          }
        : null,
    };
  });

  // REQ-24: cadastro do autenticador por QR code — pelo próprio usuário (Configurações · Segurança)
  // ou no login, quando o consultório exige 2FA e o usuário ainda não cadastrou.
  app.post('/api/auth/2fa/setup', { preHandler: [requireSession, rateLimit(RULES.mfa, byUser)] }, async (req) => {
    const a = auth(req);
    const user = await loadUser(a.userId);
    if (user.totp_enabled) throw new HttpError(409, 'MFA_ALREADY_ENABLED', 'Autenticador já configurado');
    const secret = newTotpSecret();
    // O segredo é gravado cifrado (AES-256-GCM, chave fora do banco).
    await getPool().query('UPDATE users SET totp_secret = $2, totp_last_step = NULL WHERE id = $1', [a.userId, seal(secret, a.userId)]);
    const uri = totpUri(user.email, secret);
    // QR gerado no servidor: o segredo não passa por nenhum serviço externo.
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
    return { secret, uri, qr };
  });

  app.post('/api/auth/2fa/verify', { preHandler: [requireSession, rateLimit(RULES.mfa, byUser)] }, async (req, reply) => {
    const a = auth(req);
    const { code, rememberDevice } = z
      .object({ code: z.string().trim().max(12), rememberDevice: z.boolean().default(false) })
      .parse(req.body);
    const user = await loadUser(a.userId);
    if (user.locked_until && user.locked_until > new Date()) throw lockedError(user.locked_until);
    if (!user.totp_secret) throw new HttpError(409, 'MFA_SETUP_REQUIRED', 'Configure o autenticador primeiro');
    const activating = !user.totp_enabled;
    const result = await checkTotp(user, code);
    if (result === 'reused') {
      throw unauthorized('MFA_CODE_REUSED', 'Este código já foi usado. Aguarde o próximo código do aplicativo.');
    }
    if (result !== 'ok') {
      const locked = await registerFailure(user.id);
      await securityEvent(req, user.id, locked ? 'mfa.locked' : 'mfa.failed');
      if (locked) throw lockedError(await lockedUntil(user.id));
      throw unauthorized('INVALID_MFA', 'Código inválido');
    }
    let recoveryCodes: string[] | undefined;
    if (activating) {
      // Ativação numa transação só: liga o 2FA, gera os códigos de recuperação e encerra as outras sessões
      // abertas antes dele. Se algo falhar, nada muda e a pessoa tenta de novo com o próximo código.
      recoveryCodes = await inTransaction(async (db) => {
        await db.query('UPDATE users SET totp_enabled = true WHERE id = $1', [user.id]);
        const codes = await issueRecoveryCodes(db, user.id);
        await revokeUserSessions(user.id, a.sessionId, db);
        return codes;
      });
      await securityEvent(req, user.id, 'mfa.enabled');
    } else {
      await securityEvent(req, user.id, 'mfa.verified');
    }
    await updateSession(a.sessionId, { mfaVerified: true });
    if (rememberDevice) await trustDevice(reply, a.userId, req.ip, req.headers['user-agent']);
    return { ok: true, recoveryCodes };
  });

  // Entrada com código de recuperação (celular perdido). Cada código vale uma vez.
  app.post('/api/auth/2fa/recover', { preHandler: [requireSession, rateLimit(RULES.mfa, byUser)] }, async (req) => {
    const a = auth(req);
    const { code } = z.object({ code: z.string().trim().min(6).max(20) }).parse(req.body);
    const user = await loadUser(a.userId);
    if (user.locked_until && user.locked_until > new Date()) throw lockedError(user.locked_until);
    if (!user.totp_enabled) throw new HttpError(409, 'MFA_NOT_ENABLED', '2FA não está ativado');
    const used = await getPool().query(
      'UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL',
      [user.id, recoveryCodeHash(user.id, code)],
    );
    if (!used.rowCount) {
      const locked = await registerFailure(user.id);
      await securityEvent(req, user.id, locked ? 'mfa.locked' : 'mfa.recovery_failed');
      if (locked) throw lockedError(await lockedUntil(user.id));
      throw unauthorized('INVALID_MFA', 'Código de recuperação inválido ou já usado');
    }
    await getPool().query('UPDATE users SET failed_logins = 0 WHERE id = $1', [user.id]);
    await updateSession(a.sessionId, { mfaVerified: true });
    const remaining = (
      await getPool().query<{ n: number }>('SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [user.id])
    ).rows[0].n;
    await securityEvent(req, user.id, 'mfa.recovery_used', { remaining });
    return { ok: true, remaining };
  });

  // Novos códigos de recuperação (os anteriores deixam de valer). Exige um código atual do aplicativo.
  app.post('/api/auth/2fa/recovery-codes', { preHandler: [requireSession, requireMfa, rateLimit(RULES.mfa, byUser)] }, async (req) => {
    const a = auth(req);
    const { code } = z.object({ code: z.string().trim().max(12) }).parse(req.body);
    const user = await loadUser(a.userId);
    if (!user.totp_enabled) throw new HttpError(409, 'MFA_NOT_ENABLED', '2FA não está ativado');
    await assertTotp(user, code);
    const recoveryCodes = await inTransaction((db) => issueRecoveryCodes(db, user.id));
    await securityEvent(req, user.id, 'mfa.recovery_regenerated');
    return { recoveryCodes };
  });

  // Desativar o 2FA exige um código válido e não é permitido se algum consultório exigir 2FA.
  app.post('/api/auth/2fa/disable', { preHandler: [requireSession, requireMfa, rateLimit(RULES.mfa, byUser)] }, async (req) => {
    const a = auth(req);
    const { code } = z.object({ code: z.string().trim().max(12) }).parse(req.body);
    const user = await loadUser(a.userId);
    if (!user.totp_enabled || !user.totp_secret) throw new HttpError(409, 'MFA_NOT_ENABLED', '2FA não está ativado');
    const required = await withTenant({ userId: a.userId }, async (db) =>
      (await db.query(
        'SELECT 1 FROM memberships m JOIN clinics c ON c.id = m.clinic_id WHERE m.user_id = $1 AND m.active AND c.require_mfa',
        [a.userId],
      )).rowCount,
    );
    if (required) throw forbidden('Uma unidade à qual você está vinculado exige 2FA', 'MFA_REQUIRED_BY_CLINIC');
    await assertTotp(user, code);
    await inTransaction(async (db) => {
      await db.query('UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last_step = NULL WHERE id = $1', [a.userId]);
      await db.query('UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [a.userId]);
      await db.query('UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [a.userId]);
      await revokeUserSessions(a.userId, a.sessionId, db);
    });
    await securityEvent(req, a.userId, 'mfa.disabled');
    return { ok: true };
  });

  // "Esquecer dispositivos": o código volta a ser pedido em todos os navegadores.
  app.post('/api/auth/trusted-devices/revoke', { preHandler: [requireSession, requireMfa] }, async (req, reply) => {
    const a = auth(req);
    await revokeTrustedDevices(a.userId);
    await securityEvent(req, a.userId, 'mfa.devices_revoked');
    reply.clearCookie(TRUSTED_COOKIE, { path: '/api/auth' });
    return { ok: true };
  });

  // Volta ao seletor de consultório (tela 09).
  app.post('/api/auth/leave-clinic', { preHandler: [requireSession] }, async (req) => {
    await updateSession(auth(req).sessionId, { clinicId: null });
    return { ok: true };
  });

  // REQ-26: só é possível entrar em consultório com vínculo ativo (RLS confirma). Isso vale também para o Master:
  // ele administra a clínica pelo workspace, mas só entra no atendimento se tiver função nela.
  app.post('/api/auth/select-clinic', { preHandler: [requireSession, requireMfa, requireTerms] }, async (req) => {
    const a = auth(req);
    const { clinicId } = z.object({ clinicId: z.string().uuid() }).parse(req.body);
    const access = await withTenant({ userId: a.userId }, async (db) => {
      const r = await db.query<{ member: boolean; master: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM memberships WHERE user_id = $1 AND clinic_id = $2 AND active) AS member,
                app_is_clinic_master($2) AS master`,
        [a.userId, clinicId],
      );
      return r.rows[0];
    });
    if (!access.member) {
      if (access.master) {
        throw forbidden('Você administra esta unidade, mas ainda não tem função de atendimento nela. Defina a sua função em Usuários e acessos, no workspace.', 'NO_FUNCTION');
      }
      throw forbidden('Você não tem vínculo com esta unidade');
    }
    await updateSession(a.sessionId, { clinicId });
    await withTenant({ userId: a.userId, clinicId }, async (db) => {
      await db.query(
        `INSERT INTO audit_log (clinic_id, user_id, action, entity, entity_id, ip) VALUES ($1, $2, 'session.enter_clinic', 'clinic', $1, $3)`,
        [clinicId, a.userId, req.ip],
      );
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // Recuperação de senha
  // ---------------------------------------------------------------------------

  /** O front pergunta antes se há envio de e-mail configurado (sem e-mail, a orientação é procurar o suporte). */
  app.get('/api/auth/password/options', async () => ({ emailRecovery: Boolean(getMailer()) }));

  // Resposta igual exista ou não a conta (não revela quem tem cadastro).
  app.post(
    '/api/auth/password/forgot',
    { preHandler: [rateLimit(RULES.passwordForgotIp, (r) => r.ip), rateLimit(RULES.passwordForgotAccount, byBodyEmail)] },
    async (req) => {
      const { email } = z.object({ email: emailSchema }).parse(req.body);
      const mailer = getMailer();
      if (!mailer) {
        throw new HttpError(503, 'EMAIL_UNAVAILABLE',
          'A recuperação por e-mail ainda não está disponível. Fale com o suporte do Fichaclin para receber um link de redefinição.');
      }
      const user = (await getPool().query<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = $1', [email])).rows[0];
      if (user) {
        const link = await createResetLink(user.id, 'email', req.ip);
        try {
          await mailer.send({
            to: email,
            subject: 'Fichaclin: redefinição de senha',
            text: `Olá, ${user.name}.\n\nPara criar uma nova senha, abra o link abaixo (válido por 1 hora):\n${link}\n\n` +
              'Se você não pediu a redefinição, ignore este e-mail: sua senha continua a mesma.',
          });
          await securityEvent(req, user.id, 'password.reset_requested');
        } catch (err) {
          req.log.error({ err: (err as Error).message }, 'falha ao enviar e-mail de redefinição');
        }
      }
      return { ok: true };
    },
  );

  app.post('/api/auth/password/reset', { preHandler: rateLimit(RULES.tokenIp, (r) => r.ip) }, async (req) => {
    const body = z.object({ token: z.string().min(20).max(200), password: passwordInput }).parse(req.body);
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest(problem);
    const passwordHash = await hashPassword(body.password);
    const client = await getPool().connect();
    let userId: string;
    try {
      await client.query('BEGIN');
      // Uso único garantido pelo próprio UPDATE (duas abas ao mesmo tempo: só uma consegue).
      const t = await client.query<{ user_id: string }>(
        `UPDATE password_reset_tokens SET used_at = now()
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
        [sha256(body.token)],
      );
      if (!t.rows[0]) throw badRequest('Link inválido ou expirado. Peça um novo link de redefinição.');
      userId = t.rows[0].user_id;
      await client.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [userId, passwordHash]);
      await revokeUserSessions(userId, undefined, client);
      await client.query('UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    await securityEvent(req, userId, 'password.reset');
    return { ok: true };
  });
}

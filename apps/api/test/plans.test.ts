import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { entitlements, planCatalog } from '../src/domain/entitlements.js';
import { runTrialReminders } from '../src/services/jobs.js';
import { setMailer, type MailMessage } from '../src/services/mailer.js';
import { APP_URL, harness, OWNER_URL } from './helpers.js';

/** Planos Simples e Max: escolha no cadastro ou no primeiro acesso, teste grátis uma vez por conta e lembretes. */
let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);
const PASSWORD = 'senha-teste-123';

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
});

afterAll(async () => {
  setMailer(null);
  await app.close();
  await owner.end();
  await closePool();
});

const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0];
const userId = async (email: string) => (await owner.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id as string;
const accountRow = async (id: string) => (await owner.query('SELECT * FROM accounts WHERE id = $1', [id])).rows[0];
const daysFromNow = (iso: string | Date) => (new Date(iso).getTime() - Date.now()) / 86400000;

/** Cadastro público com os campos dados; devolve a sessão e a conta de quem contratou. */
async function contract(extra: Record<string, unknown>, email: string, clinicName: string) {
  const r = await h.anon('POST', '/api/auth/signup', { name: 'Pessoa Fictícia', email, password: PASSWORD, clinicName, acceptTerms: true, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const session = h.session(cookieOf(r));
  const me = (await session.call('GET', '/api/auth/me')).body;
  return { session, me, accountId: me.masterOf[0].accountId as string, body: r.body };
}

describe('Catálogo dos planos', () => {
  it('é público e traz os preços, o teste de 7 dias e o que cada plano inclui', async () => {
    const r = await h.anon('GET', '/api/plans');
    expect(r.status).toBe(200);
    expect(r.body).toEqual(planCatalog());
    expect(r.body).toMatchObject({ trialDays: 7, includedClinics: 1, additionalClinicPriceCents: null });
    expect(r.body.plans.map((p: any) => [p.key, p.label, p.monthlyPriceCents])).toEqual([['simples', 'Simples', 8990], ['max', 'Max', 14990]]);
    const featuresOf = (key: string) => r.body.plans.find((p: any) => p.key === key).features.map((f: any) => f.key);
    expect(featuresOf('simples')).toEqual(['branding']);
    expect(featuresOf('max')).toEqual(['branding', 'automations', 'ai_radiografia', 'model3d']);
    // O que ainda não está em operação sai marcado, para as telas e o site mostrarem "em breve".
    const soon = r.body.plans.find((p: any) => p.key === 'max').features.filter((f: any) => f.comingSoon).map((f: any) => f.key);
    expect(soon).toEqual(['automations', 'ai_radiografia']);
    expect(r.body.essentials.map((e: any) => e.label)).toContain('Exportação de todos os dados');
    // Cada item traz o detalhe que o cartão do plano mostra ao ser aberto.
    expect(r.body.essentials.every((e: any) => e.details.length > 0)).toBe(true);
    expect(r.body.plans[1].features.every((f: any) => f.details.length > 0)).toBe(true);
    expect(r.body.changeReasons.map((x: any) => x.key)).toEqual(['preco', 'nao_uso', 'faltou_algo', 'em_breve', 'outro']);
  });

  it('o Modelo 3D é só do Max, mas o operador pode liberar para uma conta', () => {
    expect(entitlements({ status: 'trial', plan: 'max', overrides: {} }).features).toContain('model3d');
    expect(entitlements({ status: 'active', plan: 'simples', overrides: {} }).features).not.toContain('model3d');
    expect(entitlements({ status: 'active', plan: 'simples', overrides: { model3d: true } }).features).toContain('model3d');
  });
});

describe('Cadastro com o plano escolhido', () => {
  it('o teste grátis começa no cadastro, já no plano que veio escolhido', async () => {
    const { session, me, accountId, body } = await contract({ plan: 'max', cro: 'CRO-SP 70001', attends: true }, 'plano.max@dev.fichaclin.test', 'Consultório Plano Max');
    expect(body).toMatchObject({ plan: 'max', attends: true, trialDays: 7 });
    expect(me.current).toMatchObject({ role: 'dentist', master: true, billingStatus: 'trial', plan: 'max', trialDaysLeft: 7 });
    expect(me.current.features).toEqual(['branding', 'automations', 'ai_radiografia', 'model3d']);
    const account = await accountRow(accountId);
    expect(daysFromNow(account.trial_ends_at)).toBeGreaterThan(6.9);
    expect(daysFromNow(account.trial_ends_at)).toBeLessThanOrEqual(7);
    expect((await session.call('POST', '/api/patients', { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-7001' })).status).toBe(201);
    // Quem já tem plano não escolhe de novo por aqui (o teste não recomeça).
    const again = await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'simples' });
    expect(again.status).toBe(409);
    expect((await accountRow(accountId)).plan).toBe('max');
  });

  it('recusa plano que não existe', async () => {
    const r = await h.anon('POST', '/api/auth/signup', {
      name: 'Pessoa Fictícia', email: 'plano.errado@dev.fichaclin.test', password: PASSWORD, clinicName: 'Consultório Plano Errado', acceptTerms: true, plan: 'premium',
    });
    expect(r.status).toBe(400);
    expect((await owner.query("SELECT 1 FROM users WHERE email = 'plano.errado@dev.fichaclin.test'")).rowCount).toBe(0);
  });

  it('"Você também atende?": quem atende informa o CRO; quem só administra não entra no atendimento', async () => {
    const semCro = await h.anon('POST', '/api/auth/signup', {
      name: 'Pessoa Fictícia', email: 'atende.sem.cro@dev.fichaclin.test', password: PASSWORD, clinicName: 'Consultório Sem Registro', acceptTerms: true,
      plan: 'simples', attends: true,
    });
    expect(semCro.status).toBe(400);
    expect((await owner.query("SELECT 1 FROM users WHERE email = 'atende.sem.cro@dev.fichaclin.test'")).rowCount).toBe(0);

    // Informou o CRO, mas respondeu que só administra: é Master, sem função de atendimento.
    const { me, body } = await contract({ plan: 'simples', attends: false, cro: 'CRO-SP 70002' }, 'so.administra@dev.fichaclin.test', 'Rede Só Administra');
    expect(body.attends).toBe(false);
    expect(me.current).toBeNull();
    expect(me.clinics).toEqual([]);
    expect(me.masterOf).toHaveLength(1);
  });
});

describe('Cadastro sem plano: "Escolha o seu plano"', () => {
  it('a conta fica parada (somente leitura) até o responsável escolher; a escolha inicia o teste de 7 dias', async () => {
    const { session, me, accountId, body } = await contract({ cro: 'CRO-SP 70003' }, 'sem.plano@dev.fichaclin.test', 'Consultório Sem Plano');
    expect(body).toMatchObject({ plan: null, attends: true });
    const before = await accountRow(accountId);
    expect(before).toMatchObject({ plan: null, trial_ends_at: null, billing_status: 'trial' });
    expect(me.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'plan_required', plan: null, trialDaysLeft: null });
    expect(me.current.features).toEqual([]);
    // A entrada sabe que falta escolher o plano, e o seletor de consultório já mostra somente leitura.
    expect(me.masterOf).toEqual([{ accountId, name: 'Consultório Sem Plano', responsible: true, planPending: true }]);
    expect(me.clinics[0]).toMatchObject({ billingStatus: 'suspended' });

    // Nada é gravado enquanto não houver plano; ler continua possível.
    const write = await session.call('POST', '/api/patients', { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-7003' });
    expect(write.status).toBe(402);
    expect(write.body.code).toBe('PLAN_REQUIRED');
    expect((await session.call('GET', '/api/patients')).status).toBe(200);
    const overview = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body.account;
    expect(overview).toMatchObject({ plan: null, billingStatus: 'suspended', suspensionReason: 'plan_required', writable: false, responsible: true });
    const clinic = await session.call('POST', `/api/workspace/accounts/${accountId}/clinics`, { name: 'Segunda Unidade' });
    expect(clinic.status).toBe(402);
    expect(clinic.body.code).toBe('PLAN_REQUIRED');

    // Outro Master da conta não escolhe o plano: só quem responde pela assinatura.
    const outro = await contract({ plan: 'simples' }, 'outro.master@dev.fichaclin.test', 'Rede Outro Master');
    const outroId = await userId('outro.master@dev.fichaclin.test');
    await owner.query('INSERT INTO account_masters (account_id, user_id, created_by) VALUES ($1, $2, $3)', [accountId, outroId, before.owner_user_id]);
    const denied = await outro.session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'max' });
    expect(denied.status).toBe(403);
    // O banco confere de novo, mesmo que a API fosse contornada.
    const db = new pg.Client({ connectionString: APP_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.user_id', $1, true)", [outroId]);
      await expect(db.query("SELECT choose_account_plan($1, 'max', 7)", [accountId])).rejects.toThrow(/responsável pela assinatura/);
    } finally {
      await db.query('ROLLBACK').catch(() => {});
      await db.end();
    }
    // Quem não é Master da conta nem fica sabendo que ela existe.
    const estranho = await contract({ plan: 'simples' }, 'estranho.plano@dev.fichaclin.test', 'Rede Estranha');
    expect((await estranho.session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'max' })).status).toBe(404);
    expect((await accountRow(accountId)).plan).toBeNull();

    expect((await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'premium' })).status).toBe(400);
    const chosen = await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'max' });
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
    expect(chosen.body).toMatchObject({ ok: true, plan: 'max', trialDays: 7 });
    expect(daysFromNow(chosen.body.trialEndsAt)).toBeGreaterThan(6.9);
    expect(daysFromNow(chosen.body.trialEndsAt)).toBeLessThanOrEqual(7);
    const after = (await session.call('GET', '/api/auth/me')).body.current;
    expect(after).toMatchObject({ billingStatus: 'trial', suspensionReason: null, plan: 'max', trialDaysLeft: 7 });
    expect(after.features).toContain('model3d');
    const meAfter = (await session.call('GET', '/api/auth/me')).body;
    expect(meAfter.masterOf[0]).toMatchObject({ planPending: false });
    expect(meAfter.clinics[0]).toMatchObject({ billingStatus: 'trial' });
    expect((await session.call('POST', '/api/patients', { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-7003' })).status).toBe(201);

    // A escolha fica na auditoria da clínica, e não se repete.
    const audit = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'account.plan_chosen'", [after.clinicId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ plan: 'max', trialEndsAt: chosen.body.trialEndsAt });
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [after.clinicId])).rows[0].b).toBeNull();
    expect((await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'simples' })).status).toBe(409);
    expect(new Date((await accountRow(accountId)).trial_ends_at).toISOString()).toBe(chosen.body.trialEndsAt);
  });

  it('o teste grátis vale uma vez por conta: escolher o plano depois não devolve dias', async () => {
    const { session, accountId } = await contract({ cro: 'CRO-SP 70004' }, 'teste.unico@dev.fichaclin.test', 'Consultório Teste Único');
    // Conta que já teve o seu teste (vencido) e está sem plano.
    await owner.query("UPDATE accounts SET trial_ends_at = now() - interval '2 days' WHERE id = $1", [accountId]);
    const ended = new Date((await accountRow(accountId)).trial_ends_at).toISOString();
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'trial_expired' });
    const chosen = await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'simples' });
    expect(chosen.status).toBe(200);
    expect(chosen.body.trialEndsAt).toBe(ended);
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'trial_expired', plan: 'simples' });
  });
});

describe('Lembretes do teste grátis por e-mail', () => {
  const EMAIL = 'lembrete.teste@dev.fichaclin.test';
  const notices = async (accountId: string) =>
    (await owner.query('SELECT kind FROM account_notices WHERE account_id = $1 ORDER BY kind', [accountId])).rows.map((r) => r.kind);
  const endIn = (accountId: string, interval: string) =>
    owner.query(`UPDATE accounts SET trial_ends_at = now() + interval '${interval}' WHERE id = $1`, [accountId]);

  it('avisa quem responde pela assinatura no 5º e no 7º dia, uma vez cada; sem provedor nada é marcado', async () => {
    const { accountId } = await contract({ plan: 'max' }, EMAIL, 'Rede Lembrete');
    const sent: MailMessage[] = [];
    const mine = () => sent.filter((m) => m.to === EMAIL);

    // Sem provedor de e-mail: nada é enviado nem marcado como avisado.
    setMailer(null);
    await endIn(accountId, '60 hours');
    expect(await runTrialReminders()).toBe(0);
    expect(await notices(accountId)).toEqual([]);

    setMailer({ send: async (m) => void sent.push(m) });
    try {
      // Começo do teste (faltam mais de 3 dias): ainda não é hora.
      await endIn(accountId, '6 days');
      await runTrialReminders();
      expect(mine()).toEqual([]);

      // 5º dia: um aviso, mesmo com a rotina rodando em paralelo (várias réplicas) e de novo depois.
      await endIn(accountId, '60 hours');
      await Promise.all([runTrialReminders(), runTrialReminders(), runTrialReminders()]);
      await runTrialReminders();
      expect(mine()).toHaveLength(1);
      expect(mine()[0].subject).toBe('Seu teste grátis do Fichaclin está acabando');
      expect(mine()[0].text).toContain('plano Max');
      expect(mine()[0].text).toContain('Rede Lembrete');
      expect(mine()[0].text).toContain('/workspace');
      expect(await notices(accountId)).toEqual(['trial_day5']);

      // 7º dia (último): o segundo aviso, também uma vez só.
      await endIn(accountId, '10 hours');
      await runTrialReminders();
      await runTrialReminders();
      expect(mine()).toHaveLength(2);
      expect(mine()[1].subject).toBe('Último dia do seu teste grátis do Fichaclin');
      expect(await notices(accountId)).toEqual(['trial_day5', 'trial_day7']);

      // Teste vencido ou conta já assinante: nenhum aviso.
      await endIn(accountId, '-1 hour');
      await runTrialReminders();
      expect(mine()).toHaveLength(2);
    } finally {
      setMailer(null);
    }
  });

  it('quem assina antes do fim do teste não recebe lembrete', async () => {
    const email = 'lembrete.assinante@dev.fichaclin.test';
    const { accountId } = await contract({ plan: 'simples' }, email, 'Rede Assinante');
    await owner.query("UPDATE accounts SET billing_status = 'active', trial_ends_at = now() + interval '10 hours' WHERE id = $1", [accountId]);
    const sent: MailMessage[] = [];
    setMailer({ send: async (m) => void sent.push(m) });
    try {
      await runTrialReminders();
      expect(sent.filter((m) => m.to === email)).toEqual([]);
      expect(await notices(accountId)).toEqual([]);
    } finally {
      setMailer(null);
    }
  });

  it('o papel da aplicação não lê nem grava a lista de avisos diretamente', async () => {
    const db = new pg.Client({ connectionString: APP_URL });
    await db.connect();
    try {
      await expect(db.query('SELECT * FROM account_notices')).rejects.toThrow(/permission denied/);
    } finally {
      await db.end();
    }
  });
});

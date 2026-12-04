import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { runSubscriptionCycles } from '../src/services/jobs.js';
import { setMailer, type MailMessage } from '../src/services/mailer.js';
import { activateSubscription, listSubscriptionRequests, recordPayment } from '../src/services/subscription-admin.js';
import { APP_URL, harness, OWNER_URL, type Session } from './helpers.js';

/**
 * Assinatura sem meio de pagamento integrado: pedido ("Assinar agora"), ativação pela operação, troca de plano,
 * cancelamento, clínica adicional, virada do ciclo e histórico.
 */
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
  delete process.env.CONTACT_EMAIL;
  await app.close();
  await owner.end();
  await closePool();
});

const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0];
const userId = async (email: string) => (await owner.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id as string;
const accountRow = async (id: string) => (await owner.query('SELECT * FROM accounts WHERE id = $1', [id])).rows[0];
const isoOf = (d: Date | string) => new Date(d).toISOString();
const PATIENT = { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-7100' };

async function contract(extra: Record<string, unknown>, email: string, clinicName: string) {
  const r = await h.anon('POST', '/api/auth/signup', { name: 'Pessoa Fictícia', email, password: PASSWORD, clinicName, acceptTerms: true, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const session = h.session(cookieOf(r));
  const me = (await session.call('GET', '/api/auth/me')).body;
  const accountId = me.masterOf[0].accountId as string;
  const clinicId = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body.clinics[0].id as string;
  return { session, me, accountId, clinicId };
}

/** Outro Master da mesma conta (não responde pela assinatura). */
async function otherMaster(accountId: string, email: string, clinicName: string): Promise<Session> {
  const other = await contract({ plan: 'simples' }, email, clinicName);
  const owns = (await accountRow(accountId)).owner_user_id;
  await owner.query('INSERT INTO account_masters (account_id, user_id, created_by) VALUES ($1, $2, $3)', [accountId, await userId(email), owns]);
  return other.session;
}

const sub = async (s: Session, accountId: string) => (await s.call('GET', `/api/workspace/accounts/${accountId}/subscription`)).body;
const url = (accountId: string, path: string) => `/api/workspace/accounts/${accountId}/subscription/${path}`;
const auditCount = async (clinicId: string, action: string) =>
  (await owner.query('SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = $2', [clinicId, action])).rows[0].n as number;

describe('"Assinar agora": pedido de assinatura', () => {
  it('conta sem plano: o pedido define o plano, começa o teste e avisa a operação', async () => {
    const { session, accountId, clinicId } = await contract({ cro: 'CRO-SP 71001' }, 'assinar.agora@dev.fichaclin.test', 'Consultório Assinar Agora');
    const sent: MailMessage[] = [];
    setMailer({ send: async (m) => void sent.push(m) });
    process.env.CONTACT_EMAIL = 'operacao@dev.fichaclin.test';
    try {
      const r = await session.call('POST', url(accountId, 'request'), { plan: 'max' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toEqual({ ok: true, plan: 'max', notified: true });
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe('operacao@dev.fichaclin.test');
      expect(sent[0].subject).toContain('plano Max');
      expect(sent[0].text).toContain(accountId);
      expect(sent[0].text).toContain('assinar.agora@dev.fichaclin.test');
    } finally {
      setMailer(null);
      delete process.env.CONTACT_EMAIL;
    }
    // A conta já pode ser usada: recebeu o plano pedido e o teste de 7 dias.
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'trial', plan: 'max', trialDaysLeft: 7 });
    let s = await sub(session, accountId);
    expect(s).toMatchObject({ plan: 'max', billingStatus: 'trial', responsible: true, period: null, pendingPlan: null, cancelAtPeriodEnd: false, clinics: 1 });
    expect(s.request.plan).toBe('max');
    expect(s.monthly).toEqual({ planCents: 14990, extraClinics: 0, extraClinicUnitCents: null, totalCents: 14990, complete: true });
    expect(s.events.map((e: any) => e.kind)).toEqual(['subscription_requested']);
    expect(s.events[0]).toMatchObject({ plan: 'max', amountCents: null, createdByName: 'Pessoa Fictícia' });

    // Sem provedor de e-mail o pedido fica registrado do mesmo jeito. Pedir outro plano não muda o plano do teste.
    const again = await session.call('POST', url(accountId, 'request'), { plan: 'simples' });
    expect(again.body).toEqual({ ok: true, plan: 'simples', notified: false });
    s = await sub(session, accountId);
    expect(s.plan).toBe('max');
    expect(s.request.plan).toBe('simples');
    const pending = (await listSubscriptionRequests(owner)).find((p) => p.accountId === accountId);
    expect(pending).toMatchObject({ accountName: 'Consultório Assinar Agora', plan: 'simples', ownerEmail: 'assinar.agora@dev.fichaclin.test' });
    expect(await auditCount(clinicId, 'account.subscription_requested')).toBe(2);
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [clinicId])).rows[0].b).toBeNull();
    expect((await session.call('POST', url(accountId, 'request'), { plan: 'premium' })).status).toBe(400);
  });

  it('só quem responde pela assinatura pede; quem é de fora nem vê a conta', async () => {
    const { session, accountId } = await contract({ plan: 'simples' }, 'pedido.dono@dev.fichaclin.test', 'Rede Pedido');
    const outro = await otherMaster(accountId, 'pedido.outro@dev.fichaclin.test', 'Rede Pedido Outro');
    expect((await outro.call('POST', url(accountId, 'request'), { plan: 'max' })).status).toBe(403);
    // Outro Master vê a assinatura e o histórico, mas não mexe.
    expect((await sub(outro, accountId)).responsible).toBe(false);
    const estranho = await contract({ plan: 'simples' }, 'pedido.estranho@dev.fichaclin.test', 'Rede Pedido Estranha');
    expect((await estranho.session.call('POST', url(accountId, 'request'), { plan: 'max' })).status).toBe(404);
    expect((await estranho.session.call('GET', `/api/workspace/accounts/${accountId}/subscription`)).status).toBe(404);
    expect((await sub(session, accountId)).request).toBeNull();
  });
});

describe('Ativação pela operação', () => {
  it('quem assina durante o teste não perde os dias: o primeiro período começa no fim do teste', async () => {
    const { session, accountId, clinicId } = await contract({ plan: 'simples', cro: 'CRO-SP 71002' }, 'ativar@dev.fichaclin.test', 'Consultório Ativar');
    expect((await session.call('POST', url(accountId, 'request'), { plan: 'max' })).status).toBe(200);
    const trialEnd = (await accountRow(accountId)).trial_ends_at as Date;

    const act = await activateSubscription(owner, accountId);
    expect(act).toMatchObject({ accountName: 'Consultório Ativar', plan: 'max', amountCents: 14990, amountComplete: true });
    expect(isoOf(act.periodStart)).toBe(isoOf(trialEnd));
    const month = (await owner.query("SELECT $1::timestamptz + interval '1 month' AS d", [trialEnd])).rows[0].d;
    expect(isoOf(act.periodEnd)).toBe(isoOf(month));

    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'active', suspensionReason: null, plan: 'max' });
    const s = await sub(session, accountId);
    expect(s).toMatchObject({ billingStatus: 'active', plan: 'max', request: null, period: { start: isoOf(trialEnd), end: isoOf(month) } });
    expect(s.events.map((e: any) => e.kind)).toEqual(['cycle_charge', 'subscription_activated', 'subscription_requested']);
    expect(s.events[0]).toMatchObject({ plan: 'max', amountCents: 14990, periodStart: isoOf(trialEnd), periodEnd: isoOf(month), createdByName: null });
    expect(await auditCount(clinicId, 'account.subscription_activated')).toBe(1);
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [clinicId])).rows[0].b).toBeNull();
    expect((await listSubscriptionRequests(owner)).some((p) => p.accountId === accountId)).toBe(false);

    await expect(activateSubscription(owner, accountId)).rejects.toThrow(/já tem assinatura ativa/);
    expect((await session.call('POST', url(accountId, 'request'), { plan: 'max' })).status).toBe(409);

    // Pagamento recebido fora do sistema fica no histórico.
    expect(await recordPayment(owner, accountId, 14990, 'PIX fictício de teste')).toBe('Consultório Ativar');
    expect((await sub(session, accountId)).events[0]).toMatchObject({ kind: 'payment_recorded', amountCents: 14990, details: { reference: 'PIX fictício de teste' } });
    await expect(recordPayment(owner, accountId, 0, 'PIX fictício de teste')).rejects.toThrow(/maior que zero/);
  });

  it('teste vencido: pedir e ativar devolve a escrita, com o período contado de agora', async () => {
    const { session, accountId } = await contract({ plan: 'simples', cro: 'CRO-SP 71003' }, 'ativar.vencido@dev.fichaclin.test', 'Consultório Ativar Vencido');
    await owner.query("UPDATE accounts SET trial_ends_at = now() - interval '1 day' WHERE id = $1", [accountId]);
    expect((await session.call('POST', '/api/patients', PATIENT)).body.code).toBe('TRIAL_EXPIRED');
    expect((await session.call('POST', url(accountId, 'request'), { plan: 'simples' })).status).toBe(200);
    const act = await activateSubscription(owner, accountId);
    expect(act).toMatchObject({ plan: 'simples', amountCents: 8990 });
    expect(Math.abs(act.periodStart.getTime() - Date.now())).toBeLessThan(60_000);
    expect((await session.call('POST', '/api/patients', PATIENT)).status).toBe(201);
    // Sem plano escolhido nem pedido, a operação informa o plano.
    const semPlano = await contract({}, 'ativar.sem.plano@dev.fichaclin.test', 'Rede Ativar Sem Plano');
    await expect(activateSubscription(owner, semPlano.accountId)).rejects.toThrow(/Informe --plan/);
    expect((await activateSubscription(owner, semPlano.accountId, { plan: 'max', start: new Date('2027-01-10T03:00:00Z') })).periodStart.toISOString())
      .toBe('2027-01-10T03:00:00.000Z');
  });
});

describe('Troca de plano', () => {
  it('em teste a troca é livre e não mexe na data do teste', async () => {
    const { session, accountId, clinicId } = await contract({ plan: 'simples' }, 'troca.teste@dev.fichaclin.test', 'Rede Troca Teste');
    const before = (await accountRow(accountId)).trial_ends_at as Date;
    const r = await session.call('POST', url(accountId, 'plan'), { plan: 'max' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, plan: 'max', effect: 'immediate', amountCents: null });
    const after = await accountRow(accountId);
    expect(after.plan).toBe('max');
    expect(isoOf(after.trial_ends_at)).toBe(isoOf(before));
    expect((await sub(session, accountId)).events[0]).toMatchObject({ kind: 'plan_changed', plan: 'max', details: { from: 'simples' } });
    expect(await auditCount(clinicId, 'account.plan_changed')).toBe(1);
    expect((await session.call('POST', url(accountId, 'plan'), { plan: 'max' })).status).toBe(409);
  });

  it('assinatura ativa: para o Max vale na hora com o proporcional; para o Simples, no ciclo seguinte', async () => {
    const { session, accountId, clinicId } = await contract({ plan: 'simples', cro: 'CRO-SP 71004' }, 'troca.ativa@dev.fichaclin.test', 'Consultório Troca Ativa');
    await activateSubscription(owner, accountId);
    // Ciclo de 30 dias com 20 pela frente: o proporcional da diferença (R$ 60,00) é R$ 40,00.
    await owner.query("UPDATE accounts SET current_period_start = now() - interval '10 days', current_period_end = now() + interval '20 days' WHERE id = $1", [accountId]);
    const up = await session.call('POST', url(accountId, 'plan'), { plan: 'max' });
    expect(up.body).toMatchObject({ effect: 'immediate', plan: 'max' });
    expect(up.body.amountCents).toBeGreaterThanOrEqual(3999);
    expect(up.body.amountCents).toBeLessThanOrEqual(4000);
    expect((await session.call('GET', '/api/auth/me')).body.current.features).toContain('automations');

    // Para o plano menor: fica agendado, e o Max continua até o fim do período já pago.
    const periodEnd = isoOf((await accountRow(accountId)).current_period_end);
    const down = await session.call('POST', url(accountId, 'plan'), { plan: 'simples' });
    expect(down.body).toMatchObject({ effect: 'next_cycle', amountCents: null, effectiveAt: periodEnd });
    expect(await sub(session, accountId)).toMatchObject({ plan: 'max', pendingPlan: 'simples' });
    // Desistir da troca agendada e agendar de novo.
    expect((await session.call('POST', url(accountId, 'plan'), { plan: 'max' })).body).toMatchObject({ effect: 'kept' });
    expect((await sub(session, accountId)).pendingPlan).toBeNull();
    // Ao agendar de novo, a pessoa conta o motivo: fica no histórico da assinatura e na auditoria.
    expect((await session.call('POST', url(accountId, 'plan'), { plan: 'simples', reason: 'inventado' })).status).toBe(400);
    expect((await session.call('POST', url(accountId, 'plan'), { plan: 'simples', reason: 'preco', reasonNote: '  Comentário fictício de teste.  ' })).body.effect).toBe('next_cycle');
    expect((await sub(session, accountId)).events[0]).toMatchObject({
      kind: 'plan_downgrade_scheduled', plan: 'simples', details: { from: 'max', reason: 'preco', reasonNote: 'Comentário fictício de teste.' },
    });
    const whyAudit = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'account.plan_changed' ORDER BY id DESC LIMIT 1", [clinicId])).rows[0].metadata;
    expect(whyAudit).toMatchObject({ from: 'max', to: 'simples', effect: 'next_cycle', reason: 'preco', reasonNote: 'Comentário fictício de teste.' });

    // Virada do ciclo: uma vez só, mesmo com a rotina rodando em paralelo (várias réplicas).
    await owner.query("UPDATE accounts SET current_period_start = now() - interval '1 month', current_period_end = now() - interval '1 minute' WHERE id = $1", [accountId]);
    const oldEnd = (await accountRow(accountId)).current_period_end as Date;
    await Promise.all([runSubscriptionCycles(), runSubscriptionCycles(), runSubscriptionCycles()]);
    await runSubscriptionCycles();
    const a = await accountRow(accountId);
    expect(a).toMatchObject({ plan: 'simples', pending_plan: null, billing_status: 'active' });
    expect(isoOf(a.current_period_start)).toBe(isoOf(oldEnd));
    const s = await sub(session, accountId);
    const kinds = s.events.map((e: any) => e.kind);
    expect(kinds.slice(0, 2)).toEqual(['cycle_charge', 'plan_downgraded']);
    expect(kinds.filter((k: string) => k === 'cycle_charge')).toHaveLength(2);
    expect(s.events[0]).toMatchObject({ plan: 'simples', amountCents: 8990, periodStart: isoOf(oldEnd), details: { extraClinics: 0 } });
    expect((await session.call('GET', '/api/auth/me')).body.current.features).not.toContain('automations');
    const cycleAudit = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'account.plan_changed' ORDER BY id DESC LIMIT 1", [clinicId])).rows[0].metadata;
    expect(cycleAudit).toEqual({ from: 'max', to: 'simples', effect: 'cycle' });
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [clinicId])).rows[0].b).toBeNull();
  });

  it('só o responsável troca, e conta em somente leitura não troca', async () => {
    const { session, accountId } = await contract({ plan: 'simples' }, 'troca.regra@dev.fichaclin.test', 'Rede Troca Regra');
    const outro = await otherMaster(accountId, 'troca.outro@dev.fichaclin.test', 'Rede Troca Outro');
    expect((await outro.call('POST', url(accountId, 'plan'), { plan: 'max' })).status).toBe(403);
    // O banco confere de novo, mesmo que a API fosse contornada.
    const db = new pg.Client({ connectionString: APP_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.user_id', $1, true)", [await userId('troca.outro@dev.fichaclin.test')]);
      await expect(db.query("SELECT * FROM change_account_plan($1, 'max', 6000)", [accountId])).rejects.toThrow(/responsável pela assinatura/);
    } finally {
      await db.query('ROLLBACK').catch(() => {});
      await db.end();
    }
    await owner.query("UPDATE accounts SET trial_ends_at = now() - interval '1 hour' WHERE id = $1", [accountId]);
    const r = await session.call('POST', url(accountId, 'plan'), { plan: 'max' });
    expect(r.status).toBe(402);
    expect(r.body.code).toBe('TRIAL_EXPIRED');
    expect((await accountRow(accountId)).plan).toBe('simples');
  });
});

describe('Cancelamento', () => {
  it('pede a senha, vale até o fim do período pago e depois a conta fica somente leitura', async () => {
    const { session, accountId, clinicId } = await contract({ plan: 'simples', cro: 'CRO-SP 71005' }, 'cancelar@dev.fichaclin.test', 'Consultório Cancelar');
    const patient = await session.call('POST', '/api/patients', PATIENT);
    expect(patient.status).toBe(201);
    // Em teste não há assinatura para cancelar.
    expect((await session.call('POST', url(accountId, 'cancel'), { password: PASSWORD })).status).toBe(409);
    await activateSubscription(owner, accountId, { start: new Date() });
    const periodEnd = isoOf((await accountRow(accountId)).current_period_end);

    const wrong = await session.call('POST', url(accountId, 'cancel'), { password: 'senha-errada-000' });
    expect(wrong.status).toBe(401);
    expect((await sub(session, accountId)).cancelAtPeriodEnd).toBe(false);
    const ok = await session.call('POST', url(accountId, 'cancel'), { password: PASSWORD });
    expect(ok.body).toEqual({ ok: true, endsAt: periodEnd });
    expect((await sub(session, accountId)).cancelAtPeriodEnd).toBe(true);
    // Até o fim do período pago, tudo continua funcionando.
    expect((await session.call('POST', '/api/patients', { ...PATIENT, fullName: 'Outro Paciente Fictício' })).status).toBe(201);

    // Desistir e pedir de novo.
    expect((await session.call('POST', url(accountId, 'resume'))).status).toBe(200);
    expect((await sub(session, accountId)).cancelAtPeriodEnd).toBe(false);
    expect((await session.call('POST', url(accountId, 'resume'))).status).toBe(409);
    expect((await session.call('POST', url(accountId, 'cancel'), { password: PASSWORD })).status).toBe(200);
    expect(await auditCount(clinicId, 'account.cancel_requested')).toBe(2);
    expect(await auditCount(clinicId, 'account.cancel_undone')).toBe(1);

    // Fim do período: a rotina encerra a assinatura. Nada é apagado; consulta e exportação continuam.
    await owner.query("UPDATE accounts SET current_period_start = now() - interval '1 month', current_period_end = now() - interval '1 minute' WHERE id = $1", [accountId]);
    await Promise.all([runSubscriptionCycles(), runSubscriptionCycles()]);
    expect(await accountRow(accountId)).toMatchObject({ billing_status: 'suspended', suspension_reason: 'canceled', cancel_at_period_end: false });
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'canceled' });
    const write = await session.call('POST', '/api/patients', { ...PATIENT, fullName: 'Mais Um Paciente' });
    expect(write.status).toBe(402);
    expect(write.body.code).toBe('SUBSCRIPTION_CANCELED');
    expect((await session.call('GET', '/api/patients')).body.patients).toHaveLength(2);
    expect((await session.call('GET', `/api/patients/${patient.body.id}/export`)).status).toBe(200);
    const s = await sub(session, accountId);
    expect(s.events[0].kind).toBe('canceled');
    expect(s.events.filter((e: any) => e.kind === 'canceled')).toHaveLength(1);
    expect(s).toMatchObject({ period: null, cancelAtPeriodEnd: false });
    expect(await auditCount(clinicId, 'account.subscription_canceled')).toBe(1);
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [clinicId])).rows[0].b).toBeNull();

    // Quem cancelou pode assinar de novo.
    expect((await session.call('POST', url(accountId, 'request'), { plan: 'simples' })).status).toBe(200);
    await activateSubscription(owner, accountId);
    expect((await session.call('POST', '/api/patients', { ...PATIENT, fullName: 'Mais Um Paciente' })).status).toBe(201);
  });

  it('só o responsável cancela', async () => {
    const { accountId } = await contract({ plan: 'simples' }, 'cancelar.dono@dev.fichaclin.test', 'Rede Cancelar');
    const outro = await otherMaster(accountId, 'cancelar.outro@dev.fichaclin.test', 'Rede Cancelar Outro');
    await activateSubscription(owner, accountId);
    expect((await outro.call('POST', url(accountId, 'cancel'), { password: PASSWORD })).status).toBe(403);
    expect((await accountRow(accountId)).cancel_at_period_end).toBe(false);
  });
});

describe('Clínica adicional', () => {
  it('exige assinatura ativa, quem responde por ela e a confirmação do valor; fica no histórico', async () => {
    const { session, accountId } = await contract({ plan: 'max' }, 'adicional@dev.fichaclin.test', 'Rede Adicional');
    const clinics = `/api/workspace/accounts/${accountId}/clinics`;
    expect((await session.call('POST', clinics, { name: 'Unidade Dois', acceptExtraCost: true })).body.code).toBe('SUBSCRIPTION_REQUIRED');
    await activateSubscription(owner, accountId, { start: new Date() });

    const ask = await session.call('POST', clinics, { name: 'Unidade Dois' });
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({ code: 'EXTRA_CLINIC_CONFIRMATION', details: { includedClinics: 1, additionalClinicPriceCents: null } });
    const outro = await otherMaster(accountId, 'adicional.outro@dev.fichaclin.test', 'Rede Adicional Outra');
    expect((await outro.call('POST', clinics, { name: 'Unidade Dois', acceptExtraCost: true })).status).toBe(403);
    expect((await sub(session, accountId)).clinics).toBe(1);

    const created = await session.call('POST', clinics, { name: 'Unidade Dois', acceptExtraCost: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const s = await sub(session, accountId);
    expect(s.clinics).toBe(2);
    // O valor da clínica adicional ainda não foi definido: fica "a combinar", sem número inventado.
    expect(s.monthly).toEqual({ planCents: 14990, extraClinics: 1, extraClinicUnitCents: null, totalCents: 14990, complete: false });
    expect(s.events[0]).toMatchObject({ kind: 'clinic_added', amountCents: null, details: { clinicId: created.body.id, unitPriceCents: null } });
    const audit = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.created'", [created.body.id])).rows[0].metadata;
    expect(audit).toMatchObject({ accountId, extra: true, proratedCents: null });

    // A mensalidade do ciclo seguinte registra a clínica adicional.
    await owner.query("UPDATE accounts SET current_period_start = now() - interval '1 month', current_period_end = now() - interval '1 minute' WHERE id = $1", [accountId]);
    await runSubscriptionCycles();
    expect((await sub(session, accountId)).events[0]).toMatchObject({ kind: 'cycle_charge', amountCents: 14990, details: { extraClinics: 1, extraClinicUnitCents: null } });
  });
});

describe('Histórico da assinatura', () => {
  it('só acrescenta: o papel da aplicação lê o da própria conta e não grava; nem o dono altera ou apaga', async () => {
    const { accountId } = await contract({ plan: 'simples' }, 'historico@dev.fichaclin.test', 'Rede Histórico');
    await activateSubscription(owner, accountId);
    const estranho = await userId('pedido.estranho@dev.fichaclin.test');
    const dono = await userId('historico@dev.fichaclin.test');
    const db = new pg.Client({ connectionString: APP_URL });
    await db.connect();
    const as = async (uid: string) => {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.user_id', $1, true)", [uid]);
    };
    try {
      await as(estranho);
      expect((await db.query('SELECT 1 FROM account_billing_events WHERE account_id = $1', [accountId])).rowCount).toBe(0);
      await db.query('ROLLBACK');
      await as(dono);
      expect((await db.query('SELECT 1 FROM account_billing_events WHERE account_id = $1', [accountId])).rowCount).toBe(2);
      await expect(db.query("INSERT INTO account_billing_events (account_id, kind, amount_cents) VALUES ($1, 'payment_recorded', 1)", [accountId]))
        .rejects.toThrow(/permission denied/);
      await db.query('ROLLBACK');
      await as(dono);
      await expect(db.query("UPDATE accounts SET current_period_end = now() + interval '10 years' WHERE id = $1", [accountId])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('ROLLBACK').catch(() => {});
      await db.end();
    }
    await expect(owner.query('UPDATE account_billing_events SET amount_cents = 1 WHERE account_id = $1', [accountId])).rejects.toThrow(/imutável/);
    await expect(owner.query('DELETE FROM account_billing_events WHERE account_id = $1', [accountId])).rejects.toThrow(/Exclusão proibida/);
  });
});

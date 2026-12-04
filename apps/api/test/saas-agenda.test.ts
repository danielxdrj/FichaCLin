import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { entitlements } from '../src/domain/entitlements.js';
import { runTrialExpiration } from '../src/services/jobs.js';
import { harness, OWNER_URL, PNG_1PX, type Session } from './helpers.js';

/** Ciclo do teste grátis, recursos por plano, personalização, conflitos de agenda e painel inicial. */
let app: FastifyInstance;
let owner: pg.Client;
let clinicA: string;
const h = harness(() => app, () => owner);

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  clinicA = (await owner.query("SELECT id FROM clinics WHERE name LIKE 'Clínica%'")).rows[0].id;
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

describe('Recursos contratados (entitlements)', () => {
  it('plano conhecido recebe os extras; situação indeterminada desliga extras', () => {
    expect(entitlements({ status: 'trial', plan: 'simples', overrides: {} }).features).toEqual(['branding']);
    expect(entitlements({ status: 'active', plan: 'simples', overrides: { branding: false } }).features).toEqual([]);
    expect(entitlements({ status: null, plan: 'simples', overrides: {} }).features).toEqual([]);
    expect(entitlements({ status: 'active', plan: 'plano-desconhecido', overrides: {} }).features).toEqual([]);
    expect(entitlements({ status: 'active', plan: 'simples', overrides: { maxUsers: 3 } }).limits.maxUsers).toBe(3);
    expect(entitlements({ status: 'active', plan: 'simples', overrides: { maxUsers: -1 } }).limits.maxUsers).toBeNull();
  });
});

describe('Fim do período de teste (REQ-32)', () => {
  it('teste vencido vira somente leitura na hora; dados, exportação e suporte continuam', async () => {
    const { session, clinicId } = await h.signup('teste.vencido@dev.fichaclin.test', 'Consultório Teste Vencido');
    const patient = await session.call('POST', '/api/patients', { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-3333' });
    expect(patient.status).toBe(201);
    const me = (await session.call('GET', '/api/auth/me')).body.current;
    expect(me).toMatchObject({ billingStatus: 'trial', trialDaysLeft: 7 });

    // O prazo acabou (a rotina ainda não rodou): a API já trata como vencido.
    await owner.query("UPDATE accounts SET trial_ends_at = now() - interval '1 minute' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)", [clinicId]);
    const after = (await session.call('GET', '/api/auth/me')).body.current;
    expect(after).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'trial_expired' });
    const write = await session.call('POST', '/api/patients', { fullName: 'Outro Paciente', birthDate: '1990-01-01', phone: '(11) 90000-4444' });
    expect(write.status).toBe(402);
    expect(write.body.code).toBe('TRIAL_EXPIRED');
    expect((await session.call('GET', '/api/patients')).status).toBe(200);
    expect((await session.call('GET', `/api/patients/${patient.body.id}/export`)).status).toBe(200);
    expect((await session.call('POST', '/api/support/tickets', { category: 'duvida', subject: 'Quero contratar', description: 'Como faço para contratar?' })).status).toBe(201);

    // A rotina grava a mudança uma única vez, mesmo rodando em paralelo (várias réplicas).
    await Promise.all([runTrialExpiration(), runTrialExpiration(), runTrialExpiration()]);
    await runTrialExpiration();
    const c = (await owner.query('SELECT billing_status, suspension_reason FROM accounts WHERE id = (SELECT account_id FROM clinics WHERE id = $1)', [clinicId])).rows[0];
    expect(c).toEqual({ billing_status: 'suspended', suspension_reason: 'trial_expired' });
    const audits = (await owner.query("SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.trial_expired'", [clinicId])).rows[0].n;
    expect(audits).toBe(1);
    expect((await owner.query('SELECT verify_audit_chain($1) AS b', [clinicId])).rows[0].b).toBeNull();
    // Nada foi apagado.
    expect((await owner.query('SELECT count(*)::int AS n FROM patients WHERE clinic_id = $1', [clinicId])).rows[0].n).toBe(1);
  });

  it('a rotina não toca em conta com teste vigente', async () => {
    const { clinicId } = await h.signup('teste.vigente@dev.fichaclin.test', 'Consultório Vigente');
    await runTrialExpiration();
    expect((await owner.query('SELECT billing_status FROM accounts WHERE id = (SELECT account_id FROM clinics WHERE id = $1)', [clinicId])).rows[0].billing_status).toBe('trial');
  });
});

describe('Personalização do consultório', () => {
  let dono: Session;
  let clinicId: string;
  beforeAll(async () => {
    ({ session: dono, clinicId } = await h.signup('marca.dono@dev.fichaclin.test', 'Consultório Marca'));
  });

  it('logotipo PNG é aceito, servido só para o próprio consultório e removível', async () => {
    const up = await dono.call('PUT', '/api/clinic/logo', { dataUrl: `data:image/png;base64,${PNG_1PX}` });
    expect(up.status).toBe(200);
    const img = await app.inject({ method: 'GET', url: '/api/clinic/logo', headers: { cookie: dono.cookie } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.rawPayload.subarray(0, 4).toString('hex')).toBe('89504e47');
    // Outro consultório (A) não tem logotipo: não recebe o deste.
    const helena = await h.loginDev('helena', clinicA);
    expect((await app.inject({ method: 'GET', url: '/api/clinic/logo', headers: { cookie: helena.cookie } })).statusCode).toBe(404);
    expect((await dono.call('GET', '/api/auth/me')).body.current.logoVersion).toMatch(/^[0-9a-f]{12}$/);
    expect((await dono.call('DELETE', '/api/clinic/logo')).status).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/clinic/logo', headers: { cookie: dono.cookie } })).statusCode).toBe(404);
  });

  it('recusa SVG, conteúdo que não bate com o tipo e arquivo grande', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    expect((await dono.call('PUT', '/api/clinic/logo', { dataUrl: `data:image/svg+xml;base64,${svg}` })).status).toBe(400);
    expect((await dono.call('PUT', '/api/clinic/logo', { dataUrl: `data:image/jpeg;base64,${PNG_1PX}` })).status).toBe(400);
    const fake = Buffer.concat([Buffer.from(PNG_1PX, 'base64'), Buffer.alloc(600 * 1024)]).toString('base64');
    expect([400, 413]).toContain((await dono.call('PUT', '/api/clinic/logo', { dataUrl: `data:image/png;base64,${fake}` })).status);
  });

  it('cor de destaque só da paleta; recurso desligado pelo plano é bloqueado no backend', async () => {
    expect((await dono.call('PUT', '/api/clinic/appearance', { accentColor: 'oceano' })).status).toBe(200);
    expect((await dono.call('GET', '/api/auth/me')).body.current.accentColor).toBe('oceano');
    expect((await dono.call('PUT', '/api/clinic/appearance', { accentColor: '#ff0000' })).status).toBe(400);
    await owner.query(`UPDATE accounts SET feature_overrides = '{"branding": false}' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)`, [clinicId]);
    const blocked = await dono.call('PUT', '/api/clinic/logo', { dataUrl: `data:image/png;base64,${PNG_1PX}` });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PLAN_FEATURE');
    // Exportação e segurança nunca dependem do plano.
    expect((await dono.call('GET', '/api/patients/export-all')).status).toBe(200);
    await owner.query(`UPDATE accounts SET feature_overrides = '{}' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)`, [clinicId]);
  });

  it('recepção não altera a identidade visual', async () => {
    const camila = await h.loginDev('camila', clinicA);
    expect((await camila.call('PUT', '/api/clinic/appearance', { accentColor: 'ameixa' })).status).toBe(403);
  });
});

describe('Agenda: conflito de horário garantido pelo banco', () => {
  let s: Session;
  let rafael: string;
  let helenaId: string;
  let p1: string;
  let p2: string;
  const day = new Date(Date.now() + 60 * 86400000);
  const at = (hour: number) => {
    const d = new Date(day);
    d.setUTCHours(Math.floor(hour), Math.round((hour % 1) * 60), 0, 0);
    return d.toISOString();
  };

  beforeAll(async () => {
    s = await h.loginDev('camila', clinicA);
    const pros = (await s.call('GET', '/api/agenda/professionals')).body.professionals;
    rafael = pros.find((p: any) => p.name === 'Dr. Rafael Lima').id;
    helenaId = pros.find((p: any) => p.name === 'Dra. Helena Prado').id;
    p1 = (await s.call('POST', '/api/patients', { fullName: 'Paciente Agenda Um', birthDate: '1985-02-02', phone: '(11) 90000-5551' })).body.id;
    p2 = (await s.call('POST', '/api/patients', { fullName: 'Paciente Agenda Dois', birthDate: '1986-03-03', phone: '(11) 90000-5552' })).body.id;
  });

  it('mesmo profissional no mesmo horário é recusado com o compromisso em conflito', async () => {
    const first = await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'Primeira', startsAt: at(13), endsAt: at(14), patientId: p1, professionalId: rafael });
    expect(first.status).toBe(201);
    const clash = await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'Sobreposta', startsAt: at(13.5), endsAt: at(14.5), patientId: p2, professionalId: rafael });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('AGENDA_CONFLICT');
    expect(clash.body.details).toMatchObject({ scope: 'professional', conflict: { id: first.body.id } });
    // Encosta no fim do anterior: não é conflito.
    expect((await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'Em seguida', startsAt: at(14), endsAt: at(14.5), patientId: p2, professionalId: rafael })).status).toBe(201);
    // Checagem prévia da tela mostra o mesmo conflito.
    const q = new URLSearchParams({ startsAt: at(13.25), endsAt: at(13.75), professionalId: rafael });
    const pre = await s.call('GET', `/api/agenda/conflicts?${q}`);
    expect(pre.body.conflicts.map((c: any) => c.id)).toContain(first.body.id);
  });

  it('profissionais diferentes não se bloqueiam; o mesmo paciente não fica em dois lugares', async () => {
    expect((await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'Outra cadeira', startsAt: at(13), endsAt: at(14), professionalId: helenaId })).status).toBe(201);
    // Sem profissional: vale a regra do paciente (p1 já está com o Dr. Rafael das 13h às 14h).
    const samePatient = await s.call('POST', '/api/agenda', { kind: 'retorno', title: 'Mesmo paciente', startsAt: at(13), endsAt: at(13.5), patientId: p1 });
    expect(samePatient.status).toBe(409);
    expect(samePatient.body.details.scope).toBe('patient');
  });

  it('cancelado e lembrete não ocupam horário; reativar em conflito é recusado', async () => {
    const a = await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'Será cancelada', startsAt: at(16), endsAt: at(17), professionalId: rafael });
    expect((await s.call('PATCH', `/api/agenda/${a.body.id}`, { status: 'cancelado' })).status).toBe(200);
    const b = await s.call('POST', '/api/agenda', { kind: 'consulta', title: 'No lugar', startsAt: at(16), endsAt: at(17), professionalId: rafael });
    expect(b.status).toBe(201);
    expect((await s.call('POST', '/api/agenda', { kind: 'lembrete', title: 'Lembrete', startsAt: at(16), endsAt: at(16.5), professionalId: rafael })).status).toBe(201);
    const back = await s.call('PATCH', `/api/agenda/${a.body.id}`, { status: 'agendado' });
    expect(back.status).toBe(409);
    // Mudar só a situação de um compromisso que já ocupa o horário não é conflito.
    expect((await s.call('PATCH', `/api/agenda/${b.body.id}`, { status: 'confirmado' })).status).toBe(200);
  });

  it('gravações simultâneas no mesmo horário: só uma passa', async () => {
    const tries = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        s.call('POST', '/api/agenda', { kind: 'consulta', title: `Corrida ${i}`, startsAt: at(19), endsAt: at(19.5), professionalId: rafael }),
      ),
    );
    expect(tries.filter((r) => r.status === 201)).toHaveLength(1);
    expect(tries.filter((r) => r.status === 409)).toHaveLength(4);
  });
});

describe('Painel inicial e primeiros passos', () => {
  it('recepção vê agenda e pacientes, sem dado clínico nem auditoria', async () => {
    const camila = await h.loginDev('camila', clinicA);
    const d = (await camila.call('GET', '/api/dashboard?tz=America/Sao_Paulo')).body;
    expect(d.agenda.today).toHaveProperty('total');
    expect(d.patients).toHaveProperty('new30');
    expect(d.clinical).toBeNull();
    expect(d.activity).toBeNull();
    expect(JSON.stringify(d)).not.toMatch(/content|anamnes|evolution/i);
    expect((await camila.call('GET', '/api/onboarding')).status).toBe(403);
    expect((await camila.call('GET', '/api/dashboard?tz=../../etc')).status).toBe(400);
    expect((await camila.call('GET', '/api/dashboard?tz=UTC')).status).toBe(200);
    expect((await camila.call('GET', '/api/dashboard?tz=Fuso/Inexistente')).status).toBe(400);
  });

  it('dono vê atividade recente e o progresso dos primeiros passos', async () => {
    const { session } = await h.signup('primeiros.passos@dev.fichaclin.test', 'Consultório Novo Passos');
    const ob = (await session.call('GET', '/api/onboarding')).body;
    expect(ob.total).toBe(7);
    expect(ob.steps.find((s: any) => s.key === 'patient').done).toBe(false);
    await session.call('POST', '/api/patients', { fullName: 'Primeiro Paciente', birthDate: '1990-01-01', phone: '(11) 90000-6666' });
    expect((await session.call('GET', '/api/onboarding')).body.steps.find((s: any) => s.key === 'patient').done).toBe(true);
    expect((await session.call('POST', '/api/onboarding/dismiss', { dismissed: true })).status).toBe(200);
    expect((await session.call('GET', '/api/onboarding')).body.dismissedAt).toBeTruthy();
    const d = (await session.call('GET', '/api/dashboard')).body;
    expect(Array.isArray(d.activity)).toBe(true);
    expect(d.clinical).toEqual({ drafts: 0, items: [] });
  });

  it('anamnese não é registrada para paciente inativo', async () => {
    const helena = await h.loginDev('helena', clinicA);
    const p = (await helena.call('POST', '/api/patients', { fullName: 'Paciente Inativo Anamnese', birthDate: '1980-01-01', phone: '(11) 90000-7777' })).body.id;
    await helena.call('POST', `/api/patients/${p}/inactivate`);
    const tpl = (await helena.call('GET', '/api/anamnesis/template')).body.template;
    const r = await helena.call('POST', `/api/patients/${p}/anamnesis`, { templateId: tpl.id, answers: { alergia: { value: false } }, signerConfirmed: true });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/inativo/);
  });

  it('busca encontra nome social, ignora acentos e aceita CPF/telefone com ou sem máscara', async () => {
    const helena = await h.loginDev('helena', clinicA);
    await helena.call('POST', '/api/patients', {
      fullName: 'Joana Conceição Teste', socialName: 'Jô Teste', birthDate: '1992-05-05', phone: '(11) 98765-4321', cpf: '123.456.789-09',
    });
    const find = async (q: string) => (await helena.call('GET', `/api/patients?q=${encodeURIComponent(q)}`)).body.patients.map((p: any) => p.fullName);
    expect(await find('conceicao')).toContain('Joana Conceição Teste');
    expect(await find('Jô Teste')).toContain('Joana Conceição Teste');
    expect(await find('12345678909')).toContain('Joana Conceição Teste');
    expect(await find('98765-4321')).toContain('Joana Conceição Teste');
    expect(await find('%')).not.toContain('Joana Conceição Teste');
  });
});

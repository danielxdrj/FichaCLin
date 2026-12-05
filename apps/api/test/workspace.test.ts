import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { effectivePermissions } from '../src/domain/permissions.js';
import { harness, OWNER_URL, type Session } from './helpers.js';

/** Workspace do Master: gestão da conta separada do atendimento; acesso por clínica e por área. */
let app: FastifyInstance;
let owner: pg.Client;
let clinicA: string;
let clinicB: string;
let accountA: string;
const h = harness(() => app, () => owner);
const PASSWORD = 'senha-teste-123';

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  const c = (await owner.query("SELECT id, name, account_id FROM clinics WHERE name IN ('Clínica Sorriso Prado', 'Odonto Centro Vila Nova')")).rows;
  clinicA = c.find((r) => r.name.startsWith('Clínica'))!.id;
  clinicB = c.find((r) => r.name.startsWith('Odonto'))!.id;
  accountA = c.find((r) => r.name.startsWith('Clínica'))!.account_id;
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0];
const userId = async (email: string) => (await owner.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id as string;

/** Contrata uma conta sem informar CRO: a pessoa é só Master (não atende). */
async function contractWithoutCro(email: string, clinicName: string) {
  const r = await h.anon('POST', '/api/auth/signup', { name: 'Gestora Fictícia', email, password: PASSWORD, clinicName, plan: 'simples', acceptTerms: true });
  expect(r.status).toBe(201);
  expect(r.body.attends).toBe(false);
  const session = h.session(cookieOf(r));
  const me = (await session.call('GET', '/api/auth/me')).body;
  const accountId = me.masterOf[0].accountId as string;
  const clinicId = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body.clinics[0].id as string;
  return { session, accountId, clinicId, me };
}

/** Convida uma pessoa nova pelo workspace (cabeçalho da clínica) e cria a conta dela pelo link. */
async function inviteViaWorkspace(master: Session, clinicId: string, p: { email: string; name: string; role: string; cro?: string }) {
  const inv = await master.manage(clinicId, 'POST', '/api/invitations', { email: p.email, role: p.role, name: p.name, cro: p.cro });
  expect(inv.status).toBe(201);
  const token = String(inv.body.link).split('/convite#')[1];
  const reg = await h.anon('POST', '/api/invitations/register', { token, name: p.name, cro: p.cro, password: PASSWORD, acceptTerms: true });
  expect(reg.status).toBe(201);
  return { session: h.session(cookieOf(reg)), userId: await userId(p.email) };
}

describe('Permissões: gestão vem de ser Master, atendimento vem da função', () => {
  it('função dá só atendimento; Master soma a gestão e a exportação', () => {
    expect(effectivePermissions('reception', null)).toEqual(['patients:read', 'patients:write']);
    expect(effectivePermissions(null, null)).toEqual([]);
    expect(effectivePermissions(null, null, true)).toEqual(['export', 'users:manage', 'clinic:manage', 'audit:read', 'support:manage']);
    expect(effectivePermissions('reception', null, true)).toEqual([
      'patients:read', 'patients:write', 'export', 'users:manage', 'clinic:manage', 'audit:read', 'support:manage',
    ]);
    // Permissão de gestão marcada à mão num vínculo é ignorada.
    expect(effectivePermissions('dentist', ['clinical:read', 'users:manage'])).toEqual(['clinical:read']);
  });
});

describe('Entrada: Master vai para o workspace; atendimento exige função', () => {
  it('quem contrata sem CRO é só Master: administra pelo workspace e não entra no atendimento', async () => {
    const { session, accountId, clinicId, me } = await contractWithoutCro('gestora@dev.fichaclin.test', 'Rede Gestora');
    expect(me.current).toBeNull();
    expect(me.clinics).toEqual([]);
    expect(me.masterOf).toEqual([{ accountId, name: 'Rede Gestora', responsible: true, planPending: false }]);

    // Não entra no atendimento sem função...
    const enter = await session.call('POST', '/api/auth/select-clinic', { clinicId });
    expect(enter.status).toBe(403);
    expect(enter.body.code).toBe('NO_FUNCTION');
    expect((await session.call('GET', '/api/patients')).status).toBe(409);

    // ...mas administra a clínica pelo cabeçalho do workspace, sem dado de paciente.
    expect((await session.manage(clinicId, 'GET', '/api/clinic')).status).toBe(200);
    expect((await session.manage(clinicId, 'GET', '/api/users')).status).toBe(200);
    expect((await session.manage(clinicId, 'GET', '/api/audit')).status).toBe(200);
    expect((await session.manage(clinicId, 'GET', '/api/patients')).status).toBe(403);
    expect((await session.manage(clinicId, 'POST', '/api/patients', { fullName: 'Paciente', birthDate: '1990-01-01', phone: '(11) 90000-0000' })).status).toBe(403);

    // O Master define a própria função e aí entra no atendimento.
    const uid = await userId('gestora@dev.fichaclin.test');
    const self = await session.call('PUT', `/api/workspace/accounts/${accountId}/people/${uid}/clinics/${clinicId}`, { role: 'reception' });
    expect(self.status).toBe(200);
    expect((await session.call('POST', '/api/auth/select-clinic', { clinicId })).status).toBe(200);
    const current = (await session.call('GET', '/api/auth/me')).body.current;
    expect(current).toMatchObject({ role: 'reception', master: true, accountId });
    expect(current.permissions).toEqual(['patients:read', 'patients:write', 'export', 'users:manage', 'clinic:manage', 'audit:read', 'support:manage']);
    expect((await session.call('GET', '/api/patients')).status).toBe(200);
    // Recepção sem dados clínicos, mesmo sendo Master.
    const p = await session.call('POST', '/api/patients', { fullName: 'Paciente Fictício', birthDate: '1990-01-01', phone: '(11) 90000-0000' });
    expect(p.status).toBe(201);
    expect((await session.call('GET', `/api/patients/${p.body.id}/entries`)).status).toBe(403);
  });

  it('o cabeçalho do workspace só vale para o Master da conta daquela clínica', async () => {
    const helena = await h.loginDev('helena', null);
    const rafael = await h.loginDev('rafael', clinicA);
    const camila = await h.loginDev('camila', clinicA);
    expect((await helena.manage(clinicA, 'GET', '/api/users')).status).toBe(200);
    expect((await helena.manage(clinicB, 'GET', '/api/users')).status).toBe(200);
    // Quem trabalha na clínica mas não é Master não usa o cabeçalho, nem para a própria clínica.
    expect((await rafael.manage(clinicA, 'GET', '/api/users')).status).toBe(403);
    expect((await camila.manage(clinicA, 'GET', '/api/clinic')).status).toBe(403);
    // Master de outra conta não alcança as clínicas desta.
    const outra = await contractWithoutCro('outra.gestora@dev.fichaclin.test', 'Outra Rede');
    expect((await outra.session.manage(clinicA, 'GET', '/api/users')).status).toBe(403);
    expect((await outra.session.manage(clinicA, 'GET', '/api/clinic')).status).toBe(403);
    // Cabeçalho malformado ou de clínica inexistente.
    expect((await helena.manage('nao-e-uuid', 'GET', '/api/users')).status).toBe(400);
    expect((await helena.manage('00000000-0000-4000-8000-000000000000', 'GET', '/api/users')).status).toBe(403);
    // Dentro do atendimento, quem não é Master não tem gestão.
    expect((await rafael.call('GET', '/api/users')).status).toBe(403);
    expect((await rafael.call('GET', '/api/audit')).status).toBe(403);
  });

  it('a conta só existe para os Masters dela', async () => {
    const helena = await h.loginDev('helena', null);
    const rafael = await h.loginDev('rafael', clinicA);
    const overview = await helena.call('GET', `/api/workspace/accounts/${accountA}`);
    expect(overview.status).toBe(200);
    expect(overview.body.account).toMatchObject({ name: 'Clínica Sorriso Prado', plan: 'simples', billingStatus: 'trial', responsible: true, writable: true });
    // A contagem de pessoas varia com os outros testes que convidam gente para esta clínica.
    expect(overview.body.clinics).toEqual([expect.objectContaining({ id: clinicA, myRole: 'dentist', requireMfa: false })]);
    expect(overview.body.clinics[0].activePeople).toBeGreaterThanOrEqual(3);
    expect(overview.body.masters).toEqual([expect.objectContaining({ email: 'helena.prado@dev.fichaclin.test', responsible: true })]);
    for (const url of [`/api/workspace/accounts/${accountA}`, `/api/workspace/accounts/${accountA}/people`]) {
      expect((await rafael.call('GET', url)).status).toBe(404);
      expect((await h.anon('GET', url)).status).toBe(401);
    }
    expect((await rafael.call('POST', `/api/workspace/accounts/${accountA}/clinics`, { name: 'Invasão' })).status).toBe(404);
    expect((await rafael.call('POST', `/api/workspace/accounts/${accountA}/masters`, { userId: await userId('rafael.lima@dev.fichaclin.test') })).status).toBe(404);
  });

  it('clínica que exige 2FA exige também de quem a administra como Master', async () => {
    const { clinicId } = await contractWithoutCro('gestora.2fa@dev.fichaclin.test', 'Rede 2FA');
    await owner.query('UPDATE clinics SET require_mfa = true WHERE id = $1', [clinicId]);
    const login = await h.anon('POST', '/api/auth/login', { email: 'gestora.2fa@dev.fichaclin.test', password: PASSWORD });
    const me = (await h.session(cookieOf(login)).call('GET', '/api/auth/me')).body;
    expect(me.mfa).toMatchObject({ required: true, verified: false });
  });
});

describe('Gestão da clínica pelo Workspace, sem função de atendimento', () => {
  it('o Master cuida dos dados, do suporte, da auditoria e da exportação; o prontuário de cada paciente continua fechado', async () => {
    const { session, accountId, clinicId } = await contractWithoutCro('gestao.clinica@dev.fichaclin.test', 'Rede Gestão');
    // Recursos do plano da conta aparecem na visão geral (valem para todas as clínicas).
    expect((await session.call('GET', `/api/workspace/accounts/${accountId}`)).body.account.features).toEqual(['branding']);

    // Dados da clínica e política de segurança.
    const clinic = (await session.manage(clinicId, 'GET', '/api/clinic')).body;
    expect(clinic).toMatchObject({ name: 'Rede Gestão', requireMfa: false, hasLogo: false });
    expect((await session.manage(clinicId, 'PUT', '/api/clinic', { ...clinic, name: 'Rede Gestão Centro' })).status).toBe(200);
    expect((await session.manage(clinicId, 'GET', '/api/clinic')).body.name).toBe('Rede Gestão Centro');
    const policy = await session.manage(clinicId, 'PUT', '/api/clinic/security', { requireMfa: true });
    expect(policy.status).toBe(409); // só exige da equipe quem já usa 2FA
    expect((await session.manage(clinicId, 'GET', '/api/automations')).body.available).toBe(false); // plano Simples

    // Suporte: abre solicitação e autoriza o acesso do suporte, com prazo.
    const ticket = await session.manage(clinicId, 'POST', '/api/support/tickets', {
      category: 'orientacao', subject: 'Quero contratar o Fichaclin', description: 'Gostaria de contratar o Fichaclin para a clínica.',
    });
    expect(ticket.status).toBe(201);
    expect((await session.manage(clinicId, 'POST', '/api/support/grants', { reason: 'Ajuda na configuração', hours: 2, ticketId: ticket.body.id })).status).toBe(201);
    const support = (await session.manage(clinicId, 'GET', '/api/support')).body;
    expect(support).toMatchObject({ seesAll: true, canManage: true });
    expect(support.tickets).toHaveLength(1);
    expect(support.grants).toHaveLength(1);

    // Auditoria da clínica: eventos, filtro de pacientes e cadeia íntegra.
    const actions = (await session.manage(clinicId, 'GET', '/api/audit')).body.events.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['clinic.update', 'support.grant', 'support.ticket_create']));
    expect((await session.manage(clinicId, 'GET', '/api/audit/patients')).body.patients).toEqual([]);
    expect((await session.manage(clinicId, 'GET', '/api/audit/verify')).body.intact).toBe(true);

    // Quem responde pela conta leva todos os dados; abrir ou exportar UM prontuário depende de função clínica.
    const bulk = await session.manage(clinicId, 'GET', '/api/patients/export-all');
    expect(bulk.status).toBe(200);
    expect((await owner.query("SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'record.export_bulk'", [clinicId])).rows[0].n).toBe(1);
    expect((await session.manage(clinicId, 'GET', '/api/patients/00000000-0000-4000-8000-000000000000/export')).status).toBe(403);
    expect((await session.manage(clinicId, 'GET', '/api/patients')).status).toBe(403);
  });

  it('quem não é Master não audita nem exporta em lote sem acesso clínico', async () => {
    const rafael = await h.loginDev('rafael', clinicA);
    const camila = await h.loginDev('camila', clinicA);
    expect((await rafael.call('GET', '/api/audit/patients')).status).toBe(403);
    expect((await camila.call('GET', '/api/audit/patients')).status).toBe(403);
    expect((await camila.call('GET', '/api/patients/export-all')).status).toBe(403);
    // Dentista (não Master) exporta em lote como antes: tem acesso clínico e permissão de exportar.
    expect((await rafael.call('GET', '/api/patients/export-all')).status).toBe(200);
  });
});

describe('Clínicas da conta e acesso por clínica', () => {
  let master: Session;
  let accountId: string;
  let clinic1: string;
  let clinic2: string;
  let ana: { session: Session; userId: string };

  it('durante o teste a conta tem uma clínica; com assinatura ativa, o Master cria outras', async () => {
    const c = await contractWithoutCro('rede@dev.fichaclin.test', 'Rede Unidade Centro');
    master = c.session;
    accountId = c.accountId;
    clinic1 = c.clinicId;
    const blocked = await master.call('POST', `/api/workspace/accounts/${accountId}/clinics`, { name: 'Unidade Norte' });
    expect(blocked.status).toBe(402);
    expect(blocked.body.code).toBe('SUBSCRIPTION_REQUIRED');

    await owner.query("UPDATE accounts SET billing_status = 'active' WHERE id = $1", [accountId]);
    const created = await master.call('POST', `/api/workspace/accounts/${accountId}/clinics`, {
      name: 'Unidade Norte', acceptExtraCost: true,
      legalName: 'Rede Fictícia Odontologia Ltda', cnpj: '00.000.000/0001-00', phone: '(21) 99999-0000', email: 'norte@dev.fichaclin.test',
      techLeadName: 'Dra. Fictícia', techLeadCro: 'CRO-RJ 00000', address: { city: 'Nova Iguaçu', state: 'RJ' },
      reminderLegalBasis: 'tutela_saude',
    });
    expect(created.status).toBe(201);
    clinic2 = created.body.id;
    // O cadastro completo já fica gravado: não é preciso completar depois em Clínicas › Dados.
    const saved = (await owner.query(
      'SELECT legal_name, cnpj, phone, email, tech_lead_name, tech_lead_cro, address, reminder_legal_basis FROM clinics WHERE id = $1', [clinic2],
    )).rows[0];
    expect(saved).toMatchObject({
      legal_name: 'Rede Fictícia Odontologia Ltda', cnpj: '00.000.000/0001-00', phone: '(21) 99999-0000', email: 'norte@dev.fichaclin.test',
      tech_lead_name: 'Dra. Fictícia', tech_lead_cro: 'CRO-RJ 00000', address: { city: 'Nova Iguaçu', state: 'RJ' }, reminder_legal_basis: 'tutela_saude',
    });
    const overview = (await master.call('GET', `/api/workspace/accounts/${accountId}`)).body;
    expect(overview.clinics.map((x: any) => x.name)).toEqual(['Rede Unidade Centro', 'Unidade Norte']);
    // A clínica nova nasce com modelo de anamnese e com o evento na própria trilha de auditoria.
    expect((await owner.query('SELECT count(*)::int AS n FROM anamnesis_templates WHERE clinic_id = $1', [clinic2])).rows[0].n).toBe(1);
    expect((await owner.query("SELECT count(*)::int AS n FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.created'", [clinic2])).rows[0].n).toBe(1);
  });

  it('a 1ª clínica nasce só com o nome e fica completa quando o Master preenche os dados', async () => {
    const c = await contractWithoutCro('primeira@dev.fichaclin.test', 'Unidade Primeira');
    const first = async () => (await c.session.call('GET', `/api/workspace/accounts/${c.accountId}`)).body.clinics[0];
    expect((await first()).profileComplete).toBe(false);
    const data = {
      name: 'Unidade Primeira', legalName: 'Primeira Odontologia Ltda', cnpj: '00.000.000/0001-00', phone: '(21) 98888-0000',
      address: { city: 'Nilópolis', state: 'RJ' },
    };
    // Faltando um dos dados (cidade), continua incompleta.
    expect((await c.session.manage(c.clinicId, 'PUT', '/api/clinic', { ...data, address: {} })).status).toBe(200);
    expect((await first()).profileComplete).toBe(false);
    expect((await c.session.manage(c.clinicId, 'PUT', '/api/clinic', data)).status).toBe(200);
    expect((await first()).profileComplete).toBe(true);
  });

  it('os dados da clínica ficam na conta: o Master edita, a mudança vai para a auditoria de cada unidade', async () => {
    const c = await contractWithoutCro('dados.clinica@dev.fichaclin.test', 'Unidade Centro Dados');
    const url = `/api/workspace/accounts/${c.accountId}/clinic`;
    expect((await c.session.call('GET', url)).body).toMatchObject({ name: 'Unidade Centro Dados', cnpj: null });
    expect((await c.session.call('GET', `/api/workspace/accounts/${c.accountId}`)).body.account.clinicComplete).toBe(false);
    const data = {
      name: 'Odonto Fictícia', legalName: 'Odonto Fictícia Ltda', cnpj: '00.000.000/0001-00', phone: '(21) 97777-0000',
      email: 'contato@dev.fichaclin.test', techLeadName: 'Dra. Fictícia', techLeadCro: 'CRO-RJ 00001',
      address: { city: 'Nova Iguaçu', state: 'RJ' },
    };
    expect((await c.session.call('PUT', url, data)).status).toBe(200);
    expect((await c.session.call('GET', url)).body).toMatchObject(data);
    const overview = (await c.session.call('GET', `/api/workspace/accounts/${c.accountId}`)).body;
    expect(overview.account).toMatchObject({ name: 'Odonto Fictícia', clinicComplete: true });
    // A unidade continua com o próprio nome.
    expect(overview.clinics[0].name).toBe('Unidade Centro Dados');
    const logged = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'account.clinic_updated'", [c.clinicId])).rows;
    expect(logged).toHaveLength(1);
    expect(logged[0].metadata.changed).toEqual(expect.arrayContaining(['name', 'cnpj', 'address']));
    // Quem não é Master da conta não vê nem altera.
    const other = await contractWithoutCro('outra.dados@dev.fichaclin.test', 'Unidade Outra');
    expect((await other.session.call('GET', url)).status).toBe(404);
    expect((await other.session.call('PUT', url, data)).status).toBe(404);
  });

  it('o Master libera outra clínica da conta, com função e áreas próprias, sem novo convite', async () => {
    ana = await inviteViaWorkspace(master, clinic1, { email: 'ana.rede@dev.fichaclin.test', name: 'Ana Fictícia', role: 'reception' });
    expect((await ana.session.call('GET', '/api/auth/me')).body.clinics.map((c: any) => c.id)).toEqual([clinic1]);
    // Pessoa de fora da conta não pode ser vinculada direto (entra por convite).
    const outsider = await userId('rafael.lima@dev.fichaclin.test');
    expect((await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${outsider}/clinics/${clinic2}`, { role: 'dentist' })).status).toBe(404);
    // Clínica de outra conta não entra.
    expect((await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinicA}`, { role: 'reception' })).status).toBe(404);
    // Dentista precisa de CRO.
    expect((await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinic2}`, { role: 'dentist' })).status).toBe(400);
    // Permissão de gestão não é concedível.
    expect((await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinic2}`, { role: 'reception', permissions: ['users:manage'] })).status).toBe(400);

    // Na clínica 2, a Ana é recepção com acesso de leitura ao prontuário (área a mais só ali).
    const grant = await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinic2}`, {
      role: 'reception', permissions: ['patients:read', 'patients:write', 'clinical:read'],
    });
    expect(grant.status).toBe(200);
    expect(grant.body.effectivePermissions).toEqual(['patients:read', 'patients:write', 'clinical:read']);
    const me = (await ana.session.call('GET', '/api/auth/me')).body;
    expect(me.clinics.map((c: any) => c.id).sort()).toEqual([clinic1, clinic2].sort());
    expect((await ana.session.call('POST', '/api/auth/select-clinic', { clinicId: clinic2 })).status).toBe(200);
    expect((await ana.session.call('GET', '/api/auth/me')).body.current.permissions).toEqual(['patients:read', 'patients:write', 'clinical:read']);
    expect((await ana.session.call('POST', '/api/auth/select-clinic', { clinicId: clinic1 })).status).toBe(200);
    expect((await ana.session.call('GET', '/api/auth/me')).body.current.permissions).toEqual(['patients:read', 'patients:write']);

    // A visão do workspace mostra a pessoa com o acesso em cada clínica; a mudança fica na auditoria da clínica.
    const people = (await master.call('GET', `/api/workspace/accounts/${accountId}/people`)).body;
    const row = people.people.find((p: any) => p.userId === ana.userId);
    expect(row).toMatchObject({ name: 'Ana Fictícia', master: false, responsible: false });
    expect(row.access.map((a: any) => [a.clinicId, a.role, a.active, a.permissions]).sort()).toEqual([
      [clinic1, 'reception', true, null],
      [clinic2, 'reception', true, ['patients:read', 'patients:write', 'clinical:read']],
    ].sort());
    expect(people.people.find((p: any) => p.responsible)).toMatchObject({ email: 'rede@dev.fichaclin.test', master: true, access: [] });
    const audit = (await owner.query("SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'membership.granted'", [clinic2])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ before: null, via: 'workspace', after: { role: 'reception', active: true } });

    // Lista igual ao padrão da função volta a ser "padrão".
    const back = await master.call('PUT', `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinic2}`, {
      role: 'reception', permissions: ['patients:write', 'patients:read'],
    });
    expect(back.status).toBe(200);
    expect((await owner.query('SELECT permissions FROM memberships WHERE id = $1', [back.body.membershipId])).rows[0].permissions).toBeNull();
  });

  it('conta suspensa não amplia acesso, mas sempre permite tirar', async () => {
    await owner.query("UPDATE accounts SET billing_status = 'suspended', suspension_reason = 'nonpayment' WHERE id = $1", [accountId]);
    const url = `/api/workspace/accounts/${accountId}/people/${ana.userId}/clinics/${clinic2}`;
    expect((await master.call('POST', `/api/workspace/accounts/${accountId}/clinics`, { name: 'Unidade Sul' })).status).toBe(402);
    expect((await master.call('PUT', url, { role: 'reception', active: true })).status).toBe(402);
    expect((await master.call('PUT', url, { role: 'reception', active: false })).status).toBe(200);
    expect((await ana.session.call('GET', '/api/auth/me')).body.clinics.map((c: any) => c.id)).toEqual([clinic1]);
    expect((await ana.session.call('POST', '/api/auth/select-clinic', { clinicId: clinic2 })).status).toBe(403);
    await owner.query("UPDATE accounts SET billing_status = 'active', suspension_reason = NULL WHERE id = $1", [accountId]);
  });

  describe('Masters e responsável pela assinatura', () => {
    let bia: { session: Session; userId: string };

    it('qualquer Master torna Master quem já trabalha na conta; só o responsável tira', async () => {
      bia = await inviteViaWorkspace(master, clinic1, { email: 'bia.rede@dev.fichaclin.test', name: 'Bia Fictícia', role: 'dentist', cro: 'CRO-SP 77777' });
      const masters = `/api/workspace/accounts/${accountId}/masters`;
      // Pessoa de fora da conta não vira Master; quem não é Master não promove ninguém.
      expect((await master.call('POST', masters, { userId: await userId('rafael.lima@dev.fichaclin.test') })).status).toBe(404);
      expect((await ana.session.call('POST', masters, { userId: ana.userId })).status).toBe(404);

      expect((await master.call('POST', masters, { userId: ana.userId })).status).toBe(201);
      expect((await master.call('POST', masters, { userId: ana.userId })).status).toBe(409);
      expect((await ana.session.call('GET', '/api/auth/me')).body.masterOf).toEqual([{ accountId, name: 'Rede Unidade Centro', responsible: false, planPending: false }]);
      // A Ana (Master comum) administra as clínicas e promove a Bia...
      expect((await ana.session.manage(clinic2, 'GET', '/api/users')).status).toBe(200);
      expect((await ana.session.call('POST', masters, { userId: bia.userId })).status).toBe(201);
      // ...mas não tira a Bia nem o responsável.
      expect((await ana.session.call('DELETE', `${masters}/${bia.userId}`)).status).toBe(403);
      const responsavel = await userId('rede@dev.fichaclin.test');
      const naoSai = await ana.session.call('DELETE', `${masters}/${responsavel}`);
      expect(naoSai.status).toBe(403);
      expect(naoSai.body.code).toBe('ACCOUNT_OWNER');
      expect((await master.call('DELETE', `${masters}/${responsavel}`)).status).toBe(403);

      // O responsável tira a Bia; ela perde a gestão na hora e continua atendendo.
      expect((await master.call('DELETE', `${masters}/${bia.userId}`)).status).toBe(200);
      expect((await bia.session.manage(clinic1, 'GET', '/api/users')).status).toBe(403);
      expect((await bia.session.call('GET', `/api/workspace/accounts/${accountId}`)).status).toBe(404);
      expect((await bia.session.call('GET', '/api/patients')).status).toBe(200);
      // Cada Master pode sair por conta própria.
      expect((await master.call('POST', masters, { userId: bia.userId })).status).toBe(201);
      expect((await bia.session.call('DELETE', `${masters}/${bia.userId}`)).status).toBe(200);
      expect((await bia.session.call('GET', '/api/auth/me')).body.masterOf).toEqual([]);

      // Tudo isso está na auditoria das duas clínicas da conta, com a cadeia íntegra.
      for (const c of [clinic1, clinic2]) {
        const actions = (await owner.query("SELECT action FROM audit_log WHERE clinic_id = $1 AND action LIKE 'account.%' ORDER BY id", [c])).rows.map((r) => r.action);
        expect(actions).toEqual(['account.master_added', 'account.master_added', 'account.master_removed', 'account.master_added', 'account.master_removed']);
        expect((await owner.query('SELECT verify_audit_chain($1) AS b', [c])).rows[0].b).toBeNull();
      }
    });

    it('o responsável transfere a assinatura para outro Master, confirmando com a senha', async () => {
      const transfer = `/api/workspace/accounts/${accountId}/transfer`;
      const responsavel = await userId('rede@dev.fichaclin.test');
      // Só o responsável transfere; só para quem já é Master; só com a senha certa.
      expect((await ana.session.call('POST', transfer, { userId: ana.userId, password: PASSWORD })).status).toBe(403);
      expect((await master.call('POST', transfer, { userId: bia.userId, password: PASSWORD })).status).toBe(400);
      expect((await master.call('POST', transfer, { userId: responsavel, password: PASSWORD })).status).toBe(400);
      expect((await master.call('POST', transfer, { userId: ana.userId, password: 'senha-errada-000' })).status).toBe(401);
      expect((await owner.query('SELECT owner_user_id FROM accounts WHERE id = $1', [accountId])).rows[0].owner_user_id).toBe(responsavel);

      expect((await master.call('POST', transfer, { userId: ana.userId, password: PASSWORD })).status).toBe(200);
      expect((await owner.query('SELECT owner_user_id FROM accounts WHERE id = $1', [accountId])).rows[0].owner_user_id).toBe(ana.userId);
      expect((await ana.session.call('GET', '/api/auth/me')).body.masterOf[0].responsible).toBe(true);
      expect((await master.call('GET', '/api/auth/me')).body.masterOf[0].responsible).toBe(false);
      // O antigo responsável virou Master comum: agora pode ser tirado pela nova responsável, e ela não.
      const masters = `/api/workspace/accounts/${accountId}/masters`;
      expect((await master.call('DELETE', `${masters}/${ana.userId}`)).status).toBe(403);
      expect((await ana.session.call('DELETE', `${masters}/${responsavel}`)).status).toBe(200);
      expect((await master.call('GET', `/api/workspace/accounts/${accountId}`)).status).toBe(404);
      const last = (await owner.query(
        "SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = 'account.owner_transferred'", [clinic2])).rows;
      expect(last).toHaveLength(1);
      expect(last[0].metadata).toEqual({ fromUserId: responsavel, toUserId: ana.userId });
    });
  });
});

describe('Entrada: cadastro só da pessoa, modo visualização e cadastro da clínica no plano', () => {
  const clinic = {
    name: 'Rede Entrada Fictícia', legalName: 'Rede Entrada Fictícia Ltda', cnpj: '11.222.333/0001-81', phone: '(21) 3333-4444',
    email: 'contato.entrada@dev.fichaclin.test', techLeadName: 'Dra. Fictícia Entrada', techLeadCro: 'CRO-RJ 00002',
    address: { cep: '26500-000', street: 'Rua Fictícia', number: '10', district: 'Centro', city: 'Nilópolis', state: 'rj' },
  };

  async function signupOnly(email: string, cro?: string) {
    const r = await h.anon('POST', '/api/auth/signup', { name: 'Pessoa Entrada', email, password: PASSWORD, cro, plan: 'max', acceptTerms: true });
    expect(r.status).toBe(201);
    const session = h.session(cookieOf(r));
    const me = (await session.call('GET', '/api/auth/me')).body;
    return { session, me, accountId: me.masterOf[0].accountId as string };
  }

  it('o cadastro cria só a pessoa e a conta: sem unidade, sem plano e sem teste', async () => {
    const { session, me, accountId } = await signupOnly('entrada.visual@dev.fichaclin.test');
    expect(me.clinics).toEqual([]);
    expect(me.current).toBeNull();
    expect(me.masterOf[0]).toMatchObject({ planPending: true });
    const overview = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body;
    expect(overview.clinics).toEqual([]);
    expect(overview.account).toMatchObject({ plan: null, trialEndsAt: null, writable: false });
    // O teste não começa sem a clínica, nem pelo caminho antigo.
    expect((await session.call('POST', `/api/workspace/accounts/${accountId}/plan`, { plan: 'max' })).status).toBe(409);
    expect((await session.call('POST', `/api/workspace/accounts/${accountId}/subscription/request`, { plan: 'max' })).status).toBe(409);
  });

  it('cadastrar a clínica no modo teste cria a 1ª unidade com os mesmos dados e começa o teste', async () => {
    const { session, accountId } = await signupOnly('entrada.teste@dev.fichaclin.test');
    const url = `/api/workspace/accounts/${accountId}/onboarding`;
    // CNPJ com dígito errado, telefone sem DDD e CRO do responsável faltando são recusados.
    expect((await session.call('POST', url, { plan: 'max', mode: 'trial', clinic: { ...clinic, cnpj: '11.222.333/0001-82' } })).status).toBe(400);
    expect((await session.call('POST', url, { plan: 'max', mode: 'trial', clinic: { ...clinic, phone: '3333-4444' } })).status).toBe(400);
    expect((await session.call('POST', url, { plan: 'max', mode: 'trial', clinic: { ...clinic, techLeadCro: '' } })).status).toBe(400);
    // Atender como dentista exige o CRO da pessoa.
    expect((await session.call('POST', url, { plan: 'max', mode: 'trial', attends: true, clinic })).status).toBe(400);

    const r = await session.call('POST', url, { plan: 'max', mode: 'trial', unitName: 'Unidade Entrada Centro', clinic: { ...clinic, cnpj: '11222333000181' } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, mode: 'trial', plan: 'max' });
    expect(r.body.trialEndsAt).toBeTruthy();
    const overview = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body;
    expect(overview.account).toMatchObject({ name: 'Rede Entrada Fictícia', plan: 'max', billingStatus: 'trial', clinicComplete: true, writable: true });
    expect(overview.clinics.map((c: any) => c.name)).toEqual(['Unidade Entrada Centro']);
    expect((await session.call('GET', `/api/workspace/accounts/${accountId}/clinic`)).body).toMatchObject({ cnpj: '11.222.333/0001-81', address: { state: 'RJ' } });
    const unit = (await owner.query('SELECT cnpj, tech_lead_cro FROM clinics WHERE id = $1', [r.body.clinicId])).rows[0];
    expect(unit).toEqual({ cnpj: '11.222.333/0001-81', tech_lead_cro: 'CRO-RJ 00002' });
    expect((await owner.query('SELECT count(*)::int AS n FROM anamnesis_templates WHERE clinic_id = $1', [r.body.clinicId])).rows[0].n).toBe(1);
    // Uma vez só: outra unidade é pelo Cadastrar unidade.
    expect((await session.call('POST', url, { plan: 'max', mode: 'trial', clinic })).status).toBe(409);
  });

  it('no modo assinar a clínica é cadastrada, mas o plano fica para o pagamento', async () => {
    const { session, accountId } = await signupOnly('entrada.assinar@dev.fichaclin.test', 'CRO-RJ 00003');
    const r = await session.call('POST', `/api/workspace/accounts/${accountId}/onboarding`, { plan: 'simples', mode: 'subscribe', attends: true, clinic });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ mode: 'subscribe', trialEndsAt: null });
    const overview = (await session.call('GET', `/api/workspace/accounts/${accountId}`)).body;
    expect(overview.account).toMatchObject({ plan: null, writable: false });
    expect(overview.clinics).toHaveLength(1);
    // Quem atende entra como dentista na unidade.
    expect((await session.call('GET', '/api/auth/me')).body.clinics.map((c: any) => [c.id, c.role])).toEqual([[r.body.clinicId, 'dentist']]);
  });

  it('só o responsável pela assinatura cadastra a clínica', async () => {
    const { accountId } = await signupOnly('entrada.dona@dev.fichaclin.test');
    const other = await signupOnly('entrada.outra@dev.fichaclin.test');
    expect((await other.session.call('POST', `/api/workspace/accounts/${accountId}/onboarding`, { plan: 'max', mode: 'trial', clinic })).status).toBe(404);
  });
});

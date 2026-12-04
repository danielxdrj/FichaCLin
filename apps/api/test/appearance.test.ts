import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { DEV_PASSWORD } from '../src/db/seed.js';
import { recordToHtml } from '../src/services/record-html.js';
import { harness, OWNER_URL } from './helpers.js';

/** Aparência pessoal (modo, paleta e menu) × identidade institucional do consultório (logotipo e cor da marca). */
let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

const ESCURO_AZUL_SUPERIOR = { mode: 'dark', palette: 'azul', menu: 'superior' };

describe('Aparência pessoal', () => {
  it('fica na conta da pessoa, vale em outro computador e não muda nada para a equipe nem para o consultório', async () => {
    const { session: dono, clinicId, password } = await h.signup('aparencia.dono@dev.fichaclin.test', 'Consultório Aparência');
    const colega = await h.inviteAndRegister(dono, {
      email: 'aparencia.colega@dev.fichaclin.test', name: 'Colega Aparência', role: 'reception', password: 'senha-teste-123',
    });
    expect((await dono.call('GET', '/api/auth/me')).body.user.appearance).toBeNull();

    const saved = await dono.call('PUT', '/api/account/appearance', ESCURO_AZUL_SUPERIOR);
    expect(saved.status).toBe(200);
    expect((await dono.call('GET', '/api/auth/me')).body.user.appearance).toEqual(ESCURO_AZUL_SUPERIOR);

    // A colega do mesmo consultório continua sem escolha própria (vê o padrão).
    expect((await colega.session.call('GET', '/api/auth/me')).body.user.appearance).toBeNull();
    // Nada muda na identidade do consultório nem nos recursos do plano.
    const clinic = (await owner.query('SELECT c.accent_color, a.feature_overrides FROM clinics c JOIN accounts a ON a.id = c.account_id WHERE c.id = $1', [clinicId])).rows[0];
    expect(clinic.accent_color).toBeNull();
    expect(clinic.feature_overrides).toEqual({});
    expect((await dono.call('GET', '/api/auth/me')).body.current.accentColor).toBeNull();

    // Outra sessão (outro computador): a escolha acompanha a pessoa.
    const outra = await h.loginWith('aparencia.dono@dev.fichaclin.test', password);
    expect((await outra.call('GET', '/api/auth/me')).body.user.appearance).toEqual(ESCURO_AZUL_SUPERIOR);
  });

  it('aceita só as opções definidas', async () => {
    const { session } = await h.signup('aparencia.valida@dev.fichaclin.test', 'Consultório Validação');
    const invalid = [
      { ...ESCURO_AZUL_SUPERIOR, palette: 'laranja' },
      { ...ESCURO_AZUL_SUPERIOR, palette: '#ff0000' },
      { ...ESCURO_AZUL_SUPERIOR, mode: 'auto' },
      { ...ESCURO_AZUL_SUPERIOR, menu: 'flutuante' },
      { mode: 'dark', palette: 'azul' },
      // Campo estranho (ex.: tentar mexer na cor do consultório por aqui) é recusado.
      { ...ESCURO_AZUL_SUPERIOR, accentColor: 'oceano' },
    ];
    for (const body of invalid) expect((await session.call('PUT', '/api/account/appearance', body)).status).toBe(400);
    expect((await session.call('GET', '/api/auth/me')).body.user.appearance).toBeNull();
  });

  it('exige sessão completa: sem login não grava; com o 2FA pendente também não', async () => {
    expect((await h.anon('PUT', '/api/account/appearance', ESCURO_AZUL_SUPERIOR)).status).toBe(401);
    const login = await h.anon('POST', '/api/auth/login', { email: 'helena.prado@dev.fichaclin.test', password: DEV_PASSWORD });
    const pending = h.session(String(login.headers['set-cookie']).split(';')[0]);
    expect((await pending.call('PUT', '/api/account/appearance', ESCURO_AZUL_SUPERIOR)).body.code).toBe('MFA_REQUIRED');
  });

  it('valor guardado que deixou de existir (ex.: paleta retirada) é ignorado: vale o padrão', async () => {
    const { session } = await h.signup('aparencia.antiga@dev.fichaclin.test', 'Consultório Paleta Antiga');
    await owner.query(
      `UPDATE users SET appearance = '{"mode": "dark", "palette": "retirada", "menu": "lateral"}' WHERE email = 'aparencia.antiga@dev.fichaclin.test'`,
    );
    expect((await session.call('GET', '/api/auth/me')).body.user.appearance).toBeNull();
    // O banco só aceita objeto.
    await expect(owner.query(`UPDATE users SET appearance = '"escuro"' WHERE email = 'aparencia.antiga@dev.fichaclin.test'`)).rejects.toThrow();
  });
});

describe('Identidade do consultório', () => {
  it('cor da marca: definida pelo proprietário, sai no prontuário exportado e depende do recurso do plano', async () => {
    const { session: dono, clinicId } = await h.signup('marca.documento@dev.fichaclin.test', 'Consultório Documento');
    expect((await dono.call('PUT', '/api/clinic/appearance', { accentColor: 'ameixa' })).status).toBe(200);
    expect((await dono.call('GET', '/api/auth/me')).body.current.accentColor).toBe('ameixa');
    // A cor do consultório não vira a aparência pessoal de ninguém.
    expect((await dono.call('GET', '/api/auth/me')).body.user.appearance).toBeNull();

    const patient = await dono.call('POST', '/api/patients', { fullName: 'Paciente Documento', birthDate: '1985-05-05', phone: '(11) 90000-4444' });
    expect(patient.status).toBe(201);
    const record = await dono.call('GET', `/api/patients/${patient.body.id}/export`);
    expect(record.status).toBe(200);
    expect(record.body.clinic.brandColor).toBe('#6b2d5e');
    expect(recordToHtml(record.body)).toContain('--brand: #6b2d5e');

    // Sem o recurso de identidade visual, a cor deixa de aparecer (como o logotipo).
    await owner.query(`UPDATE accounts SET feature_overrides = '{"branding": false}' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)`, [clinicId]);
    expect((await dono.call('GET', '/api/auth/me')).body.current.accentColor).toBeNull();
    const plain = await dono.call('GET', `/api/patients/${patient.body.id}/export`);
    expect(plain.body.clinic.brandColor).toBeNull();
    expect(recordToHtml(plain.body)).toContain('--brand: #0d5c5a');
  });
});

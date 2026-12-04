import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { harness, APP_URL, OWNER_URL } from './helpers.js';

/** Conta do contratante: plano, teste e situação por conta; Master responsável pela assinatura. */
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

/** Conexão com o papel da aplicação, agindo como uma pessoa (e, se houver, num consultório). */
async function asUser<T>(userId: string, clinicId: string | null, fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: APP_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', $2, true)", [userId, clinicId ?? '']);
    return await fn(db);
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await db.end();
  }
}

const userId = async (email: string) => (await owner.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id as string;
const accountOf = async (clinicId: string) =>
  (await owner.query('SELECT a.* FROM accounts a JOIN clinics c ON c.account_id = a.id WHERE c.id = $1', [clinicId])).rows[0];

describe('Contratação cria a conta', () => {
  it('quem contrata vira o Master responsável; a conta nasce em teste de 7 dias no plano Simples', async () => {
    const { session, clinicId } = await h.signup('contratante@dev.fichaclin.test', 'Consultório da Conta');
    const uid = await userId('contratante@dev.fichaclin.test');
    const account = await accountOf(clinicId);
    expect(account).toMatchObject({ name: 'Consultório da Conta', owner_user_id: uid, billing_status: 'trial', plan: 'simples' });
    const days = (new Date(account.trial_ends_at).getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    const masters = (await owner.query('SELECT user_id, created_by, revoked_at FROM account_masters WHERE account_id = $1', [account.id])).rows;
    expect(masters).toEqual([{ user_id: uid, created_by: null, revoked_at: null }]);
    // A situação e o plano que a sessão enxerga são os da conta.
    const me = (await session.call('GET', '/api/auth/me')).body;
    expect(me.current).toMatchObject({ billingStatus: 'trial', plan: 'simples', trialDaysLeft: 7 });
    expect(me.clinics[0]).toMatchObject({ id: clinicId, billingStatus: 'trial' });
    const clinic = (await session.call('GET', '/api/clinic')).body;
    expect(clinic).toMatchObject({ plan: 'simples', billingStatus: 'trial' });
    expect(clinic.trialEndsAt).toBe(new Date(account.trial_ends_at).toISOString());
  });

  it('o teste e o plano valem para todas as clínicas da conta', async () => {
    const { session, clinicId } = await h.signup('duas.clinicas@dev.fichaclin.test', 'Unidade Um');
    const uid = await userId('duas.clinicas@dev.fichaclin.test');
    const account = await accountOf(clinicId);
    const second = (await owner.query("INSERT INTO clinics (account_id, name) VALUES ($1, 'Unidade Dois') RETURNING id", [account.id])).rows[0].id;
    await owner.query("INSERT INTO memberships (clinic_id, user_id, role) VALUES ($1, $2, 'dentist')", [second, uid]);
    await owner.query("UPDATE accounts SET plan = 'max' WHERE id = $1", [account.id]);
    expect((await session.call('POST', '/api/auth/select-clinic', { clinicId: second })).status).toBe(200);
    const inSecond = (await session.call('GET', '/api/auth/me')).body.current;
    expect(inSecond).toMatchObject({ clinicId: second, billingStatus: 'trial', plan: 'max' });
    expect(inSecond.features).toEqual(['branding', 'automations', 'ai_radiografia', 'model3d']);

    // Teste vencido: as duas clínicas ficam somente leitura.
    await owner.query("UPDATE accounts SET trial_ends_at = now() - interval '1 minute' WHERE id = $1", [account.id]);
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'trial_expired' });
    expect((await session.call('POST', '/api/auth/select-clinic', { clinicId })).status).toBe(200);
    expect((await session.call('GET', '/api/auth/me')).body.current).toMatchObject({ billingStatus: 'suspended', suspensionReason: 'trial_expired' });
  });
});

describe('Master responsável pela assinatura (regras no banco)', () => {
  it('o responsável não deixa de ser Master, e só um Master pode virar responsável', async () => {
    const { clinicId } = await h.signup('responsavel@dev.fichaclin.test', 'Conta do Responsável');
    const account = await accountOf(clinicId);
    const responsavel = await userId('responsavel@dev.fichaclin.test');
    const outra = await userId('contratante@dev.fichaclin.test');

    await expect(
      owner.query('UPDATE account_masters SET revoked_at = now() WHERE account_id = $1 AND user_id = $2', [account.id, responsavel]),
    ).rejects.toThrow(/não pode deixar de ser Master/);
    await expect(owner.query('DELETE FROM account_masters WHERE account_id = $1', [account.id])).rejects.toThrow(/Exclusão proibida/);
    // Quem não é Master da conta não pode assumir a assinatura.
    await expect(owner.query('UPDATE accounts SET owner_user_id = $2 WHERE id = $1', [account.id, outra])).rejects.toThrow(/precisa ser Master/);

    // Transferência: a outra pessoa vira Master, assume a assinatura, e aí o antigo responsável pode sair.
    await owner.query('INSERT INTO account_masters (account_id, user_id, created_by) VALUES ($1, $2, $3)', [account.id, outra, responsavel]);
    await owner.query('UPDATE accounts SET owner_user_id = $2 WHERE id = $1', [account.id, outra]);
    await owner.query('UPDATE account_masters SET revoked_at = now(), revoked_by = $3 WHERE account_id = $1 AND user_id = $2', [account.id, responsavel, outra]);
    await expect(
      owner.query('UPDATE account_masters SET revoked_at = now() WHERE account_id = $1 AND user_id = $2', [account.id, outra]),
    ).rejects.toThrow(/não pode deixar de ser Master/);
  });
});

describe('Isolamento das contas (REQ-26)', () => {
  it('a conta é visível para os Masters e para quem trabalha numa clínica dela, e para mais ninguém', async () => {
    const clinics = (await owner.query('SELECT id, name, account_id FROM clinics ORDER BY name')).rows;
    const a = clinics.find((c) => c.name.startsWith('Clínica Sorriso'))!;
    const b = clinics.find((c) => c.name.startsWith('Odonto Centro'))!;
    const helena = await userId('helena.prado@dev.fichaclin.test');
    const rafael = await userId('rafael.lima@dev.fichaclin.test');
    const visible = (uid: string, clinic: string | null) =>
      asUser(uid, clinic, async (db) => (await db.query('SELECT id FROM accounts WHERE id = ANY($1)', [[a.account_id, b.account_id]])).rows.map((r) => r.id).sort());

    // Helena é a Master responsável das duas contas; Rafael só trabalha na clínica A.
    expect(await visible(helena, null)).toEqual([a.account_id, b.account_id].sort());
    expect(await visible(rafael, a.id)).toEqual([a.account_id]);
    const estranho = await userId('contratante@dev.fichaclin.test');
    expect(await visible(estranho, null)).toEqual([]);

    // Quem não é Master não enxerga os Masters da conta nem consegue se tornar um.
    await asUser(rafael, a.id, async (db) => {
      expect((await db.query('SELECT 1 FROM account_masters WHERE account_id = $1', [a.account_id])).rowCount).toBe(0);
      await expect(db.query('INSERT INTO account_masters (account_id, user_id) VALUES ($1, $2)', [a.account_id, rafael])).rejects.toThrow(/row-level security/);
    });
    // Ninguém cria conta em nome de outra pessoa, nem clínica numa conta de que não é Master.
    await asUser(rafael, null, async (db) => {
      await expect(db.query("INSERT INTO accounts (name, owner_user_id) VALUES ('x', $1)", [helena])).rejects.toThrow(/row-level security/);
    });
    await asUser(rafael, null, async (db) => {
      const id = (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
      await db.query("SELECT set_config('app.clinic_id', $1, true)", [id]);
      await expect(db.query("INSERT INTO clinics (id, account_id, name) VALUES ($1, $2, 'x')", [id, a.account_id])).rejects.toThrow(/row-level security/);
    });
    // O papel da aplicação não cria conta já ativa (a situação não é informável).
    await asUser(rafael, null, async (db) => {
      await expect(db.query("INSERT INTO accounts (name, owner_user_id, billing_status) VALUES ('x', $1, 'active')", [rafael])).rejects.toThrow(/permission denied/);
    });
  });
});

/**
 * A migração 015 converte os consultórios existentes em contas. Como o banco de teste nasce vazio, este teste monta
 * um banco à parte no estado anterior (migrações 001–014), cria dados no formato antigo e só então aplica a 015.
 */
describe('Migração dos consultórios existentes para contas', () => {
  const DB = 'fichaclin_test_migracao_contas';
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../src/db/migrations');

  it('cada consultório vira uma conta com a situação, o plano e o teste que tinha; proprietários viram Master', async () => {
    await owner.query(`DROP DATABASE IF EXISTS ${DB}`);
    await owner.query(`CREATE DATABASE ${DB}`);
    const db = new pg.Client({ connectionString: OWNER_URL.replace(/\/[^/]+$/, `/${DB}`) });
    await db.connect();
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
      for (const f of files.filter((x) => x < '015')) await db.query(readFileSync(join(dir, f), 'utf8'));

      const user = async (email: string) =>
        (await db.query("INSERT INTO users (email, name, password_hash) VALUES ($1, $1, 'x') RETURNING id", [email])).rows[0].id as string;
      const [u1, u2, u3] = [await user('u1@exemplo.test'), await user('u2@exemplo.test'), await user('u3@exemplo.test')];
      await db.query("UPDATE users SET cro = 'CRO-SP 1' WHERE id = $1", [u1]); // u1 atende; u2 e u3 não têm CRO
      const clinic = async (name: string, cols: string, vals: string) =>
        (await db.query(`INSERT INTO clinics (name, ${cols}) VALUES ($1, ${vals}) RETURNING id`, [name])).rows[0].id as string;
      const x = await clinic('X', 'billing_status, plan, feature_overrides', `'active', 'master', '{"maxUsers": 5}'`);
      const y = await clinic('Y', 'billing_status, plan, trial_ends_at', `'trial', 'essencial', '2030-01-01T12:00:00Z'`);
      const z = await clinic('Z', 'billing_status, plan, suspension_reason, suspended_at', `'suspended', 'tradicional', 'trial_expired', now()`);
      const member = (c: string, u: string, role: string, at: string, active = true) =>
        db.query('INSERT INTO memberships (clinic_id, user_id, role, created_at, active) VALUES ($1, $2, $3, $4, $5)', [c, u, role, at, active]);
      await member(x, u2, 'owner', '2026-02-01');   // proprietário mais recente
      await member(x, u1, 'owner', '2026-01-01');   // proprietário mais antigo: vira o responsável
      await member(x, u3, 'reception', '2025-01-01');
      await member(y, u2, 'owner', '2026-03-01');
      await member(z, u1, 'owner', '2026-01-01', false); // proprietário desativado
      await member(z, u3, 'owner', '2026-06-01');

      for (const f of files.filter((x2) => x2 >= '015')) await db.query(readFileSync(join(dir, f), 'utf8'));

      const acc = async (clinicId: string) =>
        (await db.query(
          `SELECT a.name, a.owner_user_id, a.billing_status, a.plan, a.trial_ends_at, a.suspension_reason, a.feature_overrides,
                  (SELECT array_agg(m.user_id ORDER BY m.user_id) FROM account_masters m WHERE m.account_id = a.id AND m.revoked_at IS NULL) AS masters
             FROM accounts a JOIN clinics c ON c.account_id = a.id WHERE c.id = $1`, [clinicId])).rows[0];
      expect((await db.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n).toBe(3);
      expect(await acc(x)).toMatchObject({
        name: 'X', owner_user_id: u1, billing_status: 'active', plan: 'max', feature_overrides: { maxUsers: 5 }, masters: [u1, u2].sort(),
      });
      const ay = await acc(y);
      expect(ay).toMatchObject({ name: 'Y', owner_user_id: u2, billing_status: 'trial', plan: 'simples', masters: [u2] });
      expect(new Date(ay.trial_ends_at).toISOString()).toBe('2030-01-01T12:00:00.000Z');
      // Proprietário ativo tem preferência sobre o desativado, que não vira Master.
      expect(await acc(z)).toMatchObject({ owner_user_id: u3, billing_status: 'suspended', plan: 'simples', suspension_reason: 'trial_expired', masters: [u3] });
      // Migração 016: o papel "proprietário" some do consultório. Com CRO vira dentista; sem CRO vira recepção
      // mantendo o acesso de atendimento que tinha. A gestão passa a vir de ser Master.
      const roles = (await db.query('SELECT user_id, role, permissions FROM memberships WHERE clinic_id = $1 ORDER BY created_at', [x])).rows;
      expect(roles).toEqual([
        { user_id: u3, role: 'reception', permissions: null },
        { user_id: u1, role: 'dentist', permissions: null },
        { user_id: u2, role: 'reception', permissions: ['patients:read', 'patients:write', 'clinical:read', 'clinical:write', 'anamnesis:template', 'export'] },
      ]);
      expect((await db.query("SELECT count(*)::int AS n FROM memberships WHERE role = 'owner'")).rows[0].n).toBe(0);
      const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'clinics'")).rows.map((r) => r.column_name);
      expect(cols).toContain('account_id');
      for (const gone of ['billing_status', 'plan', 'trial_ends_at', 'suspension_reason', 'suspended_at', 'feature_overrides']) {
        expect(cols).not.toContain(gone);
      }
    } finally {
      await db.end();
      await owner.query(`DROP DATABASE IF EXISTS ${DB}`);
    }
  });
});

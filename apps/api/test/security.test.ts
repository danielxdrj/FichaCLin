import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { dbRoleProblems } from '../src/db/pool.js';
import { resetRateLimits } from '../src/services/rate-limit.js';
import { setMailer, type MailMessage } from '../src/services/mailer.js';
import { csv } from '../src/routes/export.js';
import { open, seal } from '../src/services/secret-box.js';
import { currentTotp } from '../src/services/totp.js';
import { DEV_PASSWORD } from '../src/db/seed.js';
import { APP_URL, harness, OWNER_URL, type Session } from './helpers.js';

/**
 * Bateria da auditoria de 28/11/2026: acesso cruzado entre consultórios, RLS em todas as tabelas,
 * cadeia de auditoria sob concorrência, rate limit e bloqueio, exportação, 2FA, senha e convites.
 */
let app: FastifyInstance;
let owner: pg.Client;
let clinicA: string;
let clinicB: string;
const h = harness(() => app, () => owner);

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  const c = await owner.query('SELECT id, name FROM clinics');
  clinicA = c.rows.find((r) => r.name.startsWith('Clínica'))!.id;
  clinicB = c.rows.find((r) => r.name.startsWith('Odonto'))!.id;
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

describe('Papel do banco da API (REQ-26)', () => {
  it('a API usa um papel sem superusuário, sem BYPASSRLS e que não é dono de tabelas', async () => {
    const appDb = new pg.Client({ connectionString: APP_URL });
    await appDb.connect();
    try {
      expect(await dbRoleProblems(appDb)).toEqual([]);
    } finally {
      await appDb.end();
    }
    // O papel dono seria recusado pela checagem de subida.
    expect((await dbRoleProblems(owner)).length).toBeGreaterThan(0);
  });
});

describe('Rate limit e bloqueio por tentativas (REQ-25)', () => {
  it('login: limite por conta responde 429 com Retry-After', async () => {
    process.env.RATE_LIMIT_SCALE = '1';
    resetRateLimits();
    try {
      const attempt = () => h.anon('POST', '/api/auth/login', { email: 'ninguem@dev.fichaclin.test', password: 'qualquer-coisa-1' });
      for (let i = 0; i < 15; i++) expect((await attempt()).status).toBe(401);
      const blocked = await attempt();
      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      process.env.RATE_LIMIT_SCALE = '1000';
      resetRateLimits();
    }
  });

  it('tentativas simultâneas não furam o limite de 5 (contagem atômica)', async () => {
    const helena = await h.loginDev('helena', clinicA);
    await h.inviteAndRegister(helena, { email: 'paralelo@dev.fichaclin.test', name: 'Usuária Paralela', role: 'reception', password: 'senha-teste-123' });
    const wrong = () => h.anon('POST', '/api/auth/login', { email: 'paralelo@dev.fichaclin.test', password: 'senha-errada-99' });
    const results = await Promise.all(Array.from({ length: 8 }, wrong));
    expect(results.every((r) => r.status === 401 || r.status === 423)).toBe(true);
    // Mesmo com a senha certa, a conta está bloqueada.
    const right = await h.anon('POST', '/api/auth/login', { email: 'paralelo@dev.fichaclin.test', password: 'senha-teste-123' });
    expect(right.status).toBe(423);
    const u = (await owner.query("SELECT locked_until > now() AS locked FROM users WHERE email = 'paralelo@dev.fichaclin.test'")).rows[0];
    expect(u.locked).toBe(true);
    const events = (await owner.query(
      "SELECT event FROM security_events e JOIN users u ON u.id = e.user_id WHERE u.email = 'paralelo@dev.fichaclin.test'",
    )).rows.map((r) => r.event);
    expect(events).toContain('login.locked');
  });
});

describe('Lembrar meu acesso (tela de entrada)', () => {
  const cookieOf = (r: { headers: Record<string, unknown> }) =>
    ([] as string[]).concat((r.headers['set-cookie'] as string | string[]) ?? []).find((c) => c.startsWith('fc_session=')) ?? '';

  it('marcado (ou omitido): cookie com validade; desmarcado: cookie some ao fechar o navegador', async () => {
    const login = (remember?: boolean) => h.anon('POST', '/api/auth/login', {
      email: 'camila.souza@dev.fichaclin.test', password: DEV_PASSWORD, ...(remember === undefined ? {} : { remember }),
    });
    const kept = await login(true);
    expect(kept.status).toBe(200);
    expect(cookieOf(kept)).toMatch(/Expires=/i);
    const legacy = await login();
    expect(cookieOf(legacy)).toMatch(/Expires=/i);
    const browserOnly = await login(false);
    expect(browserOnly.status).toBe(200);
    expect(cookieOf(browserOnly)).not.toMatch(/Expires=|Max-Age=/i);
    expect(cookieOf(browserOnly)).toMatch(/HttpOnly/i);
  });
});

describe('Acesso cruzado entre consultórios (REQ-26)', () => {
  let other: Session;
  let ids: { patient: string; entry: string; event: string; ticket: string; grant: string; membership: string; invitation: string };

  beforeAll(async () => {
    // Dados do consultório A, criados por quem é de A.
    const helena = await h.loginDev('helena', clinicA);
    const patient = (await owner.query("SELECT id FROM patients WHERE full_name = 'Mariana Costa Ribeiro'")).rows[0].id;
    const entry = (await owner.query('SELECT id FROM clinical_entries WHERE patient_id = $1 LIMIT 1', [patient])).rows[0].id;
    const startsAt = new Date(Date.now() + 40 * 86400000).toISOString();
    const endsAt = new Date(Date.now() + 40 * 86400000 + 1800000).toISOString();
    const event = (await helena.call('POST', '/api/agenda', { kind: 'lembrete', title: 'Evento de A', startsAt, endsAt })).body.id;
    // Chamado aberto pela recepção (outro teste confere quem abriu chamados em A).
    const camila = await h.loginDev('camila', clinicA);
    const ticket = (await camila.call('POST', '/api/support/tickets', { category: 'duvida', subject: 'Chamado de A', description: 'Descrição do chamado de A.' })).body.id;
    const grant = (await helena.call('POST', '/api/support/grants', { reason: 'Acesso para teste de A', hours: 1 })).body.id;
    const membership = (await owner.query(
      "SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = $1 AND u.email = 'camila.souza@dev.fichaclin.test'",
      [clinicA],
    )).rows[0].id;
    const invitation = (await helena.call('POST', '/api/invitations', { email: 'convidado.a@dev.fichaclin.test', role: 'reception' })).body.id;
    ids = { patient, entry, event, ticket, grant, membership, invitation };
    // Dono de OUTRO consultório (cadastro próprio, sem vínculo com A).
    other = (await h.signup('outro.dono@dev.fichaclin.test', 'Consultório Vizinho')).session;
  });

  it('nenhuma rota de A responde a quem é de outro consultório', async () => {
    const { patient, entry, event, ticket, grant, membership, invitation } = ids;
    const attempts: [Parameters<Session['call']>[0], string, unknown?][] = [
      ['GET', `/api/patients/${patient}`],
      ['GET', `/api/patients/${patient}/entries`],
      ['GET', `/api/patients/${patient}/odontogram`],
      ['GET', `/api/patients/${patient}/anamnesis`],
      ['GET', `/api/patients/${patient}/export`],
      ['PUT', `/api/patients/${patient}`, { fullName: 'Alterado Indevidamente', birthDate: '1990-01-01', phone: '(11) 90000-0000' }],
      ['POST', `/api/patients/${patient}/consents`, { purpose: 'marketing', granted: true }],
      ['POST', `/api/patients/${patient}/inactivate`],
      ['POST', `/api/patients/${patient}/entries`, { kind: 'evolution', content: { title: 'Invasão', text: 'Não deveria gravar' } }],
      ['PUT', `/api/entries/${entry}`, { content: { title: 'x', text: 'y' } }],
      ['POST', `/api/entries/${entry}/sign`],
      ['POST', `/api/entries/${entry}/addendum`, { text: 'Adendo indevido' }],
      ['GET', `/api/entries/${entry}/verify`],
      ['PATCH', `/api/agenda/${event}`, { status: 'cancelado' }],
      ['GET', `/api/support/tickets/${ticket}`],
      ['POST', `/api/support/tickets/${ticket}/comments`, { body: 'Comentário indevido' }],
      ['POST', `/api/support/grants/${grant}/revoke`],
      ['PATCH', `/api/memberships/${membership}`, { active: false }],
      ['POST', `/api/invitations/${invitation}/revoke`],
    ];
    for (const [method, url, body] of attempts) {
      const r = await other.call(method, url, body);
      expect([403, 404], `${method} ${url} respondeu ${r.status}`).toContain(r.status);
    }
    // A auditoria do outro consultório não mostra nada de A, e não dá para entrar em A.
    expect((await other.call('GET', `/api/audit?patientId=${patient}`)).body.events).toEqual([]);
    expect((await other.call('POST', '/api/auth/select-clinic', { clinicId: clinicA })).status).toBe(403);
    expect((await other.call('GET', '/api/patients?status=all')).body.patients).toEqual([]);
    // Nada mudou em A.
    const p = (await owner.query('SELECT full_name, active FROM patients WHERE id = $1', [patient])).rows[0];
    expect(p).toEqual({ full_name: 'Mariana Costa Ribeiro', active: true });
    expect((await owner.query("SELECT count(*)::int AS n FROM clinical_entries WHERE content->>'title' = 'Invasão'")).rows[0].n).toBe(0);
    expect((await owner.query('SELECT active FROM memberships WHERE id = $1', [membership])).rows[0].active).toBe(true);
  });

  it('o mesmo usuário em dois consultórios só enxerga o consultório da sessão', async () => {
    // Helena atende em A e em B. Na sessão de A, o vínculo dela em B não pode ser alterado.
    const helenaA = await h.loginDev('helena', clinicA);
    const hb = (await owner.query(
      "SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.clinic_id = $1 AND u.email = 'helena.prado@dev.fichaclin.test'",
      [clinicB],
    )).rows[0].id;
    expect((await helenaA.call('PATCH', `/api/memberships/${hb}`, { role: 'reception' })).status).toBe(404);
    const patientB = (await owner.query('SELECT id FROM patients WHERE clinic_id = $1 LIMIT 1', [clinicB])).rows[0].id;
    expect((await helenaA.call('GET', `/api/patients/${patientB}/entries`)).status).toBe(404);
  });
});

describe('RLS no banco: todas as tabelas de consultório (REQ-26)', () => {
  const TABLES = [
    'patients', 'patient_consents', 'anamnesis_templates', 'anamnesis_responses', 'clinical_entries', 'audit_log',
    'support_tickets', 'support_ticket_events', 'support_grants', 'agenda_events', 'clinic_invitations', 'clinic_branding', 'memberships',
  ];

  async function asApp<T>(clinicId: string | null, fn: (db: pg.Client) => Promise<T>): Promise<T> {
    const db = new pg.Client({ connectionString: APP_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.clinic_id', $1, true)", [clinicId ?? '']);
      return await fn(db);
    } finally {
      await db.query('ROLLBACK').catch(() => {});
      await db.end();
    }
  }

  it('no contexto de A, nenhuma linha de outro consultório é visível', async () => {
    await asApp(clinicA, async (db) => {
      for (const t of TABLES) {
        const r = await db.query(`SELECT count(*)::int AS n FROM ${t} WHERE clinic_id <> $1`, [clinicA]);
        expect(r.rows[0].n, t).toBe(0);
      }
      const clinics = await db.query('SELECT id FROM clinics');
      expect(clinics.rows.map((r) => r.id)).toEqual([clinicA]);
    });
  });

  it('sem consultório no contexto, nada é visível', async () => {
    await asApp(null, async (db) => {
      for (const t of TABLES) expect((await db.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
    });
  });

  it('não é possível gravar em outro consultório', async () => {
    await asApp(clinicA, async (db) => {
      const u = (await db.query('SELECT id FROM users LIMIT 1')).rows[0].id;
      await expect(
        db.query(
          `INSERT INTO agenda_events (clinic_id, kind, title, starts_at, ends_at, created_by)
           VALUES ($1, 'lembrete', 'x', now(), now() + interval '1 hour', $2)`,
          [clinicB, u],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  it('o papel da aplicação não altera situação, plano, teste nem responsável da conta', async () => {
    await asApp(clinicA, async (db) => {
      await expect(db.query("UPDATE accounts SET billing_status = 'active' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)", [clinicA])).rejects.toThrow(/permission denied/);
    });
    await asApp(clinicA, async (db) => {
      await expect(db.query("UPDATE accounts SET trial_ends_at = now() + interval '10 years' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)", [clinicA])).rejects.toThrow(/permission denied/);
    });
    await asApp(clinicA, async (db) => {
      await expect(db.query(`UPDATE accounts SET plan = 'max' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)`, [clinicA])).rejects.toThrow(/permission denied/);
    });
    await asApp(clinicA, async (db) => {
      await expect(db.query('UPDATE accounts SET owner_user_id = owner_user_id WHERE id = (SELECT account_id FROM clinics WHERE id = $1)', [clinicA])).rejects.toThrow(/permission denied/);
    });
    // Um consultório não muda de conta pelo papel da aplicação.
    await asApp(clinicA, async (db) => {
      await expect(db.query('UPDATE clinics SET account_id = account_id WHERE id = $1', [clinicA])).rejects.toThrow(/permission denied/);
    });
    await asApp(clinicA, async (db) => {
      const r = await db.query('UPDATE clinics SET phone = phone WHERE id = $1', [clinicA]);
      expect(r.rowCount).toBe(1);
    });
  });

  it('TRUNCATE é bloqueado nas tabelas de guarda obrigatória, até para o dono', async () => {
    await expect(owner.query('TRUNCATE audit_log')).rejects.toThrow(/TRUNCATE proibido/);
    await expect(owner.query('TRUNCATE clinical_entries CASCADE')).rejects.toThrow(/TRUNCATE proibido/);
  });
});

describe('Cadeia de auditoria sob concorrência (REQ-07)', () => {
  it('gravações simultâneas no mesmo consultório mantêm a cadeia íntegra', async () => {
    const clients = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const c = new pg.Client({ connectionString: APP_URL });
        await c.connect();
        return c;
      }),
    );
    try {
      await Promise.all(
        clients.map(async (c, i) => {
          await c.query('BEGIN');
          await c.query("SELECT set_config('app.clinic_id', $1, true)", [clinicA]);
          for (let k = 0; k < 3; k++) {
            await c.query(
              "INSERT INTO audit_log (clinic_id, user_id, action, entity, metadata) VALUES ($1, NULL, 'teste.concorrencia', 'teste', $2)",
              [clinicA, { i, k }],
            );
            await new Promise((r) => setTimeout(r, Math.random() * 15));
          }
          await c.query('COMMIT');
        }),
      );
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
    const broken = (await owner.query('SELECT verify_audit_chain($1) AS b', [clinicA])).rows[0].b;
    expect(broken).toBeNull();
    // Sem bifurcação: nenhum elo anterior aparece duas vezes.
    const dup = (await owner.query(
      'SELECT count(*)::int AS n FROM (SELECT prev_hash FROM audit_log WHERE clinic_id = $1 AND prev_hash IS NOT NULL GROUP BY prev_hash HAVING count(*) > 1) x',
      [clinicA],
    )).rows[0].n;
    expect(dup).toBe(0);
  });
});

describe('Exportação (REQ-06)', () => {
  it('exige também acesso clínico: recepção com permissão de exportar não leva prontuário', async () => {
    const helena = await h.loginDev('helena', clinicA);
    const camila = (await helena.call('GET', '/api/users')).body.users.find((u: any) => u.email === 'camila.souza@dev.fichaclin.test');
    await helena.call('PATCH', `/api/memberships/${camila.membershipId}`, { permissions: ['patients:read', 'patients:write', 'export'] });
    try {
      const recep = await h.loginDev('camila', clinicA);
      const patient = (await owner.query("SELECT id FROM patients WHERE full_name = 'Mariana Costa Ribeiro'")).rows[0].id;
      expect((await recep.call('GET', `/api/patients/${patient}/export`)).status).toBe(403);
      expect((await recep.call('GET', '/api/patients/export-all')).status).toBe(403);
    } finally {
      await helena.call('PATCH', `/api/memberships/${camila.membershipId}`, { permissions: null });
    }
  });

  it('CSV neutraliza fórmulas do Excel', () => {
    const out = csv([['=HYPERLINK("http://x")', '+55 11 90000-0000', '-1', '@SUM(A1)', 'Maria; Silva', 'normal']]);
    expect(out).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(out).toContain("'+55 11 90000-0000");
    expect(out).toContain("'-1");
    expect(out).toContain("'@SUM(A1)");
    expect(out).toContain('"Maria; Silva"');
    expect(out.endsWith(';normal')).toBe(true);
  });
});

describe('2FA: segredo cifrado e códigos de recuperação (REQ-24)', () => {
  it('cifra com o id do usuário como dado autenticado; texto claro antigo continua legível', () => {
    const sealed = seal('JBSWY3DPEHPK3PXP', 'usuario-1');
    expect(sealed).toMatch(/^v1:teste1:/);
    expect(open(sealed, 'usuario-1')).toBe('JBSWY3DPEHPK3PXP');
    expect(() => open(sealed, 'usuario-2')).toThrow();
    expect(open('JBSWY3DPEHPK3PXP', 'qualquer')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('código de recuperação entra uma única vez', async () => {
    const helena = await h.loginDev('helena', clinicA);
    const { session } = await h.inviteAndRegister(helena, {
      email: 'recupera@dev.fichaclin.test', name: 'Dra. Recupera', role: 'dentist', cro: 'CRO-SP 00077', password: 'senha-teste-123',
    });
    const setup = (await session.call('POST', '/api/auth/2fa/setup')).body;
    const codes: string[] = (await session.call('POST', '/api/auth/2fa/verify', { code: currentTotp(setup.secret) })).body.recoveryCodes;
    expect(codes).toHaveLength(10);
    // Novo login (celular "perdido"): entra com um código de recuperação.
    const login = await h.anon('POST', '/api/auth/login', { email: 'recupera@dev.fichaclin.test', password: 'senha-teste-123' });
    const s = h.session(String(login.headers['set-cookie']).split(';')[0]);
    expect((await s.call('GET', '/api/patients')).body.code).toBe('MFA_REQUIRED');
    const used = await s.call('POST', '/api/auth/2fa/recover', { code: codes[0].toLowerCase() });
    expect(used.status).toBe(200);
    expect(used.body.remaining).toBe(9);
    expect((await s.call('GET', '/api/auth/me')).body.mfa.verified).toBe(true);
    // O mesmo código não vale de novo.
    const again = await h.anon('POST', '/api/auth/login', { email: 'recupera@dev.fichaclin.test', password: 'senha-teste-123' });
    const s2 = h.session(String(again.headers['set-cookie']).split(';')[0]);
    expect((await s2.call('POST', '/api/auth/2fa/recover', { code: codes[0] })).status).toBe(401);
  });
});

describe('Senha: troca e recuperação', () => {
  it('troca exige a senha atual e encerra as outras sessões', async () => {
    const { session: first, password } = await h.signup('troca.senha@dev.fichaclin.test', 'Consultório Troca');
    const second = await h.loginWith('troca.senha@dev.fichaclin.test', password);
    expect((await first.call('POST', '/api/account/password', { currentPassword: 'errada-123456', newPassword: 'nova-senha-456' })).status).toBe(401);
    expect((await first.call('POST', '/api/account/password', { currentPassword: password, newPassword: password })).status).toBe(400);
    const ok = await first.call('POST', '/api/account/password', { currentPassword: password, newPassword: 'nova-senha-456' });
    expect(ok.status).toBe(200);
    expect(ok.body.otherSessionsClosed).toBeGreaterThanOrEqual(1);
    expect((await second.call('GET', '/api/auth/me')).status).toBe(401);
    expect((await first.call('GET', '/api/auth/me')).status).toBe(200);
    expect((await h.anon('POST', '/api/auth/login', { email: 'troca.senha@dev.fichaclin.test', password: 'nova-senha-456' })).status).toBe(200);
  });

  it('sem provedor de e-mail, a recuperação diz que está indisponível (nada é simulado)', async () => {
    setMailer(null);
    expect((await h.anon('GET', '/api/auth/password/options')).body).toEqual({ emailRecovery: false });
    const r = await h.anon('POST', '/api/auth/password/forgot', { email: 'troca.senha@dev.fichaclin.test' });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('EMAIL_UNAVAILABLE');
  });

  it('com provedor: mesma resposta para qualquer e-mail; link de uso único encerra as sessões', async () => {
    const sent: MailMessage[] = [];
    setMailer({ send: async (m) => void sent.push(m) });
    try {
      const { session, password } = await h.signup('esqueci@dev.fichaclin.test', 'Consultório Esqueci');
      const unknown = await h.anon('POST', '/api/auth/password/forgot', { email: 'nao.existe@dev.fichaclin.test' });
      const known = await h.anon('POST', '/api/auth/password/forgot', { email: 'esqueci@dev.fichaclin.test' });
      expect(unknown.status).toBe(200);
      expect(known.status).toBe(200);
      expect(unknown.body).toEqual(known.body);
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe('esqueci@dev.fichaclin.test');
      const token = /token=([A-Za-z0-9_-]+)/.exec(sent[0].text)![1];
      expect((await h.anon('POST', '/api/auth/password/reset', { token, password: 'curta' })).status).toBe(400);
      expect((await h.anon('POST', '/api/auth/password/reset', { token, password: 'senha-redefinida-1' })).status).toBe(200);
      expect((await h.anon('POST', '/api/auth/password/reset', { token, password: 'outra-senha-22' })).status).toBe(400);
      expect((await session.call('GET', '/api/auth/me')).status).toBe(401);
      expect((await h.anon('POST', '/api/auth/login', { email: 'esqueci@dev.fichaclin.test', password })).status).toBe(401);
      expect((await h.anon('POST', '/api/auth/login', { email: 'esqueci@dev.fichaclin.test', password: 'senha-redefinida-1' })).status).toBe(200);
      // Link vencido não vale.
      await h.anon('POST', '/api/auth/password/forgot', { email: 'esqueci@dev.fichaclin.test' });
      const t2 = /token=([A-Za-z0-9_-]+)/.exec(sent[1].text)![1];
      await owner.query("UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE used_at IS NULL");
      expect((await h.anon('POST', '/api/auth/password/reset', { token: t2, password: 'senha-redefinida-2' })).status).toBe(400);
    } finally {
      setMailer(null);
    }
  });
});

describe('Convites (o dono não define senha de ninguém)', () => {
  it('conta nova: o convidado cria a própria senha; o link vale uma vez', async () => {
    const helena = await h.loginDev('helena', clinicA);
    const inv = await helena.call('POST', '/api/invitations', { email: 'nova.recepcao@dev.fichaclin.test', role: 'reception', name: 'Nova Recepção' });
    expect(inv.status).toBe(201);
    // Token no fragmento (#): o navegador não o envia ao servidor, então não vai para log de proxy.
    expect(inv.body.link).toMatch(/\/convite#[A-Za-z0-9_-]{40,}$/);
    const token = String(inv.body.link).split('/convite#')[1];
    const info = await h.anon('POST', '/api/invitations/lookup', { token });
    expect(info.body).toMatchObject({ clinicName: 'Clínica Sorriso Prado', role: 'reception', status: 'pendente' });
    // A consulta não revela se o e-mail já tem conta.
    expect(info.body).not.toHaveProperty('accountExists');
    // O banco guarda só o hash do token.
    expect((await owner.query('SELECT count(*)::int AS n FROM clinic_invitations WHERE token_hash = $1', [token])).rows[0].n).toBe(0);
    const reg = await h.anon('POST', '/api/invitations/register', { token, name: 'Nova Recepção', password: 'senha-teste-123', acceptTerms: true });
    expect(reg.status).toBe(201);
    const again = await h.anon('POST', '/api/invitations/register', { token, name: 'Outra Pessoa', password: 'senha-teste-123', acceptTerms: true });
    expect(again.status).toBe(410);
    const users = (await helena.call('GET', '/api/users')).body.users;
    expect(users.find((u: any) => u.email === 'nova.recepcao@dev.fichaclin.test')).toMatchObject({ role: 'reception', active: true });
  });

  it('conta existente: só a própria pessoa aceita, entrando com a sua senha', async () => {
    const { session: viz } = await h.signup('vizinho.dono@dev.fichaclin.test', 'Consultório Convite');
    const inv = await viz.call('POST', '/api/invitations', { email: 'rafael.lima@dev.fichaclin.test', role: 'dentist', cro: 'CRO-SP 00002' });
    const token = String(inv.body.link).split('/convite#')[1];
    expect((await h.anon('POST', '/api/invitations/lookup', { token })).body).not.toHaveProperty('accountExists');
    // Outra conta não aceita convite que não é dela.
    const camila = await h.loginDev('camila', null);
    expect((await camila.call('POST', '/api/invitations/accept', { token })).status).toBe(403);
    // Ninguém cria conta nova com o e-mail de quem já tem conta.
    expect((await h.anon('POST', '/api/invitations/register', { token, name: 'Impostor', password: 'senha-teste-123', cro: 'X', acceptTerms: true })).status).toBe(409);
    const rafael = await h.loginDev('rafael', null);
    const ok = await rafael.call('POST', '/api/invitations/accept', { token });
    expect(ok.status).toBe(200);
    expect((await rafael.call('GET', '/api/auth/me')).body.current.role).toBe('dentist');
  });

  it('resposta igual exista ou não a conta; recepção não convida; convite revogado não vale', async () => {
    const helena = await h.loginDev('helena', clinicA);
    const a = await helena.call('POST', '/api/invitations', { email: 'nao.tem.conta@dev.fichaclin.test', role: 'reception' });
    const b = await helena.call('POST', '/api/invitations', { email: 'outro.dono@dev.fichaclin.test', role: 'reception' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    const camila = await h.loginDev('camila', clinicA);
    expect((await camila.call('POST', '/api/invitations', { email: 'x@dev.fichaclin.test', role: 'reception' })).status).toBe(403);
    expect((await helena.call('POST', `/api/invitations/${a.body.id}/revoke`)).status).toBe(200);
    const token = String(a.body.link).split('/convite#')[1];
    expect((await h.anon('POST', '/api/invitations/register', { token, name: 'Tarde Demais', password: 'senha-teste-123', acceptTerms: true })).status).toBe(410);
  });

  it('consultório que exige 2FA: quem entra pelo convite precisa cadastrar o 2FA na hora', async () => {
    const { session: dono, clinicId } = await h.signup('exige.2fa@dev.fichaclin.test', 'Consultório Exige 2FA');
    await owner.query('UPDATE clinics SET require_mfa = true WHERE id = $1', [clinicId]);
    const inv = await dono.call('POST', '/api/invitations', { email: 'novo.com2fa@dev.fichaclin.test', role: 'reception' });
    const token = String(inv.body.link).split('/convite#')[1];
    const reg = await h.anon('POST', '/api/invitations/register', { token, name: 'Pessoa Nova', password: 'senha-teste-123', acceptTerms: true });
    expect(reg.status).toBe(201);
    expect(reg.body.mfaRequired).toBe(true);
    const s = h.session(String(reg.headers['set-cookie']).split(';')[0]);
    expect((await s.call('GET', '/api/patients')).body.code).toBe('MFA_REQUIRED');
    // Quem já tem conta (sem 2FA) e aceita: a sessão passa a exigir 2FA.
    const outro = await h.signup('ja.tem.conta@dev.fichaclin.test', 'Consultório Próprio');
    const inv2 = await dono.call('POST', '/api/invitations', { email: 'ja.tem.conta@dev.fichaclin.test', role: 'reception' });
    const ok = await outro.session.call('POST', '/api/invitations/accept', { token: String(inv2.body.link).split('/convite#')[1] });
    expect(ok.body.mfaRequired).toBe(true);
    expect((await outro.session.call('GET', '/api/patients')).body.code).toBe('MFA_REQUIRED');
  });

  it('convite de dentista aceito por conta sem CRO usa o CRO do convite', async () => {
    const { session: dono } = await h.signup('dono.cro@dev.fichaclin.test', 'Consultório CRO');
    // Conta já existente e sem CRO (contratou outra conta só para administrar, sem atender).
    const reg = await h.anon('POST', '/api/auth/signup', {
      name: 'Pessoa Sem CRO', email: 'sem.cro@dev.fichaclin.test', password: 'senha-teste-123', clinicName: 'Consultório Sem CRO', plan: 'simples', acceptTerms: true,
    });
    expect(reg.status).toBe(201);
    const sem = h.session(String(reg.headers['set-cookie']).split(';')[0]);
    const inv = await dono.call('POST', '/api/invitations', { email: 'sem.cro@dev.fichaclin.test', role: 'dentist', cro: 'CRO-SP 55555' });
    expect((await sem.call('POST', '/api/invitations/accept', { token: String(inv.body.link).split('/convite#')[1] })).status).toBe(200);
    expect((await owner.query("SELECT cro FROM users WHERE email = 'sem.cro@dev.fichaclin.test'")).rows[0].cro).toBe('CRO-SP 55555');
  });

  it('refazer o login não zera as tentativas erradas de código do 2FA', async () => {
    const { session } = await h.signup('bloqueio.2fa@dev.fichaclin.test', 'Consultório Bloqueio 2FA');
    const setup = (await session.call('POST', '/api/auth/2fa/setup')).body;
    await session.call('POST', '/api/auth/2fa/verify', { code: currentTotp(setup.secret) });
    let blocked = false;
    for (let round = 0; round < 3 && !blocked; round++) {
      const login = await h.anon('POST', '/api/auth/login', { email: 'bloqueio.2fa@dev.fichaclin.test', password: 'senha-teste-123' });
      if (login.status === 423) { blocked = true; break; }
      const s = h.session(String(login.headers['set-cookie']).split(';')[0]);
      for (let i = 0; i < 2; i++) {
        const r = await s.call('POST', '/api/auth/2fa/verify', { code: '000000' });
        if (r.status === 423) blocked = true;
      }
    }
    expect(blocked).toBe(true);
  });

  it('limite de usuários do plano (quando definido) é aplicado no backend', async () => {
    const { session, clinicId } = await h.signup('limite.dono@dev.fichaclin.test', 'Consultório Limite');
    await owner.query(`UPDATE accounts SET feature_overrides = '{"maxUsers": 1}' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)`, [clinicId]);
    const r = await session.call('POST', '/api/invitations', { email: 'mais.um@dev.fichaclin.test', role: 'reception' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('PLAN_LIMIT');
  });
});

import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool, getPool } from '../src/db/pool.js';
import { runSiteContactPurge } from '../src/services/jobs.js';
import { setMailer, type MailMessage } from '../src/services/mailer.js';
import { listSiteContacts, markSiteContactHandled } from '../src/services/site-contacts.js';
import { harness, OWNER_URL } from './helpers.js';

/** "Fale conosco" do site institucional: público, só de entrada para a aplicação e com prazo de guarda. */
let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);

const VALID = { name: 'Visitante Fictício', email: 'Visitante@Exemplo.test', phone: '(11) 90000-0000', message: 'Quero saber mais sobre o plano Max.' };
const stored = async (email: string) => (await owner.query('SELECT * FROM site_contacts WHERE email = $1 ORDER BY created_at', [email])).rows;

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
});

beforeEach(async () => {
  await owner.query('DELETE FROM site_contacts');
  setMailer(null);
  delete process.env.CONTACT_EMAIL;
});

afterAll(async () => {
  setMailer(null);
  delete process.env.CONTACT_EMAIL;
  await app.close();
  await owner.end();
  await closePool();
});

describe('Fale conosco do site', () => {
  it('grava a mensagem sem pedir sessão; o e-mail fica em minúsculas e o telefone é opcional', async () => {
    const r = await h.anon('POST', '/api/site/contact', VALID);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toEqual({ ok: true });
    const semTelefone = await h.anon('POST', '/api/site/contact', { name: 'Outra Pessoa', email: 'outra@exemplo.test', phone: '', message: 'Vocês atendem clínicas com duas unidades?' });
    expect(semTelefone.status).toBe(201);

    const [row] = await stored('visitante@exemplo.test');
    expect(row).toMatchObject({ name: 'Visitante Fictício', phone: '(11) 90000-0000', message: VALID.message, handled_at: null });
    expect((await stored('outra@exemplo.test'))[0].phone).toBeNull();
  });

  it('recusa dados incompletos ou fora do formato, com a mensagem do campo', async () => {
    const casos: [Record<string, unknown>, string][] = [
      [{ ...VALID, name: 'A' }, 'Informe o seu nome'],
      [{ ...VALID, email: 'sem-arroba' }, 'Informe um e-mail válido'],
      [{ ...VALID, phone: 'ligue para mim' }, 'Informe o telefone com DDD'],
      [{ ...VALID, message: 'Oi' }, 'Escreva a mensagem (mínimo de 10 caracteres)'],
      [{ ...VALID, message: 'x'.repeat(4001) }, 'A mensagem pode ter até 4.000 caracteres'],
    ];
    for (const [body, message] of casos) {
      const r = await h.anon('POST', '/api/site/contact', body);
      expect(r.status).toBe(400);
      expect(r.body.message).toBe(message);
    }
    expect((await owner.query('SELECT count(*)::int AS n FROM site_contacts')).rows[0].n).toBe(0);
  });

  it('o campo-armadilha preenchido (robô) responde como sucesso, mas nada é gravado nem avisado', async () => {
    const sent: MailMessage[] = [];
    setMailer({ send: async (m) => { sent.push(m); } });
    process.env.CONTACT_EMAIL = 'contato@dev.fichaclin.test';
    const r = await h.anon('POST', '/api/site/contact', { ...VALID, website: 'http://spam.example' });
    expect(r.status).toBe(201);
    expect(await stored('visitante@exemplo.test')).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('avisa a equipe por e-mail só com provedor e CONTACT_EMAIL configurados; falha no envio não perde a mensagem', async () => {
    const sent: MailMessage[] = [];
    setMailer({ send: async (m) => { sent.push(m); } });
    await h.anon('POST', '/api/site/contact', VALID); // sem CONTACT_EMAIL
    expect(sent).toHaveLength(0);

    process.env.CONTACT_EMAIL = 'contato@dev.fichaclin.test';
    await h.anon('POST', '/api/site/contact', VALID);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('contato@dev.fichaclin.test');
    expect(sent[0].subject).toBe('Fale conosco do site: Visitante Fictício');
    expect(sent[0].text).toContain('visitante@exemplo.test');
    expect(sent[0].text).toContain(VALID.message);

    setMailer({ send: async () => { throw new Error('provedor fora do ar'); } });
    const r = await h.anon('POST', '/api/site/contact', VALID);
    expect(r.status).toBe(201);
    expect(await stored('visitante@exemplo.test')).toHaveLength(3);
  });

  it('o papel da aplicação só insere: não lê, não altera e não apaga as mensagens', async () => {
    await h.anon('POST', '/api/site/contact', VALID);
    const pool = getPool();
    await expect(pool.query('SELECT * FROM site_contacts')).rejects.toThrow(/permission denied/);
    await expect(pool.query("UPDATE site_contacts SET message = 'adulterada'")).rejects.toThrow(/permission denied/);
    await expect(pool.query('DELETE FROM site_contacts')).rejects.toThrow(/permission denied/);
    // nem consegue gravar uma mensagem já marcada como atendida
    await expect(pool.query("INSERT INTO site_contacts (name, email, message, handled_at) VALUES ('Nome', 'a@exemplo.test', 'mensagem qualquer', now())")).rejects.toThrow(/permission denied/);
    expect(await stored('visitante@exemplo.test')).toHaveLength(1);
  });

  it('a equipe lista as pendentes e marca como atendida (comando site:contacts)', async () => {
    await h.anon('POST', '/api/site/contact', VALID);
    await h.anon('POST', '/api/site/contact', { ...VALID, email: 'segunda@exemplo.test', message: 'Segunda mensagem de teste.' });
    const pendentes = await listSiteContacts(owner);
    expect(pendentes.map((c) => c.email)).toEqual(['visitante@exemplo.test', 'segunda@exemplo.test']);

    expect(await markSiteContactHandled(owner, pendentes[0].id)).toBe(true);
    expect(await markSiteContactHandled(owner, pendentes[0].id)).toBe(false); // já atendida
    expect((await listSiteContacts(owner)).map((c) => c.email)).toEqual(['segunda@exemplo.test']);
    expect(await listSiteContacts(owner, { all: true })).toHaveLength(2);
  });

  it('a rotina apaga o que passou do prazo de guarda (180 dias) e mantém o resto', async () => {
    await h.anon('POST', '/api/site/contact', VALID);
    await h.anon('POST', '/api/site/contact', { ...VALID, email: 'antiga@exemplo.test' });
    await owner.query("UPDATE site_contacts SET created_at = now() - interval '181 days' WHERE email = 'antiga@exemplo.test'");
    expect(await runSiteContactPurge()).toBe(1);
    expect(await stored('antiga@exemplo.test')).toHaveLength(0);
    expect(await stored('visitante@exemplo.test')).toHaveLength(1);
    // prazo curto demais é recusado pela função (proteção contra apagar tudo por engano)
    await expect(getPool().query('SELECT purge_site_contacts(1)')).rejects.toThrow(/Prazo de guarda inválido/);
  });
});

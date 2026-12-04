import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { sanitizeReading, type Reading } from '../src/services/radiograph-reading.js';
import { harness, OWNER_URL, PNG_1PX, type Session } from './helpers.js';

/**
 * Leitura de radiografia por IA. A IA NÃO é chamada nos testes: a leitura devolve um resultado fixo e conferimos
 * o que ela recebeu (só a imagem, a idade e a situação dos dentes), o plano, a chave do servidor e a revisão.
 */
const mocks = vi.hoisted(() => ({ readRadiograph: vi.fn() }));
vi.mock('../src/services/radiograph-reading.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/radiograph-reading.js')>()),
  readRadiograph: mocks.readRadiograph,
}));

const FINDING: Reading['dentes'][number] = {
  dente: '38', situacao: 'higido', faces: [], profundidade: [], erupcao: 'incluso', inclinacao: 45,
  lesao_periapical: false, confianca: 0.8, regiao: [0.8, 0.6, 0.9, 0.75], observacao: 'Mesioangular.',
};
const READING: Reading = {
  tipo: 'panoramica', qualidade: 'regular', resumo: 'Dentição permanente; 38 incluso.', limitacoes: [], divergencias: [], dentes: [FINDING],
};

let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);
let dono: Session;
let clinicId: string;

const lastAudit = async (action: string) =>
  (await owner.query('SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = $2 ORDER BY id DESC LIMIT 1', [clinicId, action])).rows[0]?.metadata;

async function patientWithXray(name: string) {
  const p = await dono.call('POST', '/api/patients', { fullName: name, birthDate: '1990-06-15', phone: '(11) 90000-6666' });
  expect(p.status).toBe(201);
  const up = await dono.call('POST', `/api/patients/${p.body.id}/attachments`, { dataUrl: `data:image/png;base64,${PNG_1PX}`, title: 'Panorâmica' });
  expect(up.status).toBe(201);
  return { patientId: p.body.id as string, attachmentId: up.body.id as string };
}
const readingUrl = (x: { patientId: string; attachmentId: string }) => `/api/patients/${x.patientId}/attachments/${x.attachmentId}/readings`;

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  ({ session: dono, clinicId } = await h.signup('leitura.ia@dev.fichaclin.test', 'Consultório Leitura IA'));
});

beforeEach(() => {
  mocks.readRadiograph.mockReset();
  mocks.readRadiograph.mockResolvedValue({ reading: READING, model: 'claude-opus-5-5' });
});

afterAll(async () => {
  delete process.env.AI_RADIOGRAPH_ENABLED;
  await app.close();
  await owner.end();
  await closePool();
});

describe('Leitura de radiografia por IA', () => {
  it('fica fora dos planos sem o recurso e desligada no servidor por padrão', async () => {
    const x = await patientWithXray('Paciente Sem Leitura');
    expect((await dono.call('GET', '/api/readings/status')).body).toEqual({ available: false, plan: false, server: false });
    const noPlan = await dono.call('POST', readingUrl(x));
    expect(noPlan.status).toBe(403);
    expect(noPlan.body.code).toBe('PLAN_FEATURE');

    await owner.query("UPDATE accounts SET plan = 'max' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)", [clinicId]);
    expect((await dono.call('GET', '/api/readings/status')).body).toEqual({ available: false, plan: true, server: false });
    const off = await dono.call('POST', readingUrl(x));
    expect(off.status).toBe(503);
    expect(off.body.code).toBe('AI_DISABLED');
    expect(mocks.readRadiograph).not.toHaveBeenCalled();
  });

  it('lê e guarda como sugestão pendente; para a IA vão só a imagem, a idade e a situação dos dentes', async () => {
    process.env.AI_RADIOGRAPH_ENABLED = 'true';
    expect((await dono.call('GET', '/api/readings/status')).body.available).toBe(true);
    const x = await patientWithXray('Paciente Com Leitura');
    const od = await dono.call('POST', `/api/patients/${x.patientId}/entries`, {
      kind: 'odontogram', content: { teeth: { '14': { status: 'restaurado', faces: ['O'], note: 'nota pessoal sobre a paciente' } } }, sign: true,
    });
    expect(od.status).toBe(201);

    const r = await dono.call('POST', readingUrl(x));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'pendente', model: 'claude-opus-5-5', attachmentId: x.attachmentId, findings: READING });
    const sent = mocks.readRadiograph.mock.calls[0][0];
    expect(sent.mime).toBe('image/png');
    expect(Buffer.isBuffer(sent.image)).toBe(true);
    expect(sent.ageYears).toBeGreaterThanOrEqual(36);
    expect(sent.teeth).toEqual({ '14': { status: 'restaurado', faces: ['O'] } });
    expect(JSON.stringify(sent)).not.toContain('Paciente Com Leitura');
    expect(await lastAudit('radiograph.read')).toEqual({ model: 'claude-opus-5-5', teeth: 1 });

    const list = await dono.call('GET', `/api/patients/${x.patientId}/readings`);
    expect(list.body.readings).toHaveLength(1);
    expect(await lastAudit('radiograph.reading.view')).toEqual({ count: 1 });
  });

  it('revisão: aplicada só com a versão assinada do odontograma do mesmo paciente, e uma vez só', async () => {
    const x = await patientWithXray('Paciente Revisão');
    const reading = (await dono.call('POST', readingUrl(x))).body.id as string;
    expect((await dono.call('POST', `/api/readings/${reading}/review`, { status: 'aplicada', entryId: randomUUID() })).status).toBe(400);
    const entry = await dono.call('POST', `/api/patients/${x.patientId}/entries`, {
      kind: 'odontogram', content: { teeth: { '38': { status: 'higido', faces: [], eruption: 'incluso', tilt: 45 } } }, sign: true,
    });
    expect((await dono.call('POST', `/api/readings/${reading}/review`, { status: 'aplicada', entryId: entry.body.id })).status).toBe(200);
    expect(await lastAudit('radiograph.review')).toEqual({ status: 'aplicada' });
    expect((await dono.call('POST', `/api/readings/${reading}/review`, { status: 'descartada' })).status).toBe(409);
    const saved = (await owner.query('SELECT status, applied_entry_id FROM radiograph_readings WHERE id = $1', [reading])).rows[0];
    expect(saved).toEqual({ status: 'aplicada', applied_entry_id: entry.body.id });
    await expect(owner.query('DELETE FROM radiograph_readings WHERE id = $1', [reading])).rejects.toThrow();
  });

  it('falha do serviço de IA vira mensagem clara e não grava nada', async () => {
    const x = await patientWithXray('Paciente Falha IA');
    const { HttpError } = await import('../src/http/errors.js');
    mocks.readRadiograph.mockRejectedValueOnce(new HttpError(503, 'AI_CREDENTIALS', 'Credenciais da Anthropic não configuradas no servidor.'));
    const r = await dono.call('POST', readingUrl(x));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('AI_CREDENTIALS');
    expect((await dono.call('GET', `/api/patients/${x.patientId}/readings`)).body.readings).toHaveLength(0);
  });

  it('recepção não pede nem vê leituras', async () => {
    const clinicA = (await owner.query("SELECT id FROM clinics WHERE name LIKE 'Clínica%'")).rows[0].id;
    const camila = await h.loginDev('camila', clinicA);
    const p = (await owner.query('SELECT id FROM patients WHERE clinic_id = $1 LIMIT 1', [clinicA])).rows[0].id;
    expect((await camila.call('GET', `/api/patients/${p}/readings`)).status).toBe(403);
    expect((await camila.call('POST', `/api/patients/${p}/attachments/${randomUUID()}/readings`)).status).toBe(403);
  });
});

describe('Resposta da IA', () => {
  it('fica só com dentes FDI válidos, um registro por dente e valores nos limites', () => {
    const out = sanitizeReading({
      ...READING,
      dentes: [
        { ...FINDING, dente: '58' },
        { ...FINDING, dente: '38', inclinacao: 140, confianca: 1.7, regiao: [0.9, 0.1, 0.2, 0.3] },
        { ...FINDING, dente: '38' },
        { ...FINDING, dente: '46', situacao: 'restaurado', faces: ['O', 'O', 'D'], profundidade: [{ face: 'O', nivel: 'polpa' }] },
        { ...FINDING, dente: '18', situacao: 'ausente', erupcao: 'incluso', inclinacao: 30, lesao_periapical: true },
      ],
    });
    expect(out.dentes.map((d) => d.dente)).toEqual(['38', '46', '18']);
    expect(out.dentes[0]).toMatchObject({ inclinacao: 90, confianca: 1, regiao: [] });
    expect(out.dentes[1]).toMatchObject({ faces: ['O', 'D'], profundidade: [] });
    expect(out.dentes[2]).toMatchObject({ erupcao: 'erupcionado', inclinacao: 0, lesao_periapical: false });
  });
});

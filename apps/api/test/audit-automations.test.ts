import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { closePool } from '../src/db/pool.js';
import { withTenant } from '../src/db/tenant.js';
import { entitlements } from '../src/domain/entitlements.js';
import { pendingAppointmentReminders, recordRun } from '../src/services/automations.js';
import { recordToHtml } from '../src/services/record-html.js';
import { harness, OWNER_URL, PNG_1PX, type Session } from './helpers.js';

/** Justificativa de cancelamento e detalhes na auditoria; planos e automações; radiografias na ficha; profundidade da cárie. */
let app: FastifyInstance;
let owner: pg.Client;
const h = harness(() => app, () => owner);
let dono: Session;
let clinicId: string;

const amanha = (hora: number) => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hora, 0, 0, 0);
  return d.toISOString();
};
const lastAudit = async (action: string) =>
  (await owner.query('SELECT metadata FROM audit_log WHERE clinic_id = $1 AND action = $2 ORDER BY id DESC LIMIT 1', [clinicId, action])).rows[0]?.metadata;

beforeAll(async () => {
  app = await buildApp();
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  ({ session: dono, clinicId } = await h.signup('auditoria.detalhe@dev.fichaclin.test', 'Consultório Detalhes'));
});

afterAll(async () => {
  await app.close();
  await owner.end();
  await closePool();
});

async function newPatient(name: string, extra: Record<string, unknown> = {}) {
  const r = await dono.call('POST', '/api/patients', { fullName: name, birthDate: '1980-02-02', phone: '(11) 90000-5555', ...extra });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

describe('Auditoria detalhada', () => {
  it('cancelamento grava a justificativa (opcional) e o compromisso na auditoria', async () => {
    const patientId = await newPatient('Paciente Cancelamento');
    const ev = await dono.call('POST', '/api/agenda', { kind: 'consulta', title: 'Avaliação', startsAt: amanha(9), endsAt: amanha(10), patientId });
    expect(ev.status).toBe(201);
    expect(await lastAudit('agenda.create')).toEqual({ kind: 'consulta', startsAt: amanha(9) });

    // Justificativa só vale para cancelamento.
    expect((await dono.call('PATCH', `/api/agenda/${ev.body.id}`, { status: 'confirmado', reason: { code: 'falta' } })).status).toBe(400);
    const cancel = await dono.call('PATCH', `/api/agenda/${ev.body.id}`, { status: 'cancelado', reason: { code: 'outro', text: 'Paciente viajou' } });
    expect(cancel.status).toBe(200);
    expect(await lastAudit('agenda.status')).toMatchObject({ from: 'agendado', to: 'cancelado', reason: 'outro', reasonText: 'Paciente viajou', kind: 'consulta' });
    expect(await lastAudit('agenda.status')).not.toHaveProperty('title');

    // Sem justificativa: nada de motivo gravado (a tela mostra "Sem justificativa").
    const ev2 = await dono.call('POST', '/api/agenda', { kind: 'consulta', title: 'Retorno', startsAt: amanha(11), endsAt: amanha(12), patientId });
    await dono.call('PATCH', `/api/agenda/${ev2.body.id}`, { status: 'cancelado' });
    expect(await lastAudit('agenda.status')).not.toHaveProperty('reason');
  });

  it('remarcação e alteração de cadastro gravam o que mudou (sem os valores pessoais)', async () => {
    const patientId = await newPatient('Paciente Alterado');
    const ev = await dono.call('POST', '/api/agenda', { kind: 'consulta', title: 'Limpeza', startsAt: amanha(14), endsAt: amanha(15), patientId });
    await dono.call('PATCH', `/api/agenda/${ev.body.id}`, { event: { kind: 'consulta', title: 'Limpeza', startsAt: amanha(16), endsAt: amanha(17), patientId } });
    const upd = await lastAudit('agenda.update');
    expect(upd.changed).toEqual(['horário']);
    expect(upd.newStartsAt).toBe(amanha(16));

    const put = await dono.call('PUT', `/api/patients/${patientId}`, {
      fullName: 'Paciente Alterado', birthDate: '1980-02-02', phone: '(11) 98888-1234', profession: 'Arquiteta', address: {},
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const meta = await lastAudit('patient.update');
    expect([...meta.changed].sort()).toEqual(['phone', 'profession']);
    expect(JSON.stringify(meta)).not.toContain('98888');
  });
});

describe('Planos e automações', () => {
  it('Master inclui automações; Tradicional (e o antigo "essencial") não', () => {
    expect(entitlements({ status: 'active', plan: 'max', overrides: {} }).features).toEqual(['branding', 'automations', 'ai_radiografia', 'model3d']);
    expect(entitlements({ status: 'active', plan: 'simples', overrides: {} }).features).toEqual(['branding']);
    expect(entitlements({ status: 'trial', plan: 'simples', overrides: {} }).features).toEqual(['branding']);
    // Nomes antigos deixaram de existir (a migração converte); plano ainda não escolhido não libera extras.
    expect(entitlements({ status: 'active', plan: 'master', overrides: {} }).features).toEqual([]);
    expect(entitlements({ status: 'trial', plan: null, overrides: {} }).features).toEqual([]);
  });

  it('fora do Master a tela informa e o backend bloqueia; no Master liga, audita e mostra o histórico', async () => {
    const off = await dono.call('GET', '/api/automations');
    expect(off.body.available).toBe(false);
    const blocked = await dono.call('PUT', '/api/automations/lembrete_consulta/email', { enabled: true });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PLAN_FEATURE');

    await owner.query("UPDATE accounts SET plan = 'max' WHERE id = (SELECT account_id FROM clinics WHERE id = $1)", [clinicId]);
    expect((await dono.call('PUT', '/api/automations/lembrete_consulta/email', { enabled: true })).status).toBe(200);
    expect((await dono.call('PUT', '/api/automations/lembrete_consulta/sms', { enabled: true })).status).toBe(400);
    expect(await lastAudit('automation.toggle')).toEqual({ automation: 'lembrete_consulta', channel: 'email', enabled: true });
    const on = (await dono.call('GET', '/api/automations')).body;
    expect(on.available).toBe(true);
    expect(on.items.find((i: any) => i.channel === 'email')).toMatchObject({ enabled: true, providerReady: false });
    expect(on.items.find((i: any) => i.channel === 'whatsapp')).toMatchObject({ enabled: false });

    // Só envia para quem autorizou lembretes; o histórico leva à consulta.
    const autorizou = await newPatient('Paciente Autorizou', { email: 'autorizou@exemplo.test' });
    const naoAutorizou = await newPatient('Paciente Não Autorizou', { email: 'nao@exemplo.test' });
    expect((await dono.call('POST', `/api/patients/${autorizou}/consents`, { purpose: 'marketing', granted: true })).status).toBe(200);
    const e1 = (await dono.call('POST', '/api/agenda', { kind: 'consulta', title: 'Lembrete A', startsAt: amanha(8), endsAt: amanha(9), patientId: autorizou })).body;
    await dono.call('POST', '/api/agenda', { kind: 'consulta', title: 'Lembrete B', startsAt: amanha(18), endsAt: amanha(19), patientId: naoAutorizou });
    const from = new Date(amanha(0));
    const to = new Date(new Date(from).getTime() + 24 * 3600_000);
    const pending = await withTenant({ clinicId }, (db) => pendingAppointmentReminders(db, 'email', from, to));
    expect(pending.map((p) => p.patientId)).toEqual([autorizou]);
    await withTenant({ clinicId }, (db) => recordRun(db, { clinicId, channel: 'email', eventId: e1.id, patientId: autorizou, recipient: 'autorizou@exemplo.test', status: 'enviado' }));
    expect(await withTenant({ clinicId }, (db) => pendingAppointmentReminders(db, 'email', from, to))).toEqual([]);
    const runs = (await dono.call('GET', '/api/automations/lembrete_consulta/email/runs')).body.runs;
    expect(runs[0]).toMatchObject({ status: 'enviado', patientName: 'Paciente Autorizou', eventId: e1.id, eventTitle: 'Lembrete A' });
    // O histórico não pode ser alterado nem apagado.
    await expect(owner.query('DELETE FROM automation_runs WHERE clinic_id = $1', [clinicId])).rejects.toThrow();
  });

  it('recepção não mexe nas automações', async () => {
    const camila = await h.loginDev('camila', (await owner.query("SELECT id FROM clinics WHERE name LIKE 'Clínica%'")).rows[0].id);
    expect((await camila.call('GET', '/api/automations')).status).toBe(403);
  });
});

describe('Radiografias na ficha', () => {
  it('envio, listagem e imagem exigem acesso clínico; retirar esconde sem apagar; tudo auditado', async () => {
    const patientId = await newPatient('Paciente Radiografia');
    const up = await dono.call('POST', `/api/patients/${patientId}/attachments`, {
      dataUrl: `data:image/png;base64,${PNG_1PX}`, title: 'Panorâmica', takenOn: '2026-11-20',
    });
    expect(up.status).toBe(201);
    expect((await dono.call('POST', `/api/patients/${patientId}/attachments`, { dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })).status).toBe(400);

    const list = (await dono.call('GET', `/api/patients/${patientId}/attachments`)).body.attachments;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Panorâmica', mime: 'image/png' });
    expect(await lastAudit('attachment.view')).toEqual({ count: 1 });
    const file = await app.inject({ method: 'GET', url: `/api/patients/${patientId}/attachments/${up.body.id}/file`, headers: { cookie: dono.cookie, 'x-fichaclin': '1' } });
    expect(file.statusCode).toBe(200);
    expect(file.headers['cache-control']).toContain('no-store');

    const remove = await dono.call('POST', `/api/patients/${patientId}/attachments/${up.body.id}/remove`, { reason: 'Imagem de outro paciente' });
    expect(remove.status).toBe(200);
    expect((await dono.call('GET', `/api/patients/${patientId}/attachments`)).body.attachments).toHaveLength(0);
    expect((await owner.query('SELECT removed_at IS NOT NULL AS removida FROM patient_attachments WHERE id = $1', [up.body.id])).rows[0].removida).toBe(true);
    await expect(owner.query('DELETE FROM patient_attachments WHERE id = $1', [up.body.id])).rejects.toThrow();
    expect(await lastAudit('attachment.remove')).toEqual({ reason: 'Imagem de outro paciente' });
  });

  it('recepção não vê radiografias', async () => {
    const clinicA = (await owner.query("SELECT id FROM clinics WHERE name LIKE 'Clínica%'")).rows[0].id;
    const camila = await h.loginDev('camila', clinicA);
    const p = (await owner.query('SELECT id FROM patients WHERE clinic_id = $1 LIMIT 1', [clinicA])).rows[0].id;
    expect((await camila.call('GET', `/api/patients/${p}/attachments`)).status).toBe(403);
  });
});

describe('Odontograma — profundidade da cárie e posição do dente', () => {
  it('guarda até onde a cárie chegou em cada face, assina e leva para a exportação', async () => {
    const patientId = await newPatient('Paciente Cárie Profunda');
    const teeth = { '36': { status: 'carie', faces: ['O', 'M'], depth: { O: 'dentina_profunda', M: 'esmalte' } } };
    const created = await dono.call('POST', `/api/patients/${patientId}/entries`, { kind: 'odontogram', content: { teeth }, sign: true });
    expect(created.status).toBe(201);
    expect(created.body.content.teeth['36']).toEqual(teeth['36']);
    expect((await dono.call('GET', `/api/entries/${created.body.id}/verify`)).body).toEqual({ signed: true, valid: true });
    expect((await dono.call('GET', `/api/patients/${patientId}/odontogram`)).body.entry.content.teeth['36'].depth).toEqual(teeth['36'].depth);

    const record = await dono.call('GET', `/api/patients/${patientId}/export`);
    expect(recordToHtml(record.body)).toContain('36: Cárie (O: dentina profunda, M: esmalte)');
  });

  it('recusa profundidade fora da cárie ou em face não marcada, e ignora profundidade vazia', async () => {
    const patientId = await newPatient('Paciente Profundidade Inválida');
    const post = (teeth: unknown) => dono.call('POST', `/api/patients/${patientId}/entries`, { kind: 'odontogram', content: { teeth } });
    expect((await post({ '46': { status: 'restaurado', faces: ['O'], depth: { O: 'esmalte' } } })).status).toBe(400);
    expect((await post({ '36': { status: 'carie', faces: ['O'], depth: { D: 'polpa' } } })).status).toBe(400);
    expect((await post({ '36': { status: 'carie', faces: ['O'], depth: { O: 'raiz' } } })).status).toBe(400);
    const empty = await post({ '36': { status: 'carie', faces: ['O'], depth: {} } });
    expect(empty.status).toBe(201);
    expect(empty.body.content.teeth['36']).toEqual({ status: 'carie', faces: ['O'] });
  });

  it('guarda a posição do dente (incluso, inclinação, lesão no ápice) e recusa posição em dente ausente', async () => {
    const patientId = await newPatient('Paciente Siso Incluso');
    const post = (teeth: unknown) => dono.call('POST', `/api/patients/${patientId}/entries`, { kind: 'odontogram', content: { teeth }, sign: true });
    const ok = await post({
      '38': { status: 'higido', faces: [], eruption: 'incluso', tilt: 45 },
      '46': { status: 'tratamento_canal', faces: [], periapical: true, tilt: 0 },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.content.teeth['38']).toEqual({ status: 'higido', faces: [], eruption: 'incluso', tilt: 45 });
    expect(ok.body.content.teeth['46']).toEqual({ status: 'tratamento_canal', faces: [], periapical: true });
    expect((await post({ '18': { status: 'ausente', faces: [], tilt: 10 } })).status).toBe(400);
    expect((await post({ '38': { status: 'higido', faces: [], tilt: 120 } })).status).toBe(400);
    const record = await dono.call('GET', `/api/patients/${patientId}/export`);
    expect(recordToHtml(record.body)).toContain('38: Hígido — incluso, inclinado 45° para mesial');
  });

  it('guarda a marcação de cárie pintada no Modelo 3D e recusa formato inválido', async () => {
    const patientId = await newPatient('Paciente Marcação 3D');
    const post = (teeth: unknown) => dono.call('POST', `/api/patients/${patientId}/entries`, { kind: 'odontogram', content: { teeth }, sign: true });
    const marks = { surface: [[0.12, 0.31, 0.2, 0.07], [0.15, 0.3, 0.21, 0.07]], md: [[0.05, 0.2, 0.04]], vl: [] };
    const ok = await post({ '36': { status: 'carie', faces: ['O'], marks } });
    expect(ok.status).toBe(201);
    expect(ok.body.content.teeth['36'].marks).toEqual({ surface: marks.surface, md: marks.md });
    expect((await dono.call('GET', `/api/entries/${ok.body.id}/verify`)).body.valid).toBe(true);
    const record = await dono.call('GET', `/api/patients/${patientId}/export`);
    expect(recordToHtml(record.body)).toContain('36: Cárie (O) — cárie marcada à mão no Modelo 3D');

    expect((await post({ '36': { status: 'carie', faces: ['O'], marks: { surface: [[0.1, 0.2, 0.3]] } } })).status).toBe(400);
    expect((await post({ '36': { status: 'carie', faces: ['O'], marks: { md: [[9, 0, 0.04]] } } })).status).toBe(400);
    expect((await post({ '36': { status: 'carie', faces: ['O'], marks: { outro: [] } } })).status).toBe(400);
    expect((await post({ '18': { status: 'ausente', faces: [], marks: { md: [[0, 0, 0.04]] } } })).status).toBe(400);
    const tooMany = Array.from({ length: 2001 }, (_, i) => [i / 1000, 0, 0.04]);
    expect((await post({ '36': { status: 'carie', faces: ['O'], marks: { vl: tooMany } } })).status).toBe(400);
  });
});

/**
 * Dados de DEMONSTRAÇÃO, todos FICTÍCIOS: complementam o seed de desenvolvimento com uma agenda viva
 * (semana atual, relativa à data de hoje), mais pacientes e um chamado de suporte, para apresentar o produto.
 * Nenhum nome, CPF ou contato pertence a pessoa real. Nunca rode em produção.
 *
 * Uso (depois de db:migrate e db:seed):  npm run db:seed:demo
 */
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { config, ownerConfig } from '../config.js';

const EXTRA_PATIENTS = [
  { fullName: 'Carla Menezes Duarte', birthDate: '1979-07-22', phone: '(11) 90000-0101', socialName: null },
  { fullName: 'Rodrigo Teixeira Lopes', birthDate: '1991-10-03', phone: '(11) 90000-0102', socialName: null },
  { fullName: 'Ana Luiza Barros', birthDate: '2009-04-17', phone: '(11) 90000-0103', socialName: null,
    guardian: { name: 'Marcos Barros (fictício)', cpf: '000.000.000-00', relationship: 'Pai', phone: '(11) 90000-0104' } },
  { fullName: 'Paulo Henrique Sato', birthDate: '1968-12-09', phone: '(11) 90000-0105', socialName: null },
  { fullName: 'Renata Alves Freitas', birthDate: '1987-01-28', phone: '(11) 90000-0106', socialName: 'Rê Freitas' },
];

/** Horários da semana atual (fuso de São Paulo, -03:00), relativos a hoje. */
function slot(dayOffset: number, hour: number, minutes = 0): Date {
  const now = new Date();
  const sp = new Date(now.getTime() - 3 * 3600_000); // "agora" em São Paulo, como UTC deslocado
  const d = new Date(Date.UTC(sp.getUTCFullYear(), sp.getUTCMonth(), sp.getUTCDate() + dayOffset, hour + 3, minutes));
  return d;
}

export async function seedDemo(ownerUrl = ownerConfig.databaseUrl): Promise<'seeded' | 'skipped'> {
  if (config.isProd && process.env.ALLOW_DEV_SEED !== '1') {
    throw new Error('Dados de demonstração bloqueados em produção.');
  }
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    const clinic = (await db.query<{ id: string }>("SELECT id FROM clinics WHERE name = 'Clínica Sorriso Prado'")).rows[0];
    if (!clinic) throw new Error('Rode primeiro o seed de desenvolvimento (npm run db:seed).');
    if ((await db.query('SELECT 1 FROM agenda_events WHERE clinic_id = $1 LIMIT 1', [clinic.id])).rowCount) return 'skipped';
    const user = async (email: string) => (await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0].id;
    const helena = await user('helena.prado@dev.fichaclin.test');
    const rafael = await user('rafael.lima@dev.fichaclin.test');
    const camila = await user('camila.souza@dev.fichaclin.test');

    await db.query('BEGIN');
    for (const p of EXTRA_PATIENTS) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO patients (clinic_id, full_name, social_name, birth_date, phone, address, guardian, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - make_interval(days => $9)) RETURNING id`,
        [clinic.id, p.fullName, p.socialName, p.birthDate, p.phone, { city: 'São Paulo', state: 'SP' },
         'guardian' in p ? p.guardian : null, camila, Math.floor(Math.random() * 20)],
      );
      const grantor = 'guardian' in p && p.guardian ? { n: p.guardian.name, r: 'responsavel' } : { n: p.fullName, r: 'paciente' };
      for (const purpose of ['marketing', 'image', 'research']) {
        await db.query(
          `INSERT INTO patient_consents (clinic_id, patient_id, purpose, granted, text_version, granted_by_name, granted_by_relation, collected_by)
           VALUES ($1,$2,$3,false,$4,$5,$6,$7)`,
          [clinic.id, rows[0].id, purpose, `${purpose}-v1`, grantor.n, grantor.r, camila],
        );
      }
    }
    const ids = Object.fromEntries(
      (await db.query<{ id: string; full_name: string }>('SELECT id, full_name FROM patients WHERE clinic_id = $1', [clinic.id])).rows.map(
        (r) => [r.full_name.split(' ')[0], r.id],
      ),
    );

    // [dia relativo, hora, minuto, duração (min), tipo, título, paciente, profissional, situação]
    const events: [number, number, number, number, string, string, string | null, string | null, string][] = [
      [-2, 9, 0, 45, 'consulta', 'Avaliação inicial', 'Carla', rafael, 'concluido'],
      [-2, 14, 0, 30, 'retorno', 'Retorno pós-restauração', 'Mariana', helena, 'concluido'],
      [-1, 10, 0, 60, 'consulta', 'Raspagem e profilaxia', 'Paulo', rafael, 'faltou'],
      [-1, 15, 30, 30, 'consulta', 'Ajuste de placa', 'Rodrigo', helena, 'concluido'],
      [0, 8, 30, 30, 'consulta', 'Consulta de rotina', 'João', rafael, 'concluido'],
      [0, 9, 30, 45, 'consulta', 'Restauração em resina', 'Fernanda', helena, 'confirmado'],
      [0, 10, 30, 30, 'retorno', 'Retorno ortodôntico', 'Ana', rafael, 'confirmado'],
      [0, 11, 30, 60, 'consulta', 'Avaliação de canal', 'Beatriz', helena, 'agendado'],
      [0, 14, 0, 30, 'consulta', 'Clareamento — sessão 1', 'Renata', rafael, 'agendado'],
      [0, 15, 0, 45, 'consulta', 'Extração do 38', 'Antônio', helena, 'agendado'],
      [0, 16, 30, 30, 'compromisso', 'Reunião com laboratório de prótese', null, helena, 'agendado'],
      [0, 17, 0, 15, 'lembrete', 'Conferir pedido de materiais', null, null, 'agendado'],
      [1, 9, 0, 30, 'consulta', 'Profilaxia', 'Lucas', rafael, 'confirmado'],
      [1, 10, 0, 60, 'consulta', 'Tratamento de canal — sessão 2', 'Beatriz', helena, 'agendado'],
      [1, 14, 30, 30, 'retorno', 'Retorno de avaliação', 'Carla', rafael, 'agendado'],
      [2, 8, 30, 45, 'consulta', 'Restauração 46', 'João', helena, 'agendado'],
      [2, 11, 0, 30, 'consulta', 'Avaliação estética', 'Rodrigo', rafael, 'cancelado'],
      [3, 9, 30, 30, 'consulta', 'Manutenção ortodôntica', 'Ana', rafael, 'agendado'],
      [3, 16, 0, 60, 'consulta', 'Clareamento — sessão 2', 'Renata', rafael, 'agendado'],
    ];
    for (const [d, hh, mm, dur, kind, title, patient, pro, status] of events) {
      const start = slot(d, hh, mm);
      await db.query(
        `INSERT INTO agenda_events (clinic_id, kind, title, starts_at, ends_at, patient_id, professional_id, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [clinic.id, kind, title, start, new Date(start.getTime() + dur * 60_000), patient ? ids[patient] : null, pro, status, camila],
      );
    }

    const ticket = await db.query<{ id: string }>(
      `INSERT INTO support_tickets (clinic_id, number, category, priority, subject, description, status, created_by)
       VALUES ($1, 1, 'sugestao', 'baixa', 'Lembrete automático de consulta por WhatsApp',
               'Seria ótimo enviar a confirmação da consulta pelo WhatsApp, com um clique (exemplo fictício de demonstração).',
               'em_analise', $2) RETURNING id`,
      [clinic.id, helena],
    );
    await db.query(
      `INSERT INTO support_ticket_events (clinic_id, ticket_id, kind, from_status, to_status, author_id)
       VALUES ($1, $2, 'status', 'aberta', 'em_analise', $3)`,
      [clinic.id, ticket.rows[0].id, helena],
    );
    await db.query('COMMIT');
    return 'seeded';
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  seedDemo()
    .then((r) => console.log(r === 'seeded' ? 'Dados de demonstração aplicados (fictícios).' : 'A agenda já tem compromissos; nada foi feito.'))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}

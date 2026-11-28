import type { PoolClient } from 'pg';

/**
 * Contrato do executor de automações (o envio em si será construído pela equipe do Fichaclin).
 *
 * Para cada consultório (dentro de withTenant, com app.clinic_id definido):
 * 1. `enabledChannels` diz quais canais o consultório ligou (Automações, plano Master).
 * 2. `pendingAppointmentReminders` lista as consultas no intervalo, só de pacientes ATIVOS com o consentimento
 *    "receber lembretes e novidades" (finalidade 'marketing') vigente e com contato para o canal, que ainda não
 *    receberam lembrete por aquele canal.
 * 3. Após cada tentativa, `recordRun` grava o histórico (enviado, falhou ou ignorado) — é o que a tela mostra.
 * Sem provedor configurado não se envia nada, e nada é registrado como "enviado".
 */
export type Channel = 'email' | 'whatsapp';

export async function enabledChannels(db: PoolClient): Promise<Channel[]> {
  const { rows } = await db.query<{ channel: Channel }>(
    "SELECT channel FROM clinic_automations WHERE automation = 'lembrete_consulta' AND enabled",
  );
  return rows.map((r) => r.channel);
}

export interface PendingReminder {
  eventId: string;
  patientId: string;
  patientName: string;
  startsAt: Date;
  title: string;
  recipient: string;
}

export async function pendingAppointmentReminders(db: PoolClient, channel: Channel, from: Date, to: Date): Promise<PendingReminder[]> {
  const contact = channel === 'email' ? 'p.email' : 'p.phone';
  const { rows } = await db.query<PendingReminder>(
    `SELECT e.id AS "eventId", p.id AS "patientId", coalesce(p.social_name, p.full_name) AS "patientName",
            e.starts_at AS "startsAt", e.title, ${contact} AS recipient
       FROM agenda_events e
       JOIN patients p ON p.id = e.patient_id AND p.active
      WHERE e.kind IN ('consulta', 'retorno') AND e.status IN ('agendado', 'confirmado')
        AND e.starts_at >= $1 AND e.starts_at < $2
        AND nullif(${contact}, '') IS NOT NULL
        AND (SELECT c.granted FROM patient_consents c WHERE c.patient_id = p.id AND c.purpose = 'marketing'
              ORDER BY c.created_at DESC LIMIT 1) IS TRUE
        AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.agenda_event_id = e.id AND r.channel = $3 AND r.status = 'enviado')
      ORDER BY e.starts_at`,
    [from, to, channel],
  );
  return rows;
}

export async function recordRun(
  db: PoolClient,
  run: { clinicId: string; channel: Channel; eventId: string | null; patientId: string | null; recipient: string; status: 'enviado' | 'falhou' | 'ignorado'; detail?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO automation_runs (clinic_id, automation, channel, agenda_event_id, patient_id, recipient, status, detail)
     VALUES ($1, 'lembrete_consulta', $2, $3, $4, $5, $6, $7)`,
    [run.clinicId, run.channel, run.eventId, run.patientId, run.recipient.slice(0, 254), run.status, run.detail?.slice(0, 500) ?? null],
  );
}

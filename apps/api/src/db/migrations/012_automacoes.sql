-- 012 — Automações (recurso do plano Master): lembrete de consulta por e-mail e por WhatsApp.
--
-- O consultório liga ou desliga cada canal de forma geral. O ENVIO é feito por um executor (a construir pela
-- equipe do Fichaclin), que deve: (1) só agir com o canal ligado, (2) só enviar a pacientes com o consentimento
-- "receber lembretes e novidades" vigente, e (3) gravar cada execução em automation_runs.
-- Nada aqui envia mensagem; sem provedor configurado, nada é enviado (nem simulado).
CREATE TABLE clinic_automations (
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  automation  text NOT NULL CHECK (automation IN ('lembrete_consulta')),
  channel     text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  enabled     boolean NOT NULL DEFAULT false,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, automation, channel)
);
ALTER TABLE clinic_automations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON clinic_automations
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
GRANT SELECT, INSERT, UPDATE ON clinic_automations TO fichaclin_app;

-- Histórico de execução: para quem foi, quando, por qual canal e de qual consulta. Só se acrescenta.
CREATE TABLE automation_runs (
  id               bigserial PRIMARY KEY,
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  automation       text NOT NULL CHECK (automation IN ('lembrete_consulta')),
  channel          text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  agenda_event_id  uuid REFERENCES agenda_events(id),
  patient_id       uuid REFERENCES patients(id),
  recipient        text NOT NULL CHECK (length(recipient) <= 254),
  status           text NOT NULL CHECK (status IN ('enviado', 'falhou', 'ignorado')),
  detail           text CHECK (length(detail) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_runs_list_idx ON automation_runs (clinic_id, automation, channel, id DESC);
ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON automation_runs
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
CREATE TRIGGER automation_runs_no_update BEFORE UPDATE ON automation_runs FOR EACH ROW EXECUTE FUNCTION prevent_update();
CREATE TRIGGER automation_runs_no_delete BEFORE DELETE ON automation_runs FOR EACH ROW EXECUTE FUNCTION prevent_delete();
GRANT SELECT, INSERT ON automation_runs TO fichaclin_app;
GRANT USAGE ON SEQUENCE automation_runs_id_seq TO fichaclin_app;

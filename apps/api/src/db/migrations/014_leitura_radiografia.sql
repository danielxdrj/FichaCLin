-- 014 — Leitura de radiografia por IA (sugestões para o dentista revisar).
--
-- A leitura é uma SUGESTÃO: nada entra no prontuário sem o dentista revisar e assinar uma nova versão do
-- odontograma. Fica guardada para rastreio (qual radiografia, qual modelo e versão das instruções, quem pediu, o
-- que foi aplicado e em qual versão), sob o RLS do consultório, e não é apagada.
CREATE TABLE radiograph_readings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  attachment_id    uuid NOT NULL REFERENCES patient_attachments(id),
  model            text NOT NULL CHECK (length(model) <= 80),
  prompt_version   text NOT NULL CHECK (length(prompt_version) <= 40),
  findings         jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'aplicada', 'descartada')),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  reviewed_by      uuid REFERENCES users(id),
  reviewed_at      timestamptz,
  applied_entry_id uuid REFERENCES clinical_entries(id)
);
CREATE INDEX radiograph_readings_list_idx ON radiograph_readings (clinic_id, patient_id, created_at DESC);
ALTER TABLE radiograph_readings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON radiograph_readings
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
CREATE TRIGGER readings_no_delete BEFORE DELETE ON radiograph_readings FOR EACH ROW EXECUTE FUNCTION prevent_delete();
CREATE TRIGGER readings_no_truncate BEFORE TRUNCATE ON radiograph_readings FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();
-- A aplicação grava a leitura e só marca a revisão (os achados e a origem não mudam).
GRANT SELECT, INSERT ON radiograph_readings TO fichaclin_app;
GRANT UPDATE (status, reviewed_by, reviewed_at, applied_entry_id) ON radiograph_readings TO fichaclin_app;

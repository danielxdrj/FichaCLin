-- 013 — Radiografias anexadas à ficha do paciente (carrossel abaixo do odontograma).
--
-- É dado de saúde e parte do prontuário: fica no banco (sob o RLS do consultório e no backup), só quem tem
-- acesso clínico vê, e nada é apagado. "Retirar da ficha" só esconde a imagem e registra quem, quando e por quê;
-- o arquivo continua guardado pelo prazo do prontuário.
CREATE TABLE patient_attachments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id),
  patient_id     uuid NOT NULL REFERENCES patients(id),
  kind           text NOT NULL DEFAULT 'radiografia' CHECK (kind IN ('radiografia')),
  title          text CHECK (length(title) <= 120),
  taken_on       date,
  mime           text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes          bytea NOT NULL CHECK (octet_length(bytes) <= 8388608),
  sha256         text NOT NULL,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  removed_at     timestamptz,
  removed_by     uuid REFERENCES users(id),
  remove_reason  text CHECK (length(remove_reason) <= 300)
);
CREATE INDEX patient_attachments_list_idx ON patient_attachments (clinic_id, patient_id, created_at DESC);
ALTER TABLE patient_attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON patient_attachments
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
CREATE TRIGGER attachments_no_delete BEFORE DELETE ON patient_attachments FOR EACH ROW EXECUTE FUNCTION prevent_delete();
CREATE TRIGGER attachments_no_truncate BEFORE TRUNCATE ON patient_attachments FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate();
-- A aplicação só pode marcar a retirada (o arquivo e os dados do envio não mudam).
GRANT SELECT, INSERT ON patient_attachments TO fichaclin_app;
GRANT UPDATE (removed_at, removed_by, remove_reason) ON patient_attachments TO fichaclin_app;

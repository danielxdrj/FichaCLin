-- SaaS: ciclo do teste grátis, recursos por plano e personalização (auditoria de 28/11/2026 — W3).

-- ---------------------------------------------------------------------------
-- Situação do consultório: continuam as 3 situações (trial, active, suspended). A suspensão passa a
-- registrar o motivo, para a tela explicar "teste encerrado" × "inadimplência".
-- ---------------------------------------------------------------------------
ALTER TABLE clinics
  ADD COLUMN suspension_reason text CHECK (suspension_reason IN ('trial_expired', 'nonpayment', 'manual')),
  ADD COLUMN suspended_at timestamptz,
  -- Exceções de recursos/limites por consultório (ex.: {"branding": false} ou {"maxUsers": 5}). Só o operador altera.
  ADD COLUMN feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Cor de destaque escolhida numa paleta controlada (contraste conferido no front).
  ADD COLUMN accent_color text CHECK (accent_color IN ('petroleo', 'oceano', 'esmeralda', 'ameixa', 'grafite', 'terracota')),
  ADD COLUMN onboarding_dismissed_at timestamptz;

UPDATE clinics SET suspension_reason = 'nonpayment', suspended_at = now()
 WHERE billing_status = 'suspended' AND suspension_reason IS NULL;

-- O papel da aplicação deixa de poder alterar situação, plano, teste e exceções (antes: UPDATE na tabela toda).
-- Essas colunas mudam só pela rotina abaixo ou pela operação (papel dono).
REVOKE UPDATE ON clinics FROM fichaclin_app;
GRANT UPDATE (name, legal_name, cnpj, tech_lead_name, tech_lead_cro, phone, email, address, reminder_legal_basis,
              require_mfa, accent_color, onboarding_dismissed_at) ON clinics TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Fim do período de teste. A API já trata o teste vencido como somente leitura em cada requisição
-- (comparação feita no banco); esta rotina grava a mudança de situação uma única vez, com auditoria.
-- Idempotente e segura com execuções simultâneas: o UPDATE trava a linha e reavalia a condição.
-- SECURITY DEFINER porque precisa alcançar todos os consultórios; não recebe parâmetros.
-- ---------------------------------------------------------------------------
CREATE FUNCTION expire_trials() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN
    UPDATE public.clinics
       SET billing_status = 'suspended', suspension_reason = 'trial_expired', suspended_at = now()
     WHERE billing_status = 'trial' AND trial_ends_at IS NOT NULL AND trial_ends_at <= now()
     RETURNING id, trial_ends_at
  LOOP
    INSERT INTO public.audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
    VALUES (r.id, NULL, 'clinic.trial_expired', 'clinic', r.id, jsonb_build_object('trialEndsAt', r.trial_ends_at));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION expire_trials() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expire_trials() TO fichaclin_app;

REVOKE ALL ON FUNCTION purge_access_log() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_access_log() TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Personalização: logotipo do consultório guardado no próprio banco (entra no backup criptografado,
-- fica sob o RLS e não depende de disco do container). PNG, JPEG ou WebP; SVG não é aceito.
-- ---------------------------------------------------------------------------
CREATE TABLE clinic_branding (
  clinic_id    uuid PRIMARY KEY REFERENCES clinics(id),
  logo         bytea NOT NULL CHECK (octet_length(logo) <= 524288),
  logo_mime    text NOT NULL CHECK (logo_mime IN ('image/png', 'image/jpeg', 'image/webp')),
  logo_sha256  text NOT NULL,
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE clinic_branding ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON clinic_branding
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
-- Remover o logotipo volta ao visual padrão; não é dado de guarda obrigatória.
GRANT SELECT, INSERT, UPDATE, DELETE ON clinic_branding TO fichaclin_app;

-- Pacientes novos por período (painel inicial).
CREATE INDEX patients_clinic_created_idx ON patients (clinic_id, created_at);

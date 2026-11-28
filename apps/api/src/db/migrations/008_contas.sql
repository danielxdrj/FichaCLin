-- Contas (auditoria de 28/11/2026 — S1, S7 e recuperação de senha).

-- ---------------------------------------------------------------------------
-- Convites: substituem a "senha inicial" definida pelo dono (S1).
-- O dono gera um link de uso único; a pessoa cria a própria senha ou, se já tem conta, entra e aceita.
-- Ninguém é vinculado a um consultório sem aceitar, e o dono nunca conhece a senha de outra pessoa.
-- ---------------------------------------------------------------------------
CREATE TABLE clinic_invitations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id),
  clinic_name  text NOT NULL,                    -- exibido no link antes do aceite (quem convida vê o próprio consultório)
  email        text NOT NULL CHECK (email = lower(email)),
  role         text NOT NULL CHECK (role IN ('owner', 'dentist', 'reception')),
  name         text,                             -- sugestão de nome para quem ainda não tem conta
  cro          text,
  token_hash   text NOT NULL UNIQUE,             -- só o hash do token fica no banco
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  accepted_by  uuid REFERENCES users(id),
  revoked_at   timestamptz,
  revoked_by   uuid REFERENCES users(id),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX clinic_invitations_clinic_idx ON clinic_invitations (clinic_id, created_at DESC);
CREATE UNIQUE INDEX clinic_invitations_open_uq ON clinic_invitations (clinic_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE TRIGGER invitations_no_delete BEFORE DELETE ON clinic_invitations FOR EACH ROW EXECUTE FUNCTION prevent_delete();

ALTER TABLE clinic_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON clinic_invitations
  USING (clinic_id = app_clinic_id()) WITH CHECK (clinic_id = app_clinic_id());
-- Quem tem o link (token) enxerga só aquele convite, para aceitá-lo. O token é aleatório (256 bits).
CREATE POLICY by_token ON clinic_invitations FOR SELECT
  USING (token_hash = nullif(current_setting('app.invite_token', true), ''));
GRANT SELECT, INSERT, UPDATE ON clinic_invitations TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Redefinição de senha: token aleatório de uso único, guardado como hash, com prazo curto.
-- created_via: 'email' (link enviado ao próprio usuário) ou 'suporte' (gerado pelo CLI, entregue por canal verificado).
-- ---------------------------------------------------------------------------
CREATE TABLE password_reset_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  token_hash  text NOT NULL UNIQUE,
  created_via text NOT NULL CHECK (created_via IN ('email', 'suporte')),
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens (user_id);
GRANT SELECT, INSERT, UPDATE ON password_reset_tokens TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- 2FA: anti-reuso do mesmo código (último passo de 30 s aceito) e códigos de recuperação de uso único.
-- O segredo TOTP passa a ser gravado cifrado pela API (AES-256-GCM, chave fora do banco);
-- valores antigos em texto claro continuam aceitos e são cifrados no próximo uso.
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN totp_last_step bigint;

CREATE TABLE mfa_recovery_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  code_hash   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  used_at     timestamptz
);
CREATE INDEX mfa_recovery_codes_user_idx ON mfa_recovery_codes (user_id) WHERE used_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON mfa_recovery_codes TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Eventos de segurança da conta (login, falhas, bloqueio, saída, 2FA, senha). Por usuário, sem consultório,
-- sem dados de pacientes. Só inserção. Prazo de guarda: a definir (decisão jurídica; não há expurgo).
-- ---------------------------------------------------------------------------
CREATE TABLE security_events (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  event       text NOT NULL,
  ip          text,
  user_agent  text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_user_idx ON security_events (user_id, created_at DESC);
CREATE TRIGGER security_events_no_update BEFORE UPDATE ON security_events FOR EACH ROW EXECUTE FUNCTION prevent_update();
CREATE TRIGGER security_events_no_delete BEFORE DELETE ON security_events FOR EACH ROW EXECUTE FUNCTION prevent_delete();
GRANT SELECT, INSERT ON security_events TO fichaclin_app;
GRANT USAGE ON SEQUENCE security_events_id_seq TO fichaclin_app;

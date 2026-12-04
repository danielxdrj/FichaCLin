-- Conta do contratante (decisão de produto de 04/12/2026).
--
-- Até aqui o plano, o teste grátis e a situação de pagamento ficavam em cada consultório. Passam a ser da CONTA:
--   conta (quem contrata o Fichaclin e paga) → clínicas da conta → pessoas com acesso a cada clínica.
-- O MASTER é quem administra a conta. Quem contratou é o Master RESPONSÁVEL PELA ASSINATURA
-- (accounts.owner_user_id): ele nunca deixa de ser Master, e só ele pode ser substituído por transferência.
-- Outras pessoas podem ser tornadas Master (account_masters).
--
-- Os planos passam a se chamar Simples e Max (o plano "master" antigo vira "max", para não confundir com o Master).

-- ---------------------------------------------------------------------------
-- Contas
-- ---------------------------------------------------------------------------
CREATE TABLE accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  owner_user_id      uuid NOT NULL REFERENCES users(id),   -- Master responsável pela assinatura
  billing_status     text NOT NULL DEFAULT 'trial'
                       CHECK (billing_status IN ('trial', 'active', 'suspended')),  -- REQ-32
  plan               text,                                  -- 'simples' | 'max'; NULL = plano ainda não escolhido
  trial_ends_at      timestamptz,
  suspension_reason  text CHECK (suspension_reason IN ('trial_expired', 'nonpayment', 'manual')),
  suspended_at       timestamptz,
  -- Exceções de recursos/limites da conta (ex.: {"branding": false} ou {"maxUsers": 5}). Só o operador altera.
  feature_overrides  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX accounts_owner_idx ON accounts (owner_user_id);
CREATE TRIGGER accounts_no_delete BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION prevent_delete();

CREATE TABLE account_masters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  created_by  uuid REFERENCES users(id),      -- NULL = contratação da conta ou migração
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX account_masters_active_uq ON account_masters (account_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX account_masters_user_idx ON account_masters (user_id) WHERE revoked_at IS NULL;
CREATE TRIGGER account_masters_no_delete BEFORE DELETE ON account_masters FOR EACH ROW EXECUTE FUNCTION prevent_delete();

-- Quem contratou é sempre Master: a linha dele nasce junto com a conta, e a troca de responsável só vale para
-- quem já é Master. Garantido aqui no banco, e não só na API.
CREATE FUNCTION account_owner_is_master() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.account_masters (account_id, user_id) VALUES (NEW.id, NEW.owner_user_id);
  ELSIF NOT EXISTS (SELECT 1 FROM public.account_masters m
                     WHERE m.account_id = NEW.id AND m.user_id = NEW.owner_user_id AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'O novo responsável pela assinatura precisa ser Master da conta' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_owner_master AFTER INSERT OR UPDATE OF owner_user_id ON accounts
  FOR EACH ROW EXECUTE FUNCTION account_owner_is_master();

-- O responsável pela assinatura não pode deixar de ser Master (nem por outro Master, nem por engano).
CREATE FUNCTION protect_account_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL
     AND EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = NEW.account_id AND a.owner_user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'O responsável pela assinatura não pode deixar de ser Master' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_masters_protect_owner BEFORE UPDATE ON account_masters
  FOR EACH ROW EXECUTE FUNCTION protect_account_owner();

-- ---------------------------------------------------------------------------
-- Cada consultório existente vira uma conta própria, com a situação, o plano e o teste que já tinha
-- (nada muda para quem já usa). O responsável é o proprietário mais antigo; os demais proprietários viram Master.
-- ---------------------------------------------------------------------------
ALTER TABLE clinics ADD COLUMN account_id uuid REFERENCES accounts(id);

DO $$
DECLARE c record; v_owner uuid; v_account uuid;
BEGIN
  FOR c IN SELECT * FROM clinics ORDER BY created_at, id LOOP
    SELECT m.user_id INTO v_owner FROM memberships m
     WHERE m.clinic_id = c.id
     ORDER BY (m.role = 'owner' AND m.active) DESC, (m.role = 'owner') DESC, m.active DESC, m.created_at, m.id
     LIMIT 1;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'O consultório "%" (%) não tem nenhuma pessoa vinculada. Vincule um proprietário antes de atualizar.', c.name, c.id;
    END IF;
    INSERT INTO accounts (name, owner_user_id, billing_status, plan, trial_ends_at, suspension_reason, suspended_at,
                          feature_overrides, created_at)
    VALUES (c.name, v_owner, c.billing_status,
            CASE c.plan WHEN 'master' THEN 'max' WHEN 'essencial' THEN 'simples' WHEN 'tradicional' THEN 'simples' ELSE c.plan END,
            c.trial_ends_at, c.suspension_reason, c.suspended_at, c.feature_overrides, c.created_at)
    RETURNING id INTO v_account;
    INSERT INTO account_masters (account_id, user_id)
    SELECT v_account, m.user_id FROM memberships m
     WHERE m.clinic_id = c.id AND m.role = 'owner' AND m.active AND m.user_id <> v_owner;
    UPDATE clinics SET account_id = v_account WHERE id = c.id;
  END LOOP;
END $$;

ALTER TABLE clinics ALTER COLUMN account_id SET NOT NULL;
CREATE INDEX clinics_account_idx ON clinics (account_id);
ALTER TABLE clinics
  DROP COLUMN billing_status,
  DROP COLUMN plan,
  DROP COLUMN trial_ends_at,
  DROP COLUMN suspension_reason,
  DROP COLUMN suspended_at,
  DROP COLUMN feature_overrides;

-- ---------------------------------------------------------------------------
-- Isolamento (REQ-26). As funções abaixo são SECURITY DEFINER para as políticas não entrarem em recursão
-- (accounts → clinics → memberships → ...). Elas só respondem sobre a pessoa da própria sessão (app.user_id).
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_is_master(p_account uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.account_masters m
                  WHERE m.account_id = p_account AND m.user_id = public.app_user_id() AND m.revoked_at IS NULL)
$$;

-- A conta é visível para os Masters dela e para quem tem vínculo ativo com alguma clínica dela
-- (essas pessoas precisam saber o plano e se a conta está em teste, ativa ou somente leitura).
CREATE FUNCTION app_can_see_account(p_account uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT public.app_is_master(p_account)
      OR EXISTS (SELECT 1 FROM public.clinics c
                  WHERE c.account_id = p_account
                    AND (c.id = public.app_clinic_id()
                         OR EXISTS (SELECT 1 FROM public.memberships ms
                                     WHERE ms.clinic_id = c.id AND ms.user_id = public.app_user_id() AND ms.active)))
$$;
REVOKE ALL ON FUNCTION app_is_master(uuid), app_can_see_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_master(uuid), app_can_see_account(uuid) TO fichaclin_app;

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY accounts_visible ON accounts FOR SELECT
  USING (owner_user_id = app_user_id() OR app_can_see_account(id));
-- Contratação: a pessoa cria a própria conta (e só a própria).
CREATE POLICY accounts_signup ON accounts FOR INSERT WITH CHECK (owner_user_id = app_user_id());
CREATE POLICY accounts_master ON accounts FOR UPDATE USING (app_is_master(id)) WITH CHECK (app_is_master(id));

ALTER TABLE account_masters ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_masters_visible ON account_masters FOR SELECT
  USING (user_id = app_user_id() OR app_is_master(account_id));
CREATE POLICY account_masters_add ON account_masters FOR INSERT WITH CHECK (app_is_master(account_id));
CREATE POLICY account_masters_revoke ON account_masters FOR UPDATE
  USING (app_is_master(account_id)) WITH CHECK (app_is_master(account_id));

-- Uma clínica nova só entra numa conta de que a pessoa é Master.
CREATE POLICY clinics_account_guard ON clinics AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_master(account_id));

-- O papel da aplicação cria a conta sempre em teste (billing_status tem padrão e não é informável) e não altera
-- situação, plano, teste, exceções nem o responsável: isso muda pela operação (papel dono) ou por rotina própria.
GRANT SELECT ON accounts TO fichaclin_app;
GRANT INSERT (id, name, owner_user_id, plan, trial_ends_at) ON accounts TO fichaclin_app;
GRANT UPDATE (name) ON accounts TO fichaclin_app;
GRANT SELECT, INSERT ON account_masters TO fichaclin_app;
GRANT UPDATE (revoked_at, revoked_by) ON account_masters TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Fim do período de teste: agora por conta. Mesma rotina (idempotente, segura com execuções simultâneas);
-- a auditoria continua sendo gravada em cada clínica da conta.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION expire_trials() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN
    UPDATE public.accounts
       SET billing_status = 'suspended', suspension_reason = 'trial_expired', suspended_at = now()
     WHERE billing_status = 'trial' AND trial_ends_at IS NOT NULL AND trial_ends_at <= now()
     RETURNING id, trial_ends_at
  LOOP
    INSERT INTO public.audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
    SELECT c.id, NULL, 'clinic.trial_expired', 'clinic', c.id, jsonb_build_object('trialEndsAt', r.trial_ends_at)
      FROM public.clinics c WHERE c.account_id = r.id ORDER BY c.created_at, c.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

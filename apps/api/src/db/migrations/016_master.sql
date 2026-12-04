-- Workspace do Master (decisão de produto de 04/12/2026).
--
-- A gestão (pessoas, acessos, dados da clínica, automações, auditoria) sai de dentro do consultório e passa para
-- o workspace da conta, que é exclusivo do Master. Dentro do consultório fica só o atendimento. Por isso o papel
-- "proprietário" deixa de existir no vínculo com o consultório:
--   - nível na conta: Master ou não (account_masters);
--   - função no consultório: dentista, recepção ou nenhuma (memberships.role).
-- As duas coisas se somam: uma dentista que contratou o sistema é Master E dentista.

-- ---------------------------------------------------------------------------
-- 1) Proprietários ativos que ainda não são Master viram Master da conta do consultório
--    (a migração 015 já fez isso para os que existiam; aqui entram os criados depois dela).
-- ---------------------------------------------------------------------------
INSERT INTO account_masters (account_id, user_id)
SELECT DISTINCT c.account_id, m.user_id
  FROM memberships m JOIN clinics c ON c.id = m.clinic_id
 WHERE m.role = 'owner' AND m.active
   AND NOT EXISTS (SELECT 1 FROM account_masters am
                    WHERE am.account_id = c.account_id AND am.user_id = m.user_id AND am.revoked_at IS NULL);

-- ---------------------------------------------------------------------------
-- 2) No consultório fica só a função de atendimento. Quem era proprietário e tem CRO vira dentista.
--    Quem não tem CRO vira recepção, mantendo o acesso de atendimento que já tinha (nada some para quem já usa).
--    As permissões de gestão não entram: elas passam a vir de ser Master.
-- ---------------------------------------------------------------------------
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
UPDATE memberships m
   SET role = CASE WHEN nullif(btrim(u.cro), '') IS NOT NULL THEN 'dentist' ELSE 'reception' END,
       permissions = CASE WHEN nullif(btrim(u.cro), '') IS NOT NULL THEN NULL
                          ELSE ARRAY['patients:read', 'patients:write', 'clinical:read', 'clinical:write', 'anamnesis:template', 'export'] END
  FROM users u
 WHERE u.id = m.user_id AND m.role = 'owner';
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('dentist', 'reception'));

ALTER TABLE clinic_invitations DROP CONSTRAINT clinic_invitations_role_check;
UPDATE clinic_invitations
   SET role = CASE WHEN nullif(btrim(cro), '') IS NOT NULL THEN 'dentist' ELSE 'reception' END
 WHERE role = 'owner';
ALTER TABLE clinic_invitations ADD CONSTRAINT clinic_invitations_role_check CHECK (role IN ('dentist', 'reception'));

-- ---------------------------------------------------------------------------
-- 3) O Master enxerga as clínicas da conta, as pessoas vinculadas a elas e os convites, mesmo sem estar "dentro"
--    de uma clínica (workspace). Só leitura: para gravar, a API entra no contexto da clínica (app.clinic_id),
--    depois de conferir que a pessoa é Master da conta dela, e valem as políticas que já existiam.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_is_clinic_master(p_clinic uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.clinics c JOIN public.account_masters m ON m.account_id = c.account_id
                  WHERE c.id = p_clinic AND m.user_id = public.app_user_id() AND m.revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION app_is_clinic_master(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_clinic_master(uuid) TO fichaclin_app;

CREATE POLICY clinics_master ON clinics FOR SELECT USING (app_is_master(account_id));
CREATE POLICY memberships_master ON memberships FOR SELECT USING (app_is_clinic_master(clinic_id));
CREATE POLICY invitations_master ON clinic_invitations FOR SELECT USING (app_is_clinic_master(clinic_id));

-- ---------------------------------------------------------------------------
-- 4) Transferência da assinatura: só o próprio responsável passa para outro Master da conta.
--    (O gatilho da migração 015 confere que quem recebe é Master.) O papel da aplicação continua sem poder
--    alterar accounts.owner_user_id diretamente.
-- ---------------------------------------------------------------------------
CREATE FUNCTION transfer_account_owner(p_account uuid, p_new_owner uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.accounts SET owner_user_id = p_new_owner
   WHERE id = p_account AND owner_user_id = public.app_user_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura pode transferi-la' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;
REVOKE ALL ON FUNCTION transfer_account_owner(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transfer_account_owner(uuid, uuid) TO fichaclin_app;

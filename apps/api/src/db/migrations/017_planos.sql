-- Escolha do plano e teste grátis por conta (decisão de produto de 04/12/2026).
--
-- - Os planos são Simples e Max. Quem contrata escolhe o plano no cadastro (o link do site já traz a escolha) ou,
--   se chegou sem escolher, no primeiro acesso ("Escolha o seu plano").
-- - A conta pode nascer SEM plano: accounts.plan NULL e trial_ends_at NULL. Enquanto estiver assim, nada é gravado
--   nas clínicas dela (a API trata como somente leitura, motivo "plan_required").
-- - O teste grátis começa quando o plano é escolhido e vale UMA vez por conta: quem já teve data de teste não
--   ganha outra ao escolher ou trocar de plano.
-- - Quem escolhe é o responsável pela assinatura. O papel da aplicação continua sem poder alterar accounts.plan
--   nem accounts.trial_ends_at diretamente (migração 015): a escolha passa pela função abaixo.

-- Contas anteriores a esta regra que estejam em teste, sem plano e sem data de fim continuam como estavam: recebem
-- o plano Simples, para não ficarem paradas à espera de uma escolha que não existia quando foram criadas.
UPDATE accounts SET plan = 'simples' WHERE plan IS NULL AND trial_ends_at IS NULL AND billing_status = 'trial';

CREATE FUNCTION choose_account_plan(p_account uuid, p_plan text, p_trial_days integer) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_plan text; v_trial timestamptz;
BEGIN
  IF p_plan IS NULL OR p_plan NOT IN ('simples', 'max') THEN
    RAISE EXCEPTION 'Plano desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_trial_days IS NULL OR p_trial_days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Duração do teste inválida' USING ERRCODE = 'check_violation';
  END IF;
  SELECT plan INTO v_plan FROM public.accounts
   WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura escolhe o plano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_plan IS NOT NULL THEN
    RAISE EXCEPTION 'A conta já tem plano' USING ERRCODE = 'unique_violation';
  END IF;
  UPDATE public.accounts
     SET plan = p_plan,
         trial_ends_at = CASE WHEN billing_status = 'trial' AND trial_ends_at IS NULL
                              THEN now() + make_interval(days => p_trial_days) ELSE trial_ends_at END
   WHERE id = p_account
   RETURNING trial_ends_at INTO v_trial;
  RETURN v_trial;
END $$;
REVOKE ALL ON FUNCTION choose_account_plan(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION choose_account_plan(uuid, text, integer) TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Lembretes do teste grátis por e-mail: no 5º e no 7º dia (o teste tem 7 dias; no 8º a conta fica somente
-- leitura). A tabela guarda o que já foi avisado, para cada aviso sair uma única vez por conta, mesmo com várias
-- réplicas da API. O papel da aplicação não lê nem grava nela: só a função abaixo.
-- ---------------------------------------------------------------------------
CREATE TABLE account_notices (
  account_id  uuid NOT NULL REFERENCES accounts(id),
  kind        text NOT NULL CHECK (kind IN ('trial_day5', 'trial_day7')),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, kind)
);
ALTER TABLE account_notices ENABLE ROW LEVEL SECURITY;

-- Marca como avisadas as contas que entraram na janela de cada lembrete e devolve para quem enviar (o responsável
-- pela assinatura). Janelas, contadas a partir do fim do teste:
--   5º dia: de 3 dias antes até 1 dia antes;   7º dia: o último dia.
-- As janelas não se sobrepõem: se a rotina ficou parada no 5º dia, no 7º sai só o lembrete do 7º.
CREATE FUNCTION claim_trial_reminders()
RETURNS TABLE (account_id uuid, kind text, account_name text, plan text, trial_ends_at timestamptz, owner_name text, owner_email text)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  WITH due AS (
    SELECT a.id, k.kind
      FROM public.accounts a
     CROSS JOIN (VALUES ('trial_day5', interval '3 days', interval '1 day'),
                        ('trial_day7', interval '1 day', interval '0')) AS k(kind, opens, closes)
     WHERE a.billing_status = 'trial' AND a.trial_ends_at IS NOT NULL
       AND a.trial_ends_at - k.opens <= now() AND a.trial_ends_at - k.closes > now()
  ), claimed AS (
    INSERT INTO public.account_notices (account_id, kind)
    SELECT d.id, d.kind FROM due d
    ON CONFLICT DO NOTHING
    RETURNING account_notices.account_id, account_notices.kind
  )
  SELECT c.account_id, c.kind, a.name, a.plan, a.trial_ends_at, u.name, u.email::text
    FROM claimed c
    JOIN public.accounts a ON a.id = c.account_id
    JOIN public.users u ON u.id = a.owner_user_id
$$;
REVOKE ALL ON FUNCTION claim_trial_reminders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_trial_reminders() TO fichaclin_app;

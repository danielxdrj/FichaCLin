-- Assinatura da conta, ainda SEM meio de pagamento integrado (decisão de produto de 04/12/2026: "deixar preparado").
--
-- O que existe a partir daqui:
-- - Pedido de assinatura ("Assinar agora"): quem responde pela assinatura pede; a operação do Fichaclin combina o
--   pagamento e ativa a conta (comando account:subscription). Nenhuma cobrança é feita pelo sistema.
-- - Ciclo mensal da assinatura ativa (current_period_start / current_period_end), renovado por rotina.
-- - Troca de plano: para o plano maior vale na hora, com o valor proporcional aos dias que faltam no ciclo; para o
--   menor vale no ciclo seguinte (pending_plan). Em teste, a troca é livre e não reinicia o teste.
-- - Cancelamento pelo responsável: a conta segue ativa até o fim do período pago e depois fica somente leitura
--   (motivo "canceled"). Nenhum dado é apagado.
-- - Clínica adicional: fica registrada no histórico, com o valor proporcional quando houver preço definido.
-- - Histórico (account_billing_events): só acrescenta; o papel da aplicação lê (Masters da conta) e nunca grava
--   diretamente. Os valores vêm da API (fonte única dos preços: domain/entitlements.ts).
--
-- Tudo o que muda a assinatura passa por função SECURITY DEFINER que confere quem está pedindo: o papel da
-- aplicação continua sem alterar situação, plano, teste nem ciclo da conta diretamente (migração 015).

ALTER TABLE accounts
  ADD COLUMN current_period_start         timestamptz,
  ADD COLUMN current_period_end           timestamptz,
  ADD COLUMN pending_plan                 text CHECK (pending_plan IN ('simples', 'max')),
  ADD COLUMN cancel_at_period_end         boolean NOT NULL DEFAULT false,
  ADD COLUMN subscription_requested_at    timestamptz,
  ADD COLUMN subscription_requested_plan  text CHECK (subscription_requested_plan IN ('simples', 'max'));

ALTER TABLE accounts DROP CONSTRAINT accounts_suspension_reason_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_suspension_reason_check
  CHECK (suspension_reason IN ('trial_expired', 'nonpayment', 'manual', 'canceled'));

-- Contas que já estavam ativas (ativadas à mão, antes do ciclo existir) passam a ter o ciclo mensal contado a
-- partir desta atualização. Se a data de cobrança combinada for outra, a operação ajusta as duas colunas.
UPDATE accounts SET current_period_start = now(), current_period_end = now() + interval '1 month'
 WHERE billing_status = 'active' AND current_period_end IS NULL;

CREATE TABLE account_billing_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    uuid NOT NULL REFERENCES accounts(id),
  kind          text NOT NULL CHECK (kind IN (
                  'subscription_requested', 'subscription_activated', 'cycle_charge', 'plan_changed', 'plan_upgraded',
                  'plan_downgrade_scheduled', 'plan_downgrade_canceled', 'plan_downgraded', 'clinic_added',
                  'cancel_requested', 'cancel_undone', 'canceled', 'payment_recorded')),
  plan          text,
  amount_cents  integer CHECK (amount_cents IS NULL OR amount_cents >= 0),  -- NULL = sem valor ou valor a combinar
  period_start  timestamptz,
  period_end    timestamptz,
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by    uuid REFERENCES users(id),   -- NULL = rotina ou operação do Fichaclin
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_billing_events_account_idx ON account_billing_events (account_id, id DESC);
CREATE TRIGGER account_billing_events_no_update BEFORE UPDATE ON account_billing_events FOR EACH ROW EXECUTE FUNCTION prevent_update();
CREATE TRIGGER account_billing_events_no_delete BEFORE DELETE ON account_billing_events FOR EACH ROW EXECUTE FUNCTION prevent_delete();
ALTER TABLE account_billing_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_billing_events_master ON account_billing_events FOR SELECT USING (app_is_master(account_id));
GRANT SELECT ON account_billing_events TO fichaclin_app;

-- Parte do ciclo que ainda falta (entre 0 e 1). Ciclo que ainda vai começar (assinatura ativada durante o teste)
-- conta inteiro. Sem ciclo registrado, devolve NULL: o valor proporcional fica "a combinar".
CREATE FUNCTION billing_remaining_fraction(p_start timestamptz, p_end timestamptz) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_start IS NULL OR p_end IS NULL OR p_end <= p_start THEN NULL
              ELSE least(1, greatest(0, extract(epoch FROM p_end - now()) / extract(epoch FROM p_end - p_start))) END
$$;

-- ---------------------------------------------------------------------------
-- "Assinar agora": registra o pedido. Conta que ainda não tinha plano recebe o plano pedido e começa o teste
-- (uma vez por conta), para poder ser usada enquanto o pagamento é combinado. Conta que já tem plano continua nele
-- até a ativação, que aplica o plano pedido.
-- ---------------------------------------------------------------------------
CREATE FUNCTION request_account_subscription(p_account uuid, p_plan text, p_trial_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE;
BEGIN
  IF p_plan IS NULL OR p_plan NOT IN ('simples', 'max') THEN
    RAISE EXCEPTION 'Plano desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_trial_days IS NULL OR p_trial_days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Duração do teste inválida' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura pede a assinatura' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.billing_status = 'active' THEN
    RAISE EXCEPTION 'A conta já tem assinatura ativa' USING ERRCODE = 'unique_violation';
  END IF;
  IF a.billing_status = 'suspended' AND a.suspension_reason IS DISTINCT FROM 'trial_expired'
     AND a.suspension_reason IS DISTINCT FROM 'canceled' THEN
    RAISE EXCEPTION 'Conta suspensa: a regularização é com o suporte' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.accounts
     SET plan = COALESCE(plan, p_plan),
         trial_ends_at = CASE WHEN billing_status = 'trial' AND trial_ends_at IS NULL AND plan IS NULL
                              THEN now() + make_interval(days => p_trial_days) ELSE trial_ends_at END,
         subscription_requested_at = now(),
         subscription_requested_plan = p_plan
   WHERE id = p_account;
  INSERT INTO public.account_billing_events (account_id, kind, plan, created_by)
  VALUES (p_account, 'subscription_requested', p_plan, public.app_user_id());
END $$;

-- ---------------------------------------------------------------------------
-- Troca de plano pelo responsável. `p_price_diff_cents` = preço mensal do plano novo menos o do atual (a API
-- informa; a fonte dos preços é uma só). Devolve o efeito: 'immediate' (vale agora), 'next_cycle' (plano menor,
-- vale no ciclo seguinte) ou 'kept' (desistiu da troca agendada).
-- ---------------------------------------------------------------------------
CREATE FUNCTION change_account_plan(p_account uuid, p_plan text, p_price_diff_cents integer)
RETURNS TABLE (effect text, amount_cents integer, effective_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE; v_amount integer;
BEGIN
  IF p_plan IS NULL OR p_plan NOT IN ('simples', 'max') OR p_price_diff_cents IS NULL THEN
    RAISE EXCEPTION 'Plano desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura muda o plano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.plan IS NULL THEN
    RAISE EXCEPTION 'A conta ainda não tem plano' USING ERRCODE = 'check_violation';
  END IF;

  IF a.billing_status = 'trial' AND (a.trial_ends_at IS NULL OR a.trial_ends_at > now()) THEN
    IF a.plan = p_plan THEN
      RAISE EXCEPTION 'A conta já está neste plano' USING ERRCODE = 'unique_violation';
    END IF;
    -- Em teste a troca é livre e não mexe na data do teste. Um pedido de assinatura em aberto acompanha a troca.
    UPDATE public.accounts
       SET plan = p_plan,
           subscription_requested_plan = CASE WHEN subscription_requested_at IS NULL THEN NULL ELSE p_plan END
     WHERE id = p_account;
    INSERT INTO public.account_billing_events (account_id, kind, plan, details, created_by)
    VALUES (p_account, 'plan_changed', p_plan, jsonb_build_object('from', a.plan), public.app_user_id());
    RETURN QUERY SELECT 'immediate'::text, NULL::integer, now();
    RETURN;
  END IF;

  IF a.billing_status <> 'active' THEN
    RAISE EXCEPTION 'Conta em somente leitura: não é possível mudar o plano' USING ERRCODE = 'check_violation';
  END IF;

  IF a.plan = p_plan THEN
    IF a.pending_plan IS NULL THEN
      RAISE EXCEPTION 'A conta já está neste plano' USING ERRCODE = 'unique_violation';
    END IF;
    UPDATE public.accounts SET pending_plan = NULL WHERE id = p_account;
    INSERT INTO public.account_billing_events (account_id, kind, plan, details, created_by)
    VALUES (p_account, 'plan_downgrade_canceled', a.plan, jsonb_build_object('dropped', a.pending_plan), public.app_user_id());
    RETURN QUERY SELECT 'kept'::text, NULL::integer, now();
  ELSIF p_price_diff_cents > 0 THEN
    v_amount := round(p_price_diff_cents * public.billing_remaining_fraction(a.current_period_start, a.current_period_end))::integer;
    UPDATE public.accounts SET plan = p_plan, pending_plan = NULL WHERE id = p_account;
    INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details, created_by)
    VALUES (p_account, 'plan_upgraded', p_plan, v_amount, now(), a.current_period_end,
            jsonb_build_object('from', a.plan, 'monthlyDiffCents', p_price_diff_cents), public.app_user_id());
    RETURN QUERY SELECT 'immediate'::text, v_amount, now();
  ELSE
    UPDATE public.accounts SET pending_plan = p_plan WHERE id = p_account;
    INSERT INTO public.account_billing_events (account_id, kind, plan, period_start, details, created_by)
    VALUES (p_account, 'plan_downgrade_scheduled', p_plan, a.current_period_end, jsonb_build_object('from', a.plan), public.app_user_id());
    RETURN QUERY SELECT 'next_cycle'::text, NULL::integer, a.current_period_end;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Cancelamento (ou desistência do cancelamento) pelo responsável. A assinatura segue ativa até o fim do período.
-- ---------------------------------------------------------------------------
CREATE FUNCTION set_account_cancellation(p_account uuid, p_cancel boolean) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura cancela a assinatura' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.billing_status <> 'active' THEN
    RAISE EXCEPTION 'Só uma assinatura ativa pode ser cancelada' USING ERRCODE = 'check_violation';
  END IF;
  IF a.cancel_at_period_end IS DISTINCT FROM p_cancel THEN
    UPDATE public.accounts SET cancel_at_period_end = p_cancel WHERE id = p_account;
    INSERT INTO public.account_billing_events (account_id, kind, plan, period_end, created_by)
    VALUES (p_account, CASE WHEN p_cancel THEN 'cancel_requested' ELSE 'cancel_undone' END, a.plan, a.current_period_end, public.app_user_id());
  END IF;
  RETURN a.current_period_end;
END $$;

-- ---------------------------------------------------------------------------
-- Clínica adicional (além das incluídas no plano): registra no histórico, com o valor proporcional aos dias que
-- faltam no ciclo quando há preço definido (`p_unit_price_cents` NULL = valor sob consulta).
-- ---------------------------------------------------------------------------
CREATE FUNCTION record_extra_clinic(p_account uuid, p_clinic uuid, p_unit_price_cents integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE; v_amount integer;
BEGIN
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura acrescenta clínica paga' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clinics c WHERE c.id = p_clinic AND c.account_id = p_account) THEN
    RAISE EXCEPTION 'Clínica não pertence à conta' USING ERRCODE = 'check_violation';
  END IF;
  v_amount := round(p_unit_price_cents * public.billing_remaining_fraction(a.current_period_start, a.current_period_end))::integer;
  INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details, created_by)
  VALUES (p_account, 'clinic_added', a.plan, v_amount, now(), a.current_period_end,
          jsonb_build_object('clinicId', p_clinic, 'unitPriceCents', p_unit_price_cents), public.app_user_id());
  RETURN v_amount;
END $$;

-- ---------------------------------------------------------------------------
-- Virada do ciclo (rotina da API, a cada 15 minutos). Para cada assinatura ativa com o período vencido:
-- - se o cancelamento foi pedido, a conta fica somente leitura (motivo "canceled");
-- - senão, aplica a troca agendada para o plano menor, abre o ciclo seguinte e registra a mensalidade.
-- Um ciclo por vez: se a rotina ficou parada, as próximas voltas alcançam. Segura com várias réplicas (as linhas
-- são travadas; quem chega depois pula). Os preços vêm da API.
-- ---------------------------------------------------------------------------
CREATE FUNCTION roll_account_periods(p_simples_cents integer, p_max_cents integer, p_extra_clinic_cents integer, p_included_clinics integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r public.accounts%ROWTYPE; v_plan text; v_start timestamptz; v_end timestamptz; v_extra integer; v_amount integer; n integer := 0;
BEGIN
  FOR r IN
    SELECT * FROM public.accounts
     WHERE billing_status = 'active' AND current_period_end IS NOT NULL AND current_period_end <= now()
     ORDER BY id FOR UPDATE SKIP LOCKED
  LOOP
    IF r.cancel_at_period_end THEN
      UPDATE public.accounts
         SET billing_status = 'suspended', suspension_reason = 'canceled', suspended_at = now(),
             cancel_at_period_end = false, pending_plan = NULL
       WHERE id = r.id;
      INSERT INTO public.account_billing_events (account_id, kind, plan, period_start, period_end)
      VALUES (r.id, 'canceled', r.plan, r.current_period_start, r.current_period_end);
      INSERT INTO public.audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
      SELECT c.id, NULL, 'account.subscription_canceled', 'account', r.id, jsonb_build_object('endedAt', r.current_period_end)
        FROM public.clinics c WHERE c.account_id = r.id ORDER BY c.created_at, c.id;
    ELSE
      v_plan := COALESCE(r.pending_plan, r.plan);
      v_start := r.current_period_end;
      v_end := v_start + interval '1 month';
      SELECT greatest(0, count(*)::integer - p_included_clinics) INTO v_extra FROM public.clinics c WHERE c.account_id = r.id;
      v_amount := CASE v_plan WHEN 'max' THEN p_max_cents ELSE p_simples_cents END
                  + CASE WHEN v_extra > 0 AND p_extra_clinic_cents IS NOT NULL THEN v_extra * p_extra_clinic_cents ELSE 0 END;
      IF r.pending_plan IS NOT NULL AND r.pending_plan <> r.plan THEN
        INSERT INTO public.account_billing_events (account_id, kind, plan, period_start, details)
        VALUES (r.id, 'plan_downgraded', v_plan, v_start, jsonb_build_object('from', r.plan));
        INSERT INTO public.audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
        SELECT c.id, NULL, 'account.plan_changed', 'account', r.id, jsonb_build_object('from', r.plan, 'to', v_plan, 'effect', 'cycle')
          FROM public.clinics c WHERE c.account_id = r.id ORDER BY c.created_at, c.id;
      END IF;
      UPDATE public.accounts
         SET plan = v_plan, pending_plan = NULL, current_period_start = v_start, current_period_end = v_end
       WHERE id = r.id;
      INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details)
      VALUES (r.id, 'cycle_charge', v_plan, v_amount, v_start, v_end,
              jsonb_build_object('extraClinics', v_extra, 'extraClinicUnitCents', p_extra_clinic_cents));
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION billing_remaining_fraction(timestamptz, timestamptz),
                       request_account_subscription(uuid, text, integer),
                       change_account_plan(uuid, text, integer),
                       set_account_cancellation(uuid, boolean),
                       record_extra_clinic(uuid, uuid, integer),
                       roll_account_periods(integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_remaining_fraction(timestamptz, timestamptz),
                          request_account_subscription(uuid, text, integer),
                          change_account_plan(uuid, text, integer),
                          set_account_cancellation(uuid, boolean),
                          record_extra_clinic(uuid, uuid, integer),
                          roll_account_periods(integer, integer, integer, integer) TO fichaclin_app;

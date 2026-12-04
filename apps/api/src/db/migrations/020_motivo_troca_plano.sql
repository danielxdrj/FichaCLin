-- 020 — Motivo da ida para o plano menor (decisão de produto de 04/12/2026).
--
-- Quando quem responde pela assinatura migra para o plano menor, a tela pergunta o que o fez mudar de ideia. A
-- resposta é opcional e fica no histórico da assinatura (`details.reason` e `details.reasonNote` do evento da
-- troca), que não pode ser alterado nem apagado. A equipe do Fichaclin lê dali.
--
-- A função é a mesma da migração 018, com dois parâmetros a mais. Os motivos aceitos são conferidos aqui também
-- (a lista é a de PLAN_CHANGE_REASONS, na API).

DROP FUNCTION change_account_plan(uuid, text, integer);

CREATE FUNCTION change_account_plan(p_account uuid, p_plan text, p_price_diff_cents integer,
                                    p_reason text DEFAULT NULL, p_reason_note text DEFAULT NULL)
RETURNS TABLE (effect text, amount_cents integer, effective_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE; v_amount integer; v_why jsonb := '{}'::jsonb;
BEGIN
  IF p_plan IS NULL OR p_plan NOT IN ('simples', 'max') OR p_price_diff_cents IS NULL THEN
    RAISE EXCEPTION 'Plano desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_reason IS NOT NULL AND p_reason NOT IN ('preco', 'nao_uso', 'faltou_algo', 'em_breve', 'outro') THEN
    RAISE EXCEPTION 'Motivo desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  IF p_reason_note IS NOT NULL AND char_length(p_reason_note) > 500 THEN
    RAISE EXCEPTION 'Comentário longo demais' USING ERRCODE = 'check_violation';
  END IF;
  -- O motivo só vale para a ida ao plano menor.
  IF p_price_diff_cents < 0 THEN
    v_why := jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'reasonNote', nullif(btrim(p_reason_note), '')));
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
    VALUES (p_account, 'plan_changed', p_plan, jsonb_build_object('from', a.plan) || v_why, public.app_user_id());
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
    VALUES (p_account, 'plan_downgrade_scheduled', p_plan, a.current_period_end, jsonb_build_object('from', a.plan) || v_why, public.app_user_id());
    RETURN QUERY SELECT 'next_cycle'::text, NULL::integer, a.current_period_end;
  END IF;
END $$;

REVOKE ALL ON FUNCTION change_account_plan(uuid, text, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_account_plan(uuid, text, integer, text, text) TO fichaclin_app;

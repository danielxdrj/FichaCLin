-- 022 — Pagamento por cartão de crédito, com cobrança recorrente automática (decisão de produto de 04/12/2026).
--
-- A pessoa assina sozinha, sem pedido à equipe do Fichaclin:
-- - Checkout: plano → dados do titular (dados de cobrança) → cartão. O cartão é verificado no provedor (autorização
--   de valor zero e, quando o banco pede, autenticação 3DS). O NÚMERO DO CARTÃO NUNCA CHEGA À API: o navegador o
--   entrega ao provedor, que devolve um token. Aqui ficam só o token, a bandeira, o final e a validade.
-- - Assinar fora do teste cobra na hora e ativa a assinatura quando o pagamento é aprovado. Assinar durante o teste
--   ativa a assinatura sem perder os dias: a primeira cobrança é no fim do teste.
-- - Cada cobrança é uma FATURA (account_invoices). A rotina cobra as faturas vencidas no cartão ativo. Se falhar,
--   tenta de novo 1, 3 e 7 dias depois do vencimento; sem sucesso, a conta fica suspensa por inadimplência
--   (somente leitura). Pagar depois (trocando o cartão) reativa a conta.
-- - Os avisos do provedor (webhooks) chegam assinados e cada um é processado uma vez só.
--
-- O provedor é plugável (services/payments). O simulado, com cartões de teste, não roda em produção.
-- Contas ativadas à mão pela operação continuam com cobrança "manual" (billing_collection) e não geram faturas.

CREATE FUNCTION app_is_account_owner(p_account uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account AND a.owner_user_id = public.app_user_id())
$$;
REVOKE ALL ON FUNCTION app_is_account_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_account_owner(uuid) TO fichaclin_app;

ALTER TABLE accounts ADD COLUMN billing_collection text NOT NULL DEFAULT 'manual' CHECK (billing_collection IN ('manual', 'card'));

ALTER TABLE account_billing_events DROP CONSTRAINT account_billing_events_kind_check;
ALTER TABLE account_billing_events ADD CONSTRAINT account_billing_events_kind_check CHECK (kind IN (
  'subscription_requested', 'subscription_activated', 'cycle_charge', 'plan_changed', 'plan_upgraded',
  'plan_downgrade_scheduled', 'plan_downgrade_canceled', 'plan_downgraded', 'clinic_added',
  'cancel_requested', 'cancel_undone', 'canceled', 'payment_recorded',
  'payment_method_changed', 'payment_succeeded', 'payment_failed', 'suspended_nonpayment', 'reactivated'));

-- ---------------------------------------------------------------------------
-- Dados de cobrança (titular do cartão / tomador da nota): um por conta.
-- ---------------------------------------------------------------------------
CREATE TABLE account_billing_profiles (
  account_id  uuid PRIMARY KEY REFERENCES accounts(id),
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 160),
  document    text NOT NULL CHECK (document ~ '^([0-9]{11}|[0-9]{14})$'),   -- CPF ou CNPJ, só os dígitos
  email       text NOT NULL CHECK (char_length(email) <= 254),
  phone       text NOT NULL CHECK (char_length(phone) <= 30),
  address     jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id)
);
ALTER TABLE account_billing_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_billing_profiles_read ON account_billing_profiles FOR SELECT USING (app_is_master(account_id));
CREATE POLICY account_billing_profiles_insert ON account_billing_profiles FOR INSERT WITH CHECK (app_is_account_owner(account_id));
CREATE POLICY account_billing_profiles_update ON account_billing_profiles FOR UPDATE
  USING (app_is_account_owner(account_id)) WITH CHECK (app_is_account_owner(account_id));
GRANT SELECT, INSERT ON account_billing_profiles TO fichaclin_app;
GRANT UPDATE (name, document, email, phone, address, updated_at, updated_by) ON account_billing_profiles TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Cartão da conta. Um ativo por vez; o anterior fica guardado como substituído.
-- ---------------------------------------------------------------------------
CREATE TABLE account_payment_methods (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES accounts(id),
  provider     text NOT NULL,
  provider_ref text NOT NULL,       -- token do cartão no provedor (nunca o número do cartão)
  brand        text NOT NULL,
  last4        text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  exp_month    integer NOT NULL CHECK (exp_month BETWEEN 1 AND 12),
  exp_year     integer NOT NULL CHECK (exp_year BETWEEN 2000 AND 2100),
  holder_name  text NOT NULL CHECK (char_length(holder_name) <= 120),
  verified_by  text NOT NULL CHECK (verified_by IN ('zero_auth', '3ds')),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  replaced_at  timestamptz
);
CREATE UNIQUE INDEX account_payment_methods_one_active ON account_payment_methods (account_id) WHERE active;
ALTER TABLE account_payment_methods ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_payment_methods_read ON account_payment_methods FOR SELECT USING (app_is_master(account_id));
CREATE POLICY account_payment_methods_insert ON account_payment_methods FOR INSERT WITH CHECK (app_is_account_owner(account_id));
CREATE POLICY account_payment_methods_update ON account_payment_methods FOR UPDATE
  USING (app_is_account_owner(account_id)) WITH CHECK (app_is_account_owner(account_id));
GRANT SELECT, INSERT ON account_payment_methods TO fichaclin_app;
GRANT UPDATE (active, replaced_at) ON account_payment_methods TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Faturas. A aplicação cria (o responsável, ao assinar, migrar de plano ou criar unidade paga; a rotina, na
-- virada do ciclo); o resultado de cada cobrança só muda pelas funções abaixo.
-- ---------------------------------------------------------------------------
CREATE TABLE account_invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number              bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  account_id          uuid NOT NULL REFERENCES accounts(id),
  kind                text NOT NULL CHECK (kind IN ('subscription', 'cycle', 'upgrade', 'extra_clinic')),
  plan                text CHECK (plan IN ('simples', 'max')),
  description         text NOT NULL,
  amount_cents        integer NOT NULL CHECK (amount_cents > 0),
  period_start        timestamptz,
  period_end          timestamptz,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'failed', 'uncollectible', 'void')),
  due_at              timestamptz NOT NULL DEFAULT now(),
  attempts            integer NOT NULL DEFAULT 0,
  next_attempt_at     timestamptz,
  charging_since      timestamptz,
  last_error          text,
  provider_charge_ref text,
  paid_at             timestamptz,
  details             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users(id)
);
CREATE INDEX account_invoices_account_idx ON account_invoices (account_id, number DESC);
CREATE INDEX account_invoices_due_idx ON account_invoices (due_at) WHERE status IN ('open', 'failed');
CREATE TRIGGER account_invoices_no_delete BEFORE DELETE ON account_invoices FOR EACH ROW EXECUTE FUNCTION prevent_delete();
ALTER TABLE account_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_invoices_read ON account_invoices FOR SELECT USING (app_is_master(account_id));
CREATE POLICY account_invoices_insert ON account_invoices FOR INSERT WITH CHECK (app_is_account_owner(account_id) AND status = 'open');
GRANT SELECT, INSERT ON account_invoices TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Verificação do cartão à espera da autenticação do banco (3DS). Expira em 30 minutos.
-- ---------------------------------------------------------------------------
CREATE TABLE account_checkouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id),
  purpose       text NOT NULL CHECK (purpose IN ('subscribe', 'card_change')),
  plan          text CHECK (plan IN ('simples', 'max')),
  provider      text NOT NULL,
  challenge_ref text NOT NULL,
  card          jsonb NOT NULL,     -- token do provedor, bandeira, final, validade e titular
  status        text NOT NULL DEFAULT 'requires_action' CHECK (status IN ('requires_action', 'completed', 'failed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL REFERENCES users(id),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);
ALTER TABLE account_checkouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_checkouts_owner ON account_checkouts FOR ALL
  USING (app_is_account_owner(account_id)) WITH CHECK (app_is_account_owner(account_id));
GRANT SELECT, INSERT ON account_checkouts TO fichaclin_app;
GRANT UPDATE (status) ON account_checkouts TO fichaclin_app;

-- ---------------------------------------------------------------------------
-- Avisos do provedor (webhooks): cada evento entra uma vez só (provedor + id do evento).
-- Não são dados de clínica: sem RLS, e a aplicação só insere e marca o resultado.
-- ---------------------------------------------------------------------------
CREATE TABLE payment_webhook_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider     text NOT NULL,
  event_id     text NOT NULL,
  type         text NOT NULL,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  outcome      text,
  UNIQUE (provider, event_id)
);
GRANT SELECT, INSERT ON payment_webhook_events TO fichaclin_app;
GRANT UPDATE (processed_at, outcome) ON payment_webhook_events TO fichaclin_app;

-- Auditoria de um evento da conta em cada clínica dela (rotinas e avisos do provedor: sem pessoa autora).
CREATE FUNCTION billing_audit(p_account uuid, p_action text, p_metadata jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  INSERT INTO public.audit_log (clinic_id, user_id, action, entity, entity_id, metadata)
  SELECT c.id, public.app_user_id(), p_action, 'account', p_account, p_metadata
    FROM public.clinics c WHERE c.account_id = p_account ORDER BY c.created_at, c.id
$$;

-- ---------------------------------------------------------------------------
-- Cartão novo (assinatura ou troca): a conta passa a ser cobrada no cartão. Só o responsável.
-- ---------------------------------------------------------------------------
CREATE FUNCTION billing_card_changed(p_account uuid, p_brand text, p_last4 text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura troca o cartão' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.accounts SET billing_collection = 'card' WHERE id = p_account;
  INSERT INTO public.account_billing_events (account_id, kind, plan, details, created_by)
  VALUES (p_account, 'payment_method_changed', a.plan, jsonb_build_object('brand', p_brand, 'last4', p_last4), public.app_user_id());
END $$;

-- ---------------------------------------------------------------------------
-- Assinatura durante o teste grátis: ativa agora, sem perder os dias. O primeiro período (e a primeira cobrança,
-- na fatura criada pela API) começa no fim do teste. Só o responsável.
-- ---------------------------------------------------------------------------
CREATE FUNCTION billing_activate_after_trial(p_account uuid, p_plan text, p_amount_cents integer)
RETURNS TABLE (period_start timestamptz, period_end timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE a public.accounts%ROWTYPE;
BEGIN
  IF p_plan IS NULL OR p_plan NOT IN ('simples', 'max') THEN
    RAISE EXCEPTION 'Plano desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO a FROM public.accounts WHERE id = p_account AND owner_user_id = public.app_user_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Só o responsável pela assinatura assina' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.billing_status <> 'trial' OR a.trial_ends_at IS NULL OR a.trial_ends_at <= now() THEN
    RAISE EXCEPTION 'A conta não está em teste grátis' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.accounts
     SET billing_status = 'active', suspension_reason = NULL, suspended_at = NULL, plan = p_plan, pending_plan = NULL,
         cancel_at_period_end = false, subscription_requested_at = NULL, subscription_requested_plan = NULL,
         billing_collection = 'card', current_period_start = a.trial_ends_at, current_period_end = a.trial_ends_at + interval '1 month'
   WHERE id = p_account;
  INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details, created_by)
  VALUES (p_account, 'subscription_activated', p_plan, NULL, a.trial_ends_at, a.trial_ends_at + interval '1 month',
          jsonb_build_object('via', 'card', 'firstChargeAt', a.trial_ends_at), public.app_user_id()),
         (p_account, 'cycle_charge', p_plan, p_amount_cents, a.trial_ends_at, a.trial_ends_at + interval '1 month', '{}'::jsonb, public.app_user_id());
  RETURN QUERY SELECT a.trial_ends_at, a.trial_ends_at + interval '1 month';
END $$;

-- ---------------------------------------------------------------------------
-- Reserva uma fatura para cobrar agora (a API, no pedido do responsável): devolve o cartão ativo da conta.
-- Evita duas cobranças simultâneas da mesma fatura (reserva de 10 minutos).
-- ---------------------------------------------------------------------------
CREATE FUNCTION billing_claim_invoice(p_invoice uuid)
RETURNS TABLE (invoice_id uuid, account_id uuid, amount_cents integer, description text, attempts integer, provider text, provider_ref text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.account_invoices i SET charging_since = now()
      FROM public.account_payment_methods m
     WHERE i.id = p_invoice AND public.app_is_account_owner(i.account_id)
       AND i.status IN ('open', 'failed', 'uncollectible')
       AND (i.charging_since IS NULL OR i.charging_since < now() - interval '10 minutes')
       AND m.account_id = i.account_id AND m.active
    RETURNING i.id, i.account_id, i.amount_cents, i.description, i.attempts, m.provider, m.provider_ref
  )
  SELECT * FROM claimed;
END $$;

-- Rotina: reserva as faturas vencidas (e as que chegaram à data da nova tentativa) das contas cobradas no cartão.
-- A assinatura direta (fora do teste) é cobrada na hora, pela API, e não entra aqui.
CREATE FUNCTION billing_claim_due_invoices(p_limit integer)
RETURNS TABLE (invoice_id uuid, account_id uuid, amount_cents integer, description text, attempts integer, provider text, provider_ref text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT i.id FROM public.account_invoices i JOIN public.accounts a ON a.id = i.account_id
     WHERE i.status IN ('open', 'failed') AND i.due_at <= now()
       AND (i.next_attempt_at IS NULL OR i.next_attempt_at <= now())
       AND (i.charging_since IS NULL OR i.charging_since < now() - interval '10 minutes')
       AND a.billing_collection = 'card'
       AND NOT (i.kind = 'subscription' AND a.billing_status <> 'active')
     ORDER BY i.due_at, i.number
     LIMIT p_limit
     FOR UPDATE OF i SKIP LOCKED
  ), claimed AS (
    UPDATE public.account_invoices i SET charging_since = now()
      FROM due, public.account_payment_methods m
     WHERE i.id = due.id AND m.account_id = i.account_id AND m.active
    RETURNING i.id, i.account_id, i.amount_cents, i.description, i.attempts, m.provider, m.provider_ref
  )
  SELECT * FROM claimed;
END $$;

-- ---------------------------------------------------------------------------
-- Resultado de uma cobrança (da API, da rotina ou de um aviso do provedor). Idempotente: fatura paga ou anulada
-- não muda mais. `p_result`: 'paid', 'failed' ou 'pending' (o provedor confirma depois, por aviso).
-- - Paga: registra; a assinatura direta ('subscription') começa agora; a conta suspensa por inadimplência volta a funcionar
--   quando não há mais fatura em aberto com falha.
-- - Falhou: a assinatura direta não começa (fatura anulada). As demais entram na régua: novas tentativas
--   `p_retry_days` dias depois do vencimento; esgotadas, a fatura fica "não cobrada" e a conta é suspensa por
--   inadimplência (somente leitura; nada é apagado).
-- Devolve: paid, pending, declined, retry, suspended ou ignored.
-- ---------------------------------------------------------------------------
CREATE FUNCTION billing_record_charge(p_invoice uuid, p_result text, p_charge_ref text, p_error text, p_retry_days integer[])
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE i public.account_invoices%ROWTYPE; a public.accounts%ROWTYPE; v_attempts integer; v_next timestamptz;
BEGIN
  IF p_result IS NULL OR p_result NOT IN ('paid', 'failed', 'pending') THEN
    RAISE EXCEPTION 'Resultado de cobrança desconhecido' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO i FROM public.account_invoices WHERE id = p_invoice FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fatura não encontrada' USING ERRCODE = 'no_data_found';
  END IF;
  IF i.status IN ('paid', 'void') THEN
    UPDATE public.account_invoices SET charging_since = NULL WHERE id = i.id AND charging_since IS NOT NULL;
    RETURN 'ignored';
  END IF;
  SELECT * INTO a FROM public.accounts WHERE id = i.account_id FOR UPDATE;
  v_attempts := i.attempts + 1;

  IF p_result = 'pending' THEN
    UPDATE public.account_invoices
       SET provider_charge_ref = coalesce(p_charge_ref, provider_charge_ref), charging_since = NULL,
           attempts = v_attempts, next_attempt_at = now() + interval '1 day'
     WHERE id = i.id;
    RETURN 'pending';
  END IF;

  IF p_result = 'paid' THEN
    UPDATE public.account_invoices
       SET status = 'paid', paid_at = now(), attempts = v_attempts, provider_charge_ref = coalesce(p_charge_ref, provider_charge_ref),
           charging_since = NULL, next_attempt_at = NULL, last_error = NULL
     WHERE id = i.id;
    INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, details, created_by)
    VALUES (a.id, 'payment_succeeded', i.plan, i.amount_cents,
            jsonb_build_object('invoice', i.number, 'description', i.description), public.app_user_id());

    IF i.kind = 'subscription' AND a.billing_status <> 'active' AND a.suspension_reason IS DISTINCT FROM 'nonpayment' THEN
      -- Assinatura direta: o primeiro período começa agora.
      UPDATE public.accounts
         SET billing_status = 'active', suspension_reason = NULL, suspended_at = NULL, plan = i.plan, pending_plan = NULL,
             cancel_at_period_end = false, subscription_requested_at = NULL, subscription_requested_plan = NULL,
             billing_collection = 'card', current_period_start = now(), current_period_end = now() + interval '1 month'
       WHERE id = a.id;
      UPDATE public.account_invoices SET period_start = now(), period_end = now() + interval '1 month' WHERE id = i.id;
      INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, period_start, period_end, details, created_by)
      VALUES (a.id, 'subscription_activated', i.plan, NULL, now(), now() + interval '1 month', jsonb_build_object('via', 'card'), public.app_user_id()),
             (a.id, 'cycle_charge', i.plan, i.amount_cents, now(), now() + interval '1 month', '{}'::jsonb, public.app_user_id());
      PERFORM public.billing_audit(a.id, 'account.subscription_activated', jsonb_build_object('via', 'card', 'plan', i.plan));
    ELSIF a.billing_status = 'suspended' AND a.suspension_reason = 'nonpayment'
          AND NOT EXISTS (SELECT 1 FROM public.account_invoices o
                           WHERE o.account_id = a.id AND o.id <> i.id AND o.status IN ('failed', 'uncollectible')) THEN
      UPDATE public.accounts
         SET billing_status = 'active', suspension_reason = NULL, suspended_at = NULL,
             current_period_start = CASE WHEN current_period_end IS NULL OR current_period_end <= now() THEN now() ELSE current_period_start END,
             current_period_end = CASE WHEN current_period_end IS NULL OR current_period_end <= now() THEN now() + interval '1 month' ELSE current_period_end END
       WHERE id = a.id;
      INSERT INTO public.account_billing_events (account_id, kind, plan, details, created_by)
      VALUES (a.id, 'reactivated', a.plan, jsonb_build_object('invoice', i.number), public.app_user_id());
      PERFORM public.billing_audit(a.id, 'account.reactivated', jsonb_build_object('invoice', i.number));
    END IF;
    RETURN 'paid';
  END IF;

  -- Falhou.
  INSERT INTO public.account_billing_events (account_id, kind, plan, amount_cents, details, created_by)
  VALUES (a.id, 'payment_failed', i.plan, i.amount_cents,
          jsonb_build_object('invoice', i.number, 'attempt', v_attempts, 'reason', left(coalesce(p_error, ''), 200)), public.app_user_id());
  IF i.kind = 'subscription' AND a.billing_status <> 'active' AND a.suspension_reason IS DISTINCT FROM 'nonpayment' THEN
    UPDATE public.account_invoices
       SET status = 'void', attempts = v_attempts, last_error = left(p_error, 200), charging_since = NULL, next_attempt_at = NULL
     WHERE id = i.id;
    RETURN 'declined';
  END IF;
  IF v_attempts <= coalesce(array_length(p_retry_days, 1), 0) THEN
    v_next := greatest(now() + interval '1 hour', i.due_at + make_interval(days => p_retry_days[v_attempts]));
    UPDATE public.account_invoices
       SET status = 'failed', attempts = v_attempts, last_error = left(p_error, 200), charging_since = NULL, next_attempt_at = v_next
     WHERE id = i.id;
    RETURN 'retry';
  END IF;
  UPDATE public.account_invoices
     SET status = 'uncollectible', attempts = v_attempts, last_error = left(p_error, 200), charging_since = NULL, next_attempt_at = NULL
   WHERE id = i.id;
  IF a.billing_status = 'active' THEN
    UPDATE public.accounts SET billing_status = 'suspended', suspension_reason = 'nonpayment', suspended_at = now() WHERE id = a.id;
    INSERT INTO public.account_billing_events (account_id, kind, plan, details, created_by)
    VALUES (a.id, 'suspended_nonpayment', a.plan, jsonb_build_object('invoice', i.number), public.app_user_id());
    PERFORM public.billing_audit(a.id, 'account.suspended_nonpayment', jsonb_build_object('invoice', i.number));
  END IF;
  RETURN 'suspended';
END $$;

-- ---------------------------------------------------------------------------
-- Virada do ciclo (migração 018), agora com a fatura da mensalidade para as contas cobradas no cartão.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION roll_account_periods(p_simples_cents integer, p_max_cents integer, p_extra_clinic_cents integer, p_included_clinics integer)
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
      IF r.billing_collection = 'card' AND v_amount > 0 THEN
        INSERT INTO public.account_invoices (account_id, kind, plan, description, amount_cents, period_start, period_end, due_at, details)
        VALUES (r.id, 'cycle', v_plan, 'Mensalidade do plano ' || initcap(v_plan), v_amount, v_start, v_end, v_start,
                jsonb_build_object('extraClinics', v_extra));
      END IF;
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION billing_audit(uuid, text, jsonb),
                       billing_card_changed(uuid, text, text),
                       billing_activate_after_trial(uuid, text, integer),
                       billing_claim_invoice(uuid),
                       billing_claim_due_invoices(integer),
                       billing_record_charge(uuid, text, text, text, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_card_changed(uuid, text, text),
                          billing_activate_after_trial(uuid, text, integer),
                          billing_claim_invoice(uuid),
                          billing_claim_due_invoices(integer),
                          billing_record_charge(uuid, text, text, text, integer[]) TO fichaclin_app;

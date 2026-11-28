-- Endurecimento (auditoria de 28/11/2026 — docs/produto/AUDITORIA-E-PLANO.md, S4).

-- ---------------------------------------------------------------------------
-- REQ-07: cadeia de hash da auditoria correta sob concorrência.
-- Antes, o id (bigserial) e o horário eram definidos ANTES de o gatilho obter o lock do consultório.
-- Duas transações simultâneas podiam gravar ids fora da ordem da cadeia, e a verificação (que segue
-- a ordem do id) acusava adulteração inexistente. Agora id e horário são atribuídos depois do lock:
-- a ordem do id passa a ser exatamente a ordem da cadeia.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.clinic_id::text, 0));
  NEW.id := nextval('audit_log_id_seq');
  NEW.created_at := clock_timestamp();
  SELECT hash INTO NEW.prev_hash FROM audit_log
   WHERE clinic_id = NEW.clinic_id ORDER BY id DESC LIMIT 1;
  NEW.hash := audit_row_hash(NEW.prev_hash, NEW);
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- REQ-05/REQ-07: TRUNCATE também é proibido nas tabelas com guarda obrigatória
-- (os gatilhos por linha não disparam em TRUNCATE). O papel da aplicação já não tem esse privilégio;
-- isto protege contra um comando acidental do papel dono.
-- ---------------------------------------------------------------------------
CREATE FUNCTION prevent_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE proibido em % (dados com guarda obrigatória)', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patients', 'patient_consents', 'anamnesis_templates', 'anamnesis_responses',
                           'clinical_entries', 'audit_log', 'legal_acceptances', 'support_tickets',
                           'support_ticket_events', 'agenda_events'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate()',
                   t || '_no_truncate', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Função SECURITY DEFINER com search_path fechado (pg_temp por último): evita que objetos temporários
-- criados pelo papel da aplicação sejam resolvidos antes dos do esquema público.
-- ---------------------------------------------------------------------------
ALTER FUNCTION purge_access_log() SET search_path = pg_catalog, public, pg_temp;

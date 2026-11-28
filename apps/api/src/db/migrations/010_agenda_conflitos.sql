-- Agenda: prevenção de conflito de horário garantida pelo banco (auditoria de 28/11/2026 — W4).
--
-- Regras:
--   - o MESMO PROFISSIONAL não pode ter dois compromissos sobrepostos;
--   - o MESMO PACIENTE também não (não está em duas cadeiras ao mesmo tempo);
--   - profissionais diferentes não se bloqueiam; sem profissional, só a regra do paciente vale;
--   - bloqueiam: agendado, confirmado e concluído. Cancelado e "faltou" liberam o horário;
--   - lembrete não ocupa horário.
-- Um lock por consultório serializa as gravações da agenda, então duas pessoas não reservam o mesmo
-- horário ao mesmo tempo. Compromissos antigos já sobrepostos não são alterados; a regra vale
-- para o que for criado ou remarcado daqui em diante.

CREATE FUNCTION agenda_blocks(kind text, status text) RETURNS boolean LANGUAGE sql IMMUTABLE AS
$$ SELECT kind <> 'lembrete' AND status IN ('agendado', 'confirmado', 'concluido') $$;

CREATE FUNCTION agenda_check_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record;
BEGIN
  IF NOT agenda_blocks(NEW.kind, NEW.status) THEN
    RETURN NEW;
  END IF;
  -- Mudança que não afeta ocupação (ex.: agendado → confirmado, título, observação).
  IF TG_OP = 'UPDATE' AND agenda_blocks(OLD.kind, OLD.status)
     AND NEW.starts_at = OLD.starts_at AND NEW.ends_at = OLD.ends_at
     AND NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id
     AND NEW.patient_id IS NOT DISTINCT FROM OLD.patient_id THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.clinic_id::text, 2));

  IF NEW.professional_id IS NOT NULL THEN
    SELECT e.id INTO c FROM agenda_events e
     WHERE e.clinic_id = NEW.clinic_id AND e.professional_id = NEW.professional_id AND e.id <> NEW.id
       AND agenda_blocks(e.kind, e.status) AND e.starts_at < NEW.ends_at AND e.ends_at > NEW.starts_at
     ORDER BY e.starts_at LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'O profissional já tem um compromisso neste horário.'
        USING ERRCODE = 'exclusion_violation', DETAIL = 'professional:' || c.id;
    END IF;
  END IF;

  IF NEW.patient_id IS NOT NULL THEN
    SELECT e.id INTO c FROM agenda_events e
     WHERE e.clinic_id = NEW.clinic_id AND e.patient_id = NEW.patient_id AND e.id <> NEW.id
       AND agenda_blocks(e.kind, e.status) AND e.starts_at < NEW.ends_at AND e.ends_at > NEW.starts_at
     ORDER BY e.starts_at LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'O paciente já tem um compromisso neste horário.'
        USING ERRCODE = 'exclusion_violation', DETAIL = 'patient:' || c.id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER agenda_conflict BEFORE INSERT OR UPDATE ON agenda_events
  FOR EACH ROW EXECUTE FUNCTION agenda_check_conflict();

CREATE INDEX agenda_events_professional_idx ON agenda_events (clinic_id, professional_id, starts_at) WHERE professional_id IS NOT NULL;
CREATE INDEX agenda_events_patient_idx ON agenda_events (clinic_id, patient_id, starts_at) WHERE patient_id IS NOT NULL;

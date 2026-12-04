-- "Fale conosco" do site institucional (decisão de produto de 04/12/2026).
--
-- O site é público: quem escreve ainda não tem conta. A mensagem (nome, e-mail, telefone e texto) é gravada aqui
-- para a equipe do Fichaclin responder, e some sozinha depois do prazo de guarda (LGPD: só o necessário, pelo
-- tempo necessário).
--
-- - O papel da aplicação só INSERE: não lê, não altera e não apaga. Quem lê é a equipe, pelo papel dono
--   (comando site:contacts).
-- - A limpeza do que passou do prazo é feita pela função abaixo, chamada pela rotina periódica da API.

CREATE TABLE site_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  email       text NOT NULL CHECK (char_length(email) BETWEEN 5 AND 254),
  phone       text CHECK (phone IS NULL OR char_length(phone) BETWEEN 8 AND 30),
  message     text NOT NULL CHECK (char_length(message) BETWEEN 10 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  handled_at  timestamptz
);
CREATE INDEX site_contacts_pending ON site_contacts (created_at) WHERE handled_at IS NULL;

ALTER TABLE site_contacts ENABLE ROW LEVEL SECURITY;
-- Sem política de leitura: para o papel da aplicação a tabela é só de entrada.
CREATE POLICY site_contacts_insert ON site_contacts FOR INSERT TO fichaclin_app WITH CHECK (handled_at IS NULL);
GRANT INSERT (name, email, phone, message) ON site_contacts TO fichaclin_app;

CREATE FUNCTION purge_site_contacts(p_days integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF p_days IS NULL OR p_days < 30 THEN
    RAISE EXCEPTION 'Prazo de guarda inválido' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM public.site_contacts WHERE created_at < now() - make_interval(days => p_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION purge_site_contacts(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_site_contacts(integer) TO fichaclin_app;

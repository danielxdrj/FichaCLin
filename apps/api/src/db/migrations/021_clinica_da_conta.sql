-- A conta é a CLÍNICA (decisão de produto de 05/12/2026).
--
-- Até aqui a conta era "quem contrata" e as "clínicas" eram os lugares de atendimento. O modelo correto é:
--   clínica (a empresa, uma conta) → unidades da clínica → pessoas com acesso a cada unidade.
-- A tabela clinics continua sendo a dos lugares de atendimento (agora chamados de UNIDADES nas telas); os nomes
-- internos não mudam, para não mexer no isolamento (RLS) nem nos endereços da API.
--
-- Os dados cadastrais da clínica (razão social, CNPJ, contatos, endereço e responsável técnico) passam a existir
-- também na conta. Cada unidade mantém os próprios dados (endereço, telefone, CNPJ da filial, se houver).
-- Para as contas que já existem, os dados da clínica vêm da unidade mais antiga.

ALTER TABLE accounts
  ADD COLUMN legal_name      text,
  ADD COLUMN cnpj            text,
  ADD COLUMN phone           text,
  ADD COLUMN email           text,
  ADD COLUMN address         jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN tech_lead_name  text,
  ADD COLUMN tech_lead_cro   text;

UPDATE accounts a
   SET legal_name = c.legal_name, cnpj = c.cnpj, phone = c.phone, email = c.email, address = c.address,
       tech_lead_name = c.tech_lead_name, tech_lead_cro = c.tech_lead_cro
  FROM (SELECT DISTINCT ON (account_id) account_id, legal_name, cnpj, phone, email, address, tech_lead_name, tech_lead_cro
          FROM clinics ORDER BY account_id, created_at, id) c
 WHERE c.account_id = a.id;

-- O Master edita os dados da clínica (a política accounts_master já restringe a linha aos Masters da conta).
GRANT UPDATE (legal_name, cnpj, phone, email, address, tech_lead_name, tech_lead_cro) ON accounts TO fichaclin_app;

# ADR-003 — Painel interno do Fichaclin e acesso do suporte ao ambiente do cliente

- **Data:** 28/11/2026
- **Status:** Proposta — **aguarda decisão** (não implementada; ver docs/produto/AUDITORIA-E-PLANO.md, W7)
- **Requisitos de origem:** REQ-07, REQ-22, REQ-26, REQ-30 ([matriz](../conformidade/MATRIZ.md))

## Contexto

Os consultórios já abrem chamados e sugestões (tela Suporte), mas a equipe do Fichaclin não tem onde responder,
mudar a situação, priorizar nem agrupar sugestões. A autorização de acesso do suporte (REQ-30) é hoje **só um
registro com prazo**: não existe mecanismo que dê acesso de fato.

As duas necessidades exigem um **novo nível de privilégio**: alguém de fora dos consultórios enxergando dados
de vários consultórios. Num sistema com dados de saúde e isolamento por RLS, isso não pode ser improvisado
(ex.: um "usuário mestre" vinculado a todos os consultórios, ou um parâmetro que desligue o RLS).

## Decisão proposta

### 1. Área da equipe separada da área dos consultórios

| Item | Proposta |
|---|---|
| Identidade | Tabela própria `staff_users` (não reaproveita `users`), com 2FA **obrigatório** desde o primeiro acesso e conta criada só por CLI |
| Sessão | Cookie próprio (`fc_staff`, `Path=/api/staff`), prazo curto (4 h) e revogação; rate limit próprio |
| Interface | Endereço separado (`/equipe`), sem link a partir da área dos consultórios |
| Banco | **Papel de banco próprio** `fichaclin_staff`, com uma segunda conexão na API |

### 2. O que o papel `fichaclin_staff` alcança (e o que não alcança)

- **Pode ler:** `clinics` (sem `feature_overrides` sensíveis a contrato, se for o caso), contagens agregadas por
  consultório (pacientes, usuários; via função `SECURITY DEFINER` que devolve só números), `support_tickets`,
  `support_ticket_events`, `support_grants`.
- **Pode gravar:** eventos e situação de chamados (`support_ticket_events`, `support_tickets.status/priority`),
  tópicos de sugestão (tabelas novas `suggestion_topics` e `suggestion_links`) e novidades do produto
  (`product_updates`, lida pelos consultórios).
- **Não tem GRANT** em `patients`, `patient_consents`, `anamnesis_*`, `clinical_entries`, `agenda_events`,
  `audit_log` (leitura), `users` (dados pessoais além de nome do autor do chamado). Mesmo com um erro de código,
  o banco recusa: a separação é por privilégio, não só por filtro.
- Políticas RLS `TO fichaclin_staff` nas tabelas de suporte (`USING (true)`), sem tocar nas políticas atuais
  do papel `fichaclin_app`.

### 3. Rastreabilidade

- Toda ação da equipe gera evento na **auditoria do consultório** envolvido (`support.staff_reply`,
  `support.staff_status`), com o identificador do operador (coluna nova `audit_log.staff_id`, incluída no hash
  da cadeia em uma versão nova da função de hash).
- `support_ticket_events.author_id` passa a aceitar autor da equipe (`author_staff_id`, com CHECK de exatamente
  um autor). Na tela do consultório, a resposta aparece como "Equipe Fichaclin · <nome>".

### 4. Central de sugestões (sem IA nesta etapa)

`suggestion_topics` (título, categoria, situação: nova → em avaliação → planejada → em desenvolvimento →
lançada / não planejada, histórico de mudanças) e `suggestion_links` (tópico ↔ chamado). A contagem de
consultórios interessados é `count(DISTINCT clinic_id)` dos chamados ligados. Quando um tópico for lançado, a
equipe publica uma novidade (`product_updates`) que aparece para os consultórios. A estrutura permite, no
futuro, sugerir agrupamentos automaticamente sem mudar o modelo.

### 5. Acesso efetivo do suporte ao ambiente do cliente (REQ-30) — **não implementar sem nova decisão**

Se for necessário ver a tela do cliente para resolver um chamado, a proposta é **sem impersonação**:

- só dentro de uma autorização ativa (dono concede, com prazo de até 72 h e motivo);
- **somente leitura** e sem dado clínico por padrão (escopo "cadastro e agenda"); escopo clínico só se o dono
  marcar explicitamente, por autorização separada;
- sessão do operador com `app.clinic_id` do consultório e papel de banco `fichaclin_support_ro` com GRANT só de
  SELECT nas tabelas do escopo;
- cada leitura auditada na trilha do consultório (`support.access_view`), visível ao dono em tempo real;
- revogação imediata encerra a sessão do operador.

Este item envolve acesso a dado de saúde por terceiros: depende também de validação jurídica (DPA, REQ-02/REQ-30).

## Consequências

- **Prós:** responde chamados e organiza sugestões sem enfraquecer o isolamento; a separação é verificável em
  teste de banco (o papel da equipe não consegue ler `clinical_entries`).
- **Contras:** uma segunda credencial de banco na API (`STAFF_DB_PASSWORD`) e uma área nova para manter.
  Estimativa: 3 a 5 dias de desenvolvimento com testes (MVP: login da equipe, fila de chamados, resposta,
  situação e prioridade, visão por consultório e tópicos de sugestão).
- **Enquanto isso:** a equipe responde chamados por SQL/CLI (inserindo `support_ticket_events`), o que não é
  recomendado além do piloto.

## Decisões pedidas

1. Aprovar a área da equipe com papel de banco próprio (itens 1 a 4).
2. Decidir se o acesso efetivo ao ambiente do cliente (item 5) entra no produto, e com qual escopo.

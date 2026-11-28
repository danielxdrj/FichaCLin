# Fichaclin: auditoria e plano técnico

> Etapas 1 e 2 do trabalho de evolução do produto. Base: código da branch `feat/fichaclin-saas-product-evolution`
> (igual a `main` em `a9c0748`) em 28/11/2026, conferido arquivo a arquivo. A ficha técnica de 27/11
> (`docs/produto/FICHA-TECNICA.md`) foi usada só como ponto de partida.
>
> Legenda: **[C]** confirmado no código · **[H]** hipótese, depende de teste em execução · **[R]** recomendação.
> Este documento não declara conformidade legal.

---

## 1. Diagnóstico (Etapa 1)

### 1.1 O que já está bem construído e deve ser preservado

- **Isolamento por consultório no banco.** Toda tabela de consultório tem RLS com `USING` e `WITH CHECK`. A API usa o papel `fichaclin_app`, sem `BYPASSRLS` e sem ser dono das tabelas. O contexto (`app.clinic_id`) é definido com `set_config(..., true)` dentro da transação, então não vaza entre conexões do pool.
- **Imutabilidade garantida pelo banco.** Gatilhos impedem apagar pacientes, prontuário, anamneses, consentimentos, agenda, chamados e auditoria, e travam o registro clínico assinado.
- **Integridade.** Assinatura com hash SHA-256 sobre JSON canônico, verificação de integridade e cadeia de hash na auditoria.
- **Regras de produto.** Consultório suspenso só lê e exporta; consentimentos são versionados e só recebem inserções; responsável legal para menores; anamnese versionada.
- **Segurança básica.** argon2id, token de sessão guardado só como hash, cabeçalho anti-CSRF nas escritas, CSP restritiva, front e API na mesma origem.
- **Testes.** Cerca de 50 testes cobrem domínio, API e banco (RLS em `patients`, imutabilidade, cadeia de auditoria).

### 1.2 P0: segurança, isolamento, integridade e operação

| # | Achado | Evidência | Situação |
|---|---|---|---|
| S1 | **Um consultório consegue entrar em outro.** O dono define a senha inicial dos usuários. Se outro consultório adiciona o mesmo e-mail, a conta é vinculada sem aviso e a senha enviada é descartada. Como ninguém consegue trocar a senha, o primeiro dono entra como o dentista no segundo consultório. Além disso, o dono descobre se um e-mail tem conta, com nome, CRO e situação do 2FA. | `routes/users.ts:43-61`; não existe rota de troca de senha | [C] Crítico |
| S2 | **A API recebe a credencial do dono do banco**, que é superusuário (`POSTGRES_USER`), e a exige em produção. Se a API for comprometida, quem a controla ignora o RLS e os gatilhos. | `config.ts:22-23`; `docker-compose.yml:15-23,58` | [C] Alto |
| S3 | **O bloqueio por tentativas pode ser furado.** O contador de falhas é lido e regravado (não é atômico), então tentativas em paralelo passam do limite de 5. Não existe limite de requisições. | `routes/auth.ts:33-43` | [C] Alto |
| S4 | **A cadeia de auditoria bifurca sob concorrência.** O `id` é sorteado antes de o gatilho pegar o lock do consultório. Com isso a verificação acusa adulteração que não houve. Também não há proteção contra `TRUNCATE`. | `001_schema.sql:252,276-296` | [C] Alto |
| S5 | **Dez acessos simultâneos travam a API.** `GET /api/clinic` usa uma segunda conexão do pool enquanto a transação segura a primeira. O pool não tem timeout. | `routes/clinic.ts:23-33`; `db/pool.ts:10` | [C] Médio |
| S6 | **Exportação.** Exige só `export` (a recepção com essa permissão leva dado clínico). O CSV aceita fórmulas do Excel. As rotas são GET e podem ser disparadas por um link de outro site. A exportação em lote segura o lock da auditoria do consultório durante todo o processamento e monta o ZIP em memória dentro da transação. | `routes/export.ts:68-74,77,88-142` | [C] Médio |
| S7 | **2FA.** O segredo fica em texto claro. O mesmo código pode ser reutilizado dentro da janela de cerca de 90 s. Não há códigos de recuperação. Ativar ou desativar o 2FA não encerra as outras sessões. | `services/totp.ts`; `routes/auth.ts:190-249` | [C] Médio |
| S8 | **O log do Caddy grava a busca de pacientes** (`?q=` com nome, CPF ou telefone). | `deploy/Caddyfile:139-148` | [C] Médio |
| S9 | **O backup diário pode falhar sem avisar.** No laço, `run_once \|\| log` anula o `set -e`: um `pg_dump`, `age` ou `rclone` com erro é registrado como sucesso. O `.partial` sem criptografia pode ficar no disco. Não há sinal de saúde. O compose de produção repassa `BACKUP_ALLOW_PLAINTEXT`. | `deploy/backup.sh:26-60`; `docker-compose.yml:97` | [C] Crítico |
| S10 | **Não há recuperação de desastre documentada.** Num cluster novo a restauração falha, porque o papel `fichaclin_app` não vem no dump. | `deploy/restore.sh` | [C] por análise; teste de restauração na Etapa 4 |
| S11 | **O fim do teste grátis não é aplicado em lugar nenhum.** `requireWritable` só olha `suspended`. | `http/context.ts:117-121` | [C] Alto (operação) |
| S12 | **O cadastro funciona sem Termos publicados** e registra aceite de nada. Os documentos só existem no seed de desenvolvimento. | `routes/auth.ts:118-124`; `db/seed.ts:84-86` | [C] Médio |
| S13 | **O papel da aplicação pode alterar `billing_status`, `plan` e `trial_ends_at`** (UPDATE na tabela inteira). | `001_schema.sql:349` | [C] Médio |
| S14 | `PATCH /api/memberships/:id` não filtra pelo consultório. Só o `WITH CHECK` do RLS impede alterar o vínculo do próprio usuário em outro consultório. | `routes/users.ts:78-81` | [C] Baixo |
| S15 | Erros do banco expõem nomes de políticas e tabelas. | `server.ts:72-74` | [C] Baixo |
| S16 | Campos de texto livre sem limite de tamanho, e listas sem paginação. | schemas Zod | [C] Baixo |
| S17 | O CLI `user:create` dá papel de dono em **todos** os consultórios, promove e reativa vínculos, e não registra auditoria. | `cli/create-user.ts:92-100` | [C] Alto em produção |
| S18 | É possível registrar anamnese de paciente inativo; evolução e odontograma recusam. | `routes/anamnesis.ts` (POST) | [C] Baixo |
| S19 | **Clique duplo duplica registros imutáveis**: anamnese, odontograma e evolução assinada. | `AnamnesisTab.tsx`, `OdontogramTab.tsx`, `HistoryTab.tsx` | [C] Médio |
| S20 | A recepção vê a "Última visita" calculada a partir de registros clínicos. | `routes/patients.ts:69` | [C] Baixo |
| S21 | O healthcheck grava uma linha em `access_log` a cada 15 s. | `server.ts:47-56` | [C] Baixo |
| S22 | `withTenant` devolve ao pool uma conexão cujo ROLLBACK falhou. | `db/tenant.ts:25-29` | [C] Baixo |

### 1.3 P1: produto e experiência

- **Não há painel inicial.** A entrada é a lista de pacientes e nada mostra o dia do consultório.
- **Não há primeiros passos.** Um consultório novo cai numa lista vazia, sem orientação.
- **Identidade visual.**
  - Os tokens cobrem só cores e dois raios; faltam escalas de tipografia, espaçamento, sombra e movimento.
  - A fonte "Inter" é declarada, mas não carregada.
  - Há 127 estilos inline e regras de CSS duplicadas.
  - A marca é um "F" provisório.
  - Contraste abaixo do mínimo em textos secundários (2,8 a 3,1:1), no botão primário do tema escuro (3,85:1), nas bordas de campo (1,5:1) e no subtítulo do login (1,95:1).
- **Estados e feedback.**
  - Várias telas mostram "Nenhum…" enquanto carregam.
  - O aviso de sucesso muda de tela para tela.
  - Erros travam a ficha ou somem.
  - Os modais não prendem o foco; na confirmação o foco cai no botão destrutivo; clicar fora descarta o que foi digitado.
- **Odontograma.**
  - Arcadas com 682 px fixos: corta dentes no celular e no tablet.
  - A situação do dente aparece só pela cor.
  - Não dá para remover um procedimento nem marcá-lo como realizado.
- **Agenda.**
  - Não há verificação de conflito.
  - O paciente é escolhido num `select` com todos os pacientes, pelo nome civil.
  - O término não acompanha o início.
- **Pacientes.** A busca ignora o nome social e não normaliza CPF ou telefone com e sem máscara. Não há máscara de digitação.
- **Conta.**
  - Não existe troca de senha, recuperação de senha nem tela "Minha conta".
  - O CRO não pode ser incluído depois do cadastro.
  - O seletor de consultório aparece mesmo para quem tem um só.
- **Usuários.** O dono define e entrega a "senha inicial" (é a causa do S1). Não há convite.
- **Plano e teste.** O topo mostra "Período de teste" sem os dias restantes e não há aviso perto do fim.
- **Suporte.** A tela diz que a equipe responde "por aqui", mas não existe painel interno para responder.
- **Personalização.** Não há logotipo nem cor do consultório, e o documento exportado sai sem logotipo.

### 1.4 P2: evolução futura (não implementar agora)

- **Dentição decídua (viabilidade).**
  - O conteúdo do odontograma já aceita qualquer chave de dois dígitos (`^\d{2}$`, `routes/clinical.ts:14`). Os dentes decíduos da FDI (51–55, 61–65, 71–75, 81–85) caberiam **sem mudar o banco**.
  - Falta definir:
    - se a mesma ficha mostra dentição mista ou se é preciso alternar;
    - como validar números por dentição;
    - como exibir registros antigos, que são todos permanentes e continuam válidos.
  - Recomendação: um campo `dentition: 'permanent' | 'deciduous' | 'mixed'` no conteúdo, opcional e com padrão `permanent`, para manter a compatibilidade.
- **Demais itens:** anexos, fotos e radiografias (exigem armazenamento criptografado e ampliação do backup); lembretes automáticos e WhatsApp; portal do paciente; agendamento online; financeiro, orçamentos e convênios; prescrição digital; inteligência artificial.

### 1.5 Infraestrutura e conformidade

- **Matriz de conformidade (36 requisitos).**
  - 22 com o controle técnico implementado, 8 deles com ressalva.
  - 7 parciais, 4 pendentes e 1 divergente (2FA opcional).
  - 9 dependem de validação jurídica.
- **Maiores riscos para um piloto com dados reais:**
  - Termos, Política e DPA ainda em rascunho;
  - encarregado de dados (DPO) fictício;
  - criptografia de disco e datacenter no Brasil sem confirmação;
  - nenhum plano de resposta a incidentes;
  - storage do backup não contratado;
  - o S9.

---

## 2. Plano técnico (Etapa 2)

Ordem de execução: W1 → W2 → W3 → W4 → W5 → W6. O W7 depende de decisão. As mudanças ficam na árvore de trabalho; nada é commitado sem pedido.

### W1. P0 do backend: segurança, isolamento e auditoria

- **Rate limit sem serviço novo.** Contadores em memória por IP e por conta nas rotas de login, cadastro, 2FA, recuperação de senha, convites, exportação e verificação da auditoria, mais um limite geral por IP. Basta para uma VPS com uma réplica. Com várias réplicas, o próximo passo é o Postgres, não o Redis.
- **Bloqueio por tentativas atômico.** `UPDATE ... SET failed_logins = failed_logins + 1 ... RETURNING`.
- **Cabeçalho `x-fichaclin` exigido em toda chamada `/api`,** inclusive GET (menos `/api/health`). Isso fecha a exportação disparada por navegação a partir de outro site.
- **Cadeia de auditoria.** O gatilho passa a atribuir `id` e `created_at` **depois** do lock. Gatilhos `BEFORE TRUNCATE` nas tabelas imutáveis. Teste de concorrência.
- **Pool e conexões.** Corrige o `GET /api/clinic`. Adiciona `connectionTimeoutMillis`, `statement_timeout`, `idle_in_transaction_session_timeout` e `release(err)`.
- **Exportação.**
  - exige também `clinical:read`;
  - neutraliza fórmulas no CSV;
  - coleta os dados primeiro e grava toda a auditoria de uma vez no fim da transação;
  - monta o ZIP fora da transação.
- **Erros do banco** traduzidos em mensagens neutras: 42501 do RLS, 23505, 23503 e 22P02.
- **Limites (`max`)** nos textos livres e na busca.
- **Pequenas correções.**
  - Filtro de consultório no `PATCH /memberships`.
  - Anamnese recusada para paciente inativo.
  - "Última visita" sem dado clínico para a recepção.
  - `/api/health` fora do `access_log`.
- **Cadastro bloqueado** se Termos e Política não estiverem publicados.
- **A API deixa de receber a credencial do dono do banco.**
  - Configuração separada para `migrate`, seed e CLI.
  - Checagem no início: em produção a API não sobe com papel superusuário, com BYPASSRLS ou dono das tabelas.
  - Não vou ligar `FORCE ROW LEVEL SECURITY`. O dono atual é superusuário, então ele não teria efeito. Num RDS faria o `pg_dump` e o seed falharem.
- **CLI `user:create`.** Exige `--clinic`, não promove nem reativa vínculo sem `--force` e registra auditoria.
- **Arquivos:** `server.ts`, `config.ts`, `db/pool.ts`, `db/tenant.ts`, `http/context.ts`, `routes/{auth,users,clinic,export,patients,anamnesis}.ts`, novo `services/rate-limit.ts`, `cli/create-user.ts`, `docker-compose.yml`.
- **Migração:** `007_endurecimento.sql` (gatilho de auditoria e TRUNCATE).
- **Testes:**
  - rate limit e bloqueio sob concorrência;
  - cadeia de auditoria com inserções paralelas;
  - CSV com fórmula;
  - exportação sem `clinical:read`;
  - GET sem cabeçalho;
  - acesso cruzado em todas as rotas de prontuário (`/entries`, `/odontogram`, `/anamnesis`, `/export`, `PUT/sign/addendum/verify`) e no `PATCH /memberships`;
  - RLS no banco para todas as tabelas de consultório.
- **Risco.** O cabeçalho exigido em GET quebra qualquer cliente que acesse a API sem o front. Hoje não existe nenhum.

### W2. Contas: convite, senha, recuperação e 2FA

- **Convite no lugar da "senha inicial" (corrige o S1).**
  - O dono gera um link de convite de uso único: papel, e-mail, validade de 7 dias e só o hash guardado.
  - Quem já tem conta entra e aceita. Quem não tem cria a própria senha.
  - O dono nunca conhece a senha e nada é vinculado sem aceite. A resposta é a mesma exista ou não uma conta com aquele e-mail.
  - Vínculos existentes não mudam.
- **Minha conta.** Trocar senha (exige a atual e encerra as outras sessões e os dispositivos lembrados) e editar nome e CRO.
- **Recuperação de senha.**
  - Tokens de uso único, aleatórios, válidos por 1 h, guardados como hash.
  - Resposta igual para qualquer e-mail, com rate limit.
  - A redefinição encerra todas as sessões.
  - **Não há provedor de e-mail no projeto.** A estrutura fica pronta (interface `Mailer`); sem provedor, a tela diz que a recuperação é feita pelo suporte. O CLI `user:reset-link` gera um link de uso único para o suporte entregar por um canal verificado. Nada é simulado.
- **2FA.**
  - Segredo cifrado com AES-256-GCM, com chave em variável de ambiente e identificador de chave para rotação. Segredos antigos em texto claro continuam aceitos e são migrados no próximo uso.
  - Anti-reuso por passo de tempo.
  - 10 códigos de recuperação de uso único.
  - Ativar ou desativar o 2FA encerra as outras sessões.
- **Migração:** `008_contas.sql` (`clinic_invitations`, `password_reset_tokens`, `mfa_recovery_codes`, `users.totp_last_step`), com RLS no que é de consultório.
- **Testes:** convite (criar, aceitar, recusar, expirar, e-mail divergente, outro consultório), troca e redefinição de senha (sessões encerradas, token reutilizado, expirado), anti-reuso do TOTP, códigos de recuperação e criptografia com segredo antigo.
- **Decisão humana:** escolher o provedor de e-mail (credenciais externas). Fica documentado como pendência operacional.

### W3. SaaS: recursos por plano, ciclo do teste e personalização

- **Recursos contratados** (`domain/entitlements.ts`).
  - Catálogo central de recursos. Os essenciais (prontuário, agenda, exportação, segurança e auditoria) **nunca** são bloqueáveis.
  - Os demais são extras: hoje só personalização visual, e entram outros quando forem decididos.
  - Sobrescritas por consultório ficam em `clinics.feature_overrides`, que só o operador altera.
  - O backend valida com `requireFeature()`; a interface só reflete.
  - Se a situação não puder ser determinada, os extras ficam desligados e o essencial continua disponível.
  - Não invento planos, preços nem limites: `plan` continua como está (`essencial`).
- **Ciclo do teste.**
  - A situação efetiva é calculada a cada requisição no banco: teste vencido = somente leitura. Isso é idempotente e não depende de fuso.
  - Uma rotina `expire_trials()` (`SECURITY DEFINER`) roda na API a cada 15 min com lock consultivo. Ela grava `suspended` com motivo `trial_expired`, uma única vez, com auditoria.
  - Mensagens diferentes para "teste encerrado" e "suspenso por inadimplência".
  - Dias restantes no topo, aviso nos últimos 2 dias e caminho para contratar pelo suporte.
  - Não defino retenção de dados após o fim: é decisão jurídica.
- **Permissão de UPDATE por coluna em `clinics`.** O papel da aplicação deixa de alterar `billing_status`, `plan`, `trial_ends_at` e `feature_overrides`.
- **Personalização.**
  - Logotipo PNG, JPEG ou WebP (sem SVG), até 512 KB, conferido pelo conteúdo do arquivo.
  - Guardado em `clinic_branding` (bytea, com RLS). Assim entra no backup e não depende de disco do container.
  - Cor de destaque escolhida numa paleta controlada, com contraste conferido nos temas claro e escuro.
  - O logotipo aparece no menu e no prontuário exportado. Quem não personalizar mantém o visual padrão.
- **Migração:** `009_saas.sql`.
- **Testes:**
  - `entitlements` (unidade);
  - teste vencido bloqueia escrita e mantém leitura e exportação;
  - `expire_trials` idempotente e concorrente;
  - logotipo: tipo, tamanho, isolamento entre consultórios e recurso desligado;
  - o papel da aplicação não altera colunas de cobrança.
- **Decisão humana:** um teste vencido vira `suspended` com motivo `trial_expired`, mantendo as 3 situações atuais. Se preferirem uma 4ª situação, é uma troca simples.

### W4. Agenda e painel inicial

- **Conflito de horário no banco.**
  - Um gatilho com lock por consultório verifica a sobreposição, o que serializa gravações simultâneas sem condição de corrida.
  - Regras:
    - o **mesmo profissional** não pode ter dois compromissos sobrepostos;
    - o **mesmo paciente** também não;
    - **profissionais diferentes não se bloqueiam**;
    - sem profissional informado, vale só a regra do paciente;
    - só bloqueiam compromissos agendados, confirmados ou concluídos; lembretes não bloqueiam;
    - compromissos cancelados e faltas liberam o horário.
  - A API responde 409 com o compromisso em conflito, e a interface avisa antes de salvar.
- **Painel inicial (`/api/dashboard`).**
  - Mostra:
    - consultas do dia por situação (confirmadas, aguardando confirmação, faltas);
    - próximos atendimentos;
    - pacientes novos em 30 dias;
    - atividade recente, para quem tem `audit:read`.
  - Respeita permissões: sem nenhum dado clínico.
  - As consultas usam os índices `(clinic_id, starts_at)`.
- **Primeiros passos (`/api/onboarding`).** Progresso calculado a partir dos dados reais: consultório, equipe, paciente, anamnese, odontograma e agenda. A pessoa pode dispensar.
- **Migração:** `010_agenda_conflitos.sql`.
- **Testes:**
  - concorrência: duas inserções no mesmo horário, só uma passa;
  - profissionais diferentes passam;
  - mesmo paciente com profissionais diferentes não passa;
  - cancelado e lembrete não bloqueiam;
  - reagendar ou reativar com conflito é recusado;
  - o painel não traz dado clínico para a recepção.
- **Decisão humana:** "encaixe" (sobreposição intencional) fica fora por enquanto.

### W5. Front-end: identidade, telas e acessibilidade

- **Tokens.**
  - Paleta institucional: verde-petróleo, branco levemente aquecido, menta de destaque e cinzas neutros, com contraste AA nos temas claro e escuro.
  - Escalas de tipografia, espaçamento, raio, sombra, foco e movimento.
  - Tema escuro também no CSS, para evitar o flash de tela clara.
  - Fontes do sistema. Não baixo fontes nem bibliotecas novas.
- **Componentes.**
  - Botão com estado de "salvando" (resolve o S19).
  - Modal com foco preso; na confirmação, o foco começa no botão seguro; clicar fora não descarta o que foi digitado.
  - Skeleton de carregamento, toast único e `ErrorAlert` anunciado ao leitor de tela.
  - Combobox de paciente, máscaras de CPF, telefone e CEP, e "pular para o conteúdo".
- **Telas.**
  - **Login** dividido: apresentação com mockups feitos de HTML e CSS a partir dos próprios componentes (agenda, odontograma, prontuário), sem fotos, mais autenticação com mostrar senha e "esqueci a senha". Cadastro com endereço próprio.
  - **Painel inicial** e primeiros passos.
  - **Odontograma** responsivo e acessível.
  - **Agenda** com aviso de conflito.
  - **Minha conta**, Aparência e Plano.
  - **Usuários** com convites.
  - Revisão visual das demais telas, sem remover nenhum recurso.
- **Movimento.** Transições curtas e funcionais, desligadas com `prefers-reduced-motion`.
- **Verificação.** Navegador em 375, 768 e 1280 px, temas claro e escuro.

### W6. Infraestrutura

- **`backup.sh`.**
  - Falha alta: o laço chama o próprio script com `--once`, que roda em processo separado.
  - `pipefail` e `pg_dump | age` sem arquivo intermediário em texto claro.
  - Marcador de último sucesso e healthcheck que fica *unhealthy* depois de 26 h.
  - O horário diário não deriva mais a cada redeploy.
  - Retenção local só depois de enviar para fora.
  - `BACKUP_ALLOW_PLAINTEXT` só no override local.
- **`restore.sh`.** Cria o papel da aplicação se faltar e ganha um roteiro de recuperação de desastre no `PRODUCAO.md`.
- **Teste de restauração real** num container descartável: comparação de contagens, RLS, gatilhos e cadeia de auditoria.
- **Caddy.** Remove `q` do log.
- **Compose.** A `api` deixa de receber a credencial do dono.

### W7. Painel interno do Fichaclin e acesso do suporte: precisa de decisão

Responder chamados, mudar situação, priorizar, agrupar sugestões e comunicar novidades exige uma **área de equipe separada** da dos consultórios:

- usuários da equipe em tabela própria, com 2FA obrigatório;
- um papel de banco próprio com acesso **só** a chamados e metadados de consultório, nunca às tabelas clínicas;
- auditoria das ações da equipe na trilha do consultório.

É uma mudança arquitetural com um novo nível de privilégio. Por isso **documento a proposta (ADR-003) e não implemento sem aprovação**.

O acesso efetivo do suporte ao ambiente do cliente (9.2) envolve dado clínico e fica só na proposta.

### Decisões que dependem de pessoas

| # | Decisão | O que faço enquanto isso |
|---|---|---|
| D1 | Teste vencido = `suspended` com motivo, ou uma 4ª situação? | Implemento com motivo; é reversível |
| D2 | Provedor de e-mail transacional | Estrutura pronta e link de recuperação pelo suporte |
| D3 | Painel interno e acesso do suporte (ADR-003) | Só documento |
| D4 | Permitir "encaixe" na agenda? | Regra estrita |
| D5 | 2FA obrigatório no piloto? | Recomendo ligar "Exigir 2FA" nos consultórios do piloto |
| D6 | Textos jurídicos, encarregado (DPO), retenção após o fim do contrato e TCLE | Nada; dependem de advogado |
| D7 | Planos, preços e limites | Só a estrutura de recursos, sem valores |

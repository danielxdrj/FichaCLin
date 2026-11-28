# Fichaclin: ficha técnica do sistema

> **Para quem lê (pessoa ou IA):** este documento descreve o que o Fichaclin faz hoje, área por área. As informações foram tiradas do código do repositório em 27/11/2026, não de planos. Quando algo **não existe**, isso está dito explicitamente. Use os termos daqui (nomes de telas, papéis e permissões) ao propor mudanças.
>
> Estado considerado: branch `main` mais o PR #8 (filtros da Auditoria e ajuste do Suporte), que estava aberto nesta data.

---

## 1. Visão geral

| Item | Descrição |
|---|---|
| **O que é** | SaaS de prontuário odontológico, com vários consultórios na mesma instalação |
| **Para quem** | Consultórios odontológicos: proprietário(a), dentistas e recepção |
| **Fase** | MVP / protótipo, planejado para começar com cerca de 10 consultórios |
| **Idioma** | Português (Brasil) |
| **Modelo comercial** | Teste grátis de 7 dias. A contratação é feita pelo suporte; não há pagamento online |
| **Papel na LGPD** | O consultório é o **controlador** dos dados dos pacientes; o Fichaclin é o **operador** |

### Áreas do sistema (menu lateral)

| Área | Para que serve |
|---|---|
| **Pacientes** | Cadastro, busca e prontuário (resumo, anamnese, odontograma, evolução), além da exportação |
| **Agenda** | Consultas, retornos, compromissos e lembretes, em lista ou calendário semanal |
| **Suporte** | Chamados com a equipe do Fichaclin e autorização de acesso do suporte ao ambiente |
| **Auditoria** | Quem abriu, criou, alterou ou exportou cada prontuário (só o dono vê) |
| **Configurações** (rodapé do menu) | Consultório, usuários e papéis, modelo de anamnese, segurança, aparência e plano |
| **Sair** (rodapé do menu) | Encerra a sessão |

---

## 2. Tecnologia e arquitetura

| Camada | Tecnologia |
|---|---|
| Front-end | React 18 + Vite + React Router, em TypeScript. CSS próprio com tokens de design (sem framework de UI), tema claro e escuro |
| API | Node.js 22 + Fastify, em TypeScript. Validação com Zod |
| Banco | PostgreSQL 16 com **Row Level Security (RLS)** por consultório |
| Bibliotecas principais | argon2 (senhas), otplib + qrcode (2FA), fflate (ZIP), pg, @fastify/cookie |
| Testes | Vitest: domínio, integração da API e banco (RLS e gatilhos) |
| Infraestrutura | Docker Compose. Serviços: `web` (Caddy servindo o front e fazendo proxy de `/api`), `api`, `migrate` (aplica as migrações e termina), `db` e `backup` |
| Produção (planejada) | Uma VPS no Brasil com Portainer e TLS automático pelo Caddy. Front e API na mesma origem. Banco sem porta pública. Migração futura para a AWS em São Paulo (RDS/ECS) sem mudar o código |

**Repositório**
- `apps/api`: API, migrações SQL, seed e CLI.
- `apps/web`: interface.
- `deploy`: Dockerfiles, Caddyfile e scripts de backup e restauração.
- `docs`: arquitetura (ADRs), conformidade (matriz REQ-01 a REQ-34), deploy e produto.

**Tabelas principais**
- Contas e acesso: `users`, `sessions`, `trusted_devices`, `clinics`, `memberships`.
- Documentos legais: `legal_documents`, `legal_acceptances`.
- Pacientes e prontuário: `patients`, `patient_consents`, `anamnesis_templates`, `anamnesis_responses`, `clinical_entries`.
- Agenda e suporte: `agenda_events`, `support_tickets`, `support_ticket_events`, `support_grants`.
- Registros: `audit_log`, `access_log`.

---

## 3. Conta, login e segurança de acesso

### Cadastro do consultório (autoatendimento)
- Campos:
  - nome (mínimo 3 caracteres);
  - e-mail;
  - senha e confirmação;
  - nome do consultório;
  - CRO (opcional);
  - caixa "Tenho 18 anos ou mais e aceito os Termos de Uso e a Política de Privacidade".
- O cadastro cria:
  - o usuário, com papel **Proprietário(a)**;
  - o consultório em **Período de teste** (7 dias), com quem se cadastrou como responsável técnico;
  - o modelo de anamnese padrão;
  - o registro do aceite dos termos.
- Depois disso, a pessoa já entra logada.

### Login
- E-mail e senha. A mensagem de erro é genérica ("E-mail ou senha incorretos"), para não revelar quais e-mails têm conta.
- **Bloqueio:** 5 tentativas erradas seguidas bloqueiam a conta por 15 minutos. Códigos de 2FA errados também contam.
- **Sessão:** dura 12 horas e não é renovada com o uso. Fica num cookie `httpOnly`, `SameSite=Lax`, `Secure` em produção. O logout revoga a sessão.
- **Senha:** no mínimo 10 caracteres, com letras e números. Hash argon2id.
- **Não existe:** troca de senha pelo usuário, "esqueci minha senha" e login social.

### Verificação em duas etapas (2FA)
- Usa um código TOTP de 6 dígitos (Google Authenticator, Authy etc.). O cadastro é por QR code ou digitando a chave.
- **É opcional.** Essa é uma decisão de produto que diverge do documento de requisitos legais. Passa a ser exigido em dois casos:
  - o próprio usuário ativou;
  - algum consultório ao qual ele está vinculado ativou **"Exigir 2FA de todos os usuários"**. Para ligar essa opção, o dono precisa ter 2FA ativo.
- **"Não pedir o código neste dispositivo"** lembra o navegador por 90 dias. Dá para esquecer todos os dispositivos em Configurações · Segurança.
- Desativar o 2FA pede um código atual e é bloqueado se algum consultório exigir 2FA.
- **Não existe:** códigos de recuperação.
- Enquanto o usuário não tiver 2FA, aparece no topo uma linha discreta: "Segurança da conta · Verificação em duas etapas não configurada. Ativar".

### Termos e documentos legais
- Os documentos são versionados: Termos de Uso, Política de Privacidade e DPA.
- A cada nova versão dos Termos ou da Política, o usuário precisa aceitar antes de usar o sistema. O aceite grava data, IP e navegador.
- O **DPA** (Acordo de Tratamento de Dados) é aceito pelo dono em nome do consultório, em Configurações. Ele **não** bloqueia o uso.
- Os textos atuais são **rascunhos** e dependem de validação jurídica.

### Vários consultórios
- Um usuário pode ter vínculo com vários consultórios e escolhe em qual vai trabalhar depois do login.
- O botão "Trocar consultório" aparece quando há mais de um vínculo.
- Os dados de cada consultório ficam isolados no próprio banco (RLS): nada de um aparece no outro.

---

## 4. Situação do consultório (plano)

| Situação | Rótulo | Efeito |
|---|---|---|
| `trial` | Período de teste | Uso completo. A aba Plano mostra quantos dias faltam |
| `active` | Ativo | Uso completo |
| `suspended` | Suspenso por inadimplência | **Somente leitura**: bloqueia toda gravação de pacientes, prontuário, agenda, usuários e dados do consultório. Continuam liberados: consulta, **exportação**, Suporte e aceite do DPA. Aparece uma faixa vermelha no topo |

**Não existe:** passagem automática do teste vencido para suspenso, troca de plano pelo sistema ou cobrança online.

---

## 5. Pacientes

### Lista
- Busca por nome, CPF ou telefone. O nome social não entra na busca.
- Filtro de situação: Ativos (padrão), Inativos ou Todos. Mostra até 200 resultados, em ordem alfabética.
- Colunas:
  - Paciente: nome, com a idade embaixo e "menor de idade" quando for o caso;
  - Telefone;
  - CPF, mascarado com só os 2 últimos dígitos visíveis;
  - Última visita: data do registro clínico mais recente;
  - Situação: só no filtro Todos.
- Botões:
  - **Novo paciente**;
  - **Exportar ativos / inativos / todos**, que segue o filtro atual.

### Cadastro
- **Obrigatórios:** nome completo, data de nascimento e celular/WhatsApp.
- **Opcionais:**
  - nome social;
  - CPF;
  - sexo (Feminino, Masculino, Outro, Prefere não informar);
  - profissão;
  - estado civil;
  - e-mail;
  - endereço (CEP, rua, número, bairro, cidade, UF);
  - observações administrativas (não clínicas).
- O CPF é texto livre: **não há validação de dígitos nem máscara de digitação**.
- **Menor de 18 anos:** o responsável legal é obrigatório. Campos: nome, CPF, parentesco (Mãe, Pai, Tutor(a) legal, Avó/Avô, Outro) e contato. O responsável decide os consentimentos e confirma a anamnese.

### Consentimentos opcionais
- Três finalidades, todas desmarcadas por padrão:
  - lembretes e novidades por WhatsApp e e-mail;
  - uso de fotos clínicas em redes sociais e portfólio;
  - uso dos dados em pesquisa não anonimizada.
- O atendimento e o prontuário **não dependem** de consentimento (base legal: tutela da saúde).
- Cada mudança cria um registro novo com data, versão do texto, quem consentiu (paciente ou responsável) e quem coletou. O histórico nunca é apagado.

### Inativar e reativar
- **Pacientes não podem ser excluídos.** O prontuário deve ser guardado por no mínimo 20 anos (Lei 13.787/2018), e o próprio banco bloqueia a exclusão.
- O paciente pode ser inativado e reativado. Paciente inativo não recebe novos registros clínicos nem agendamentos.

---

## 6. Prontuário do paciente

O cabeçalho mostra o nome, a idade, a data de nascimento e o telefone, além do responsável quando o paciente é menor. Ações disponíveis: **Exportar prontuário** e **Editar**.

| Aba | Quem vê | Conteúdo |
|---|---|---|
| **Resumo** | Todos com acesso a pacientes | Dados pessoais, responsável legal, observações, consentimentos (com chave para ligar e desligar), inativar ou reativar |
| **Anamnese** | Quem tem `clinical:read` | Nova anamnese, anamnese atual, alertas clínicos e histórico |
| **Odontograma** | Quem tem `clinical:read` | Mapa dos dentes, procedimentos, salvar e assinar |
| **Histórico / evolução** | Quem tem `clinical:read` | Linha do tempo dos registros, nova evolução e adendos |

### Anamnese
- Segue um **modelo versionado** do consultório. O padrão tem 9 perguntas em duas seções:
  - **Saúde geral:** tratamento médico, medicamentos, alergia, problema cardíaco ou pressão alta, diabetes, anticoagulante, gestante;
  - **Histórico odontológico:** sangramento após extração, queixa principal.
- Tipos de pergunta: **Sim / Não** e **Texto livre**. Cada pergunta pode ter observação.
- Perguntas marcadas como alerta e respondidas "Sim" aparecem em **Alertas clínicos**. No modelo padrão: alergia, cardíaco, diabetes, anticoagulante e gestante.
- Ao salvar, é preciso confirmar quem forneceu as respostas: o paciente ou, para menor, o responsável.
- A resposta guarda a versão do modelo e um hash de integridade. **Ela não pode ser editada**: uma nova anamnese gera um novo registro.
- **Não existe:** rascunho de anamnese nem assinatura digital do paciente. A assinatura do paciente é feita em papel no MVP.

### Odontograma
- Usa a numeração FDI, só da **dentição permanente** (11–18, 21–28, 31–38, 41–48). **Não existe dentição decídua.**
- Situações do dente: Hígido, Cárie, Restauração, Canal, Coroa, Ausente / extraído.
- Cárie e Restauração permitem marcar as faces: M (mesial), D (distal), V (vestibular), L (lingual/palatina) e O (oclusal/incisal).
- Procedimentos: dente, descrição e situação (planejado ou realizado).
- O botão é "Salvar e assinar odontograma". Cada gravação gera uma nova versão assinada no histórico.

### Histórico / evolução clínica
- Uma evolução tem título e texto. Autor, CRO, data e hora são preenchidos automaticamente.
- **Salvar rascunho:** só o autor pode editar e assinar depois.
- **Salvar e assinar:** o registro **fica travado**. O banco impede qualquer alteração.
- **Correção:** é feita por **adendo**, que também é assinado e fica ligado ao registro original. O original nunca muda.
- **Assinatura eletrônica simples:** grava hash SHA-256 e carimbo de tempo.
  - O método é "simples + 2FA" quando a sessão passou pelo 2FA, ou "simples" quando não passou.
  - A tela avisa que não é ICP-Brasil e orienta manter a via em papel.
- **Verificação de integridade:** cada registro assinado pode ser conferido. O sistema recalcula o hash e mostra "✓ Íntegro" ou "✗ Alterado".
- **Não existe:** assinatura ICP-Brasil (prevista para a fase 2), TCLE eletrônico e anexos (fotos, exames, radiografias).

---

## 7. Exportação

| Tipo | Como funciona |
|---|---|
| **Individual** | Página para impressão com consultório, paciente, consentimentos, anamneses e todos os registros clínicos. Botões **"Imprimir / salvar em PDF"** (impressão do navegador; o servidor **não gera PDF**) e **"Baixar dados estruturados (JSON)"** |
| **Em lote** | Em Pacientes (conforme o filtro) ou em Configurações · Plano. Gera um **ZIP** com: `pacientes.csv` (índice com separador `;`), uma pasta por paciente com `prontuario.json` e `prontuario.html` (para imprimir), e `LEIA-ME.txt`. Pede confirmação antes de gerar |

- Exige a permissão "Exportar prontuário" (dono e dentista por padrão).
- **Funciona mesmo com o consultório suspenso.**
- Toda exportação fica registrada na auditoria.

---

## 8. Agenda

- **Tipos:** Consulta, Retorno, Compromisso e Lembrete. Cada tipo tem uma cor no calendário.
- **Situações:** Agendado (padrão), Confirmado, Concluído, Cancelado e Faltou.
- **Campos:**
  - tipo;
  - título;
  - data, início e término (um novo compromisso começa sugerido às 9h, com 30 minutos);
  - paciente (opcional; precisa estar ativo);
  - profissional (opcional; dono ou dentista com vínculo ativo);
  - observação administrativa (até 500 caracteres; não é lugar de informação clínica).
- **Visões:**
  - **Lista**, por dia ou pelos próximos 7 dias;
  - **Calendário semanal**, de segunda a domingo, das 7h às 21h, com minicalendário do mês.
  - Filtro por profissional. A visão escolhida fica salva no navegador.
- Compromissos não são excluídos: são **cancelados** e continuam no histórico.
- Pelo compromisso, dá para abrir a ficha do paciente.
- A recepção pode agendar sem ver dados clínicos.
- **Não existe:** verificação de conflito de horário, envio automático de lembretes (WhatsApp, e-mail ou SMS), agendamento online pelo paciente e integração com Google Agenda.

---

## 9. Suporte

### Chamados
- Qualquer usuário pode abrir uma **Nova solicitação**. Campos:
  - **Motivo:**
    - Problema técnico;
    - Erro ao usar uma funcionalidade;
    - Problema de acesso;
    - Problema de segurança (a tela orienta marcar prioridade Crítica);
    - Dúvida sobre o sistema;
    - Solicitação de orientação;
    - **Sugestão de melhoria ou nova área**;
    - Outro(a), com o motivo por escrito.
  - **Prioridade:** Baixa, Normal (padrão), Alta ou Crítica. Escolher Sugestão muda o padrão para Baixa.
  - **Assunto** (5 a 140 caracteres) e **descrição** (10 a 5000), com aviso para não incluir dados de pacientes.
- **Situações:** Aberta, Em análise, Aguardando você, Resolvida e Encerrada.
- O cliente pode comentar e encerrar o próprio chamado. Chamado encerrado não aceita comentários.
- O dono vê todos os chamados do consultório; os demais usuários veem só os próprios.
- **Não existe:**
  - anexos;
  - painel interno para a equipe do Fichaclin responder ou mudar a situação dos chamados;
  - notificação por e-mail.

### Acesso do suporte ao ambiente
- Só o dono autoriza. A autorização tem motivo e prazo de 1, 4, 24 ou 72 horas (72 é o máximo) e pode ser ligada a um chamado.
- Pode ser revogada antes do fim. As situações são Ativa, Expirada e Revogada.
- Concessão, revogação e expiração ficam na auditoria.
- **Limitação:** hoje a autorização é **só um registro e uma trilha**. Não existe mecanismo que dê acesso de fato à equipe de suporte.

### Encarregado de dados (LGPD)
- O nome e o e-mail do encarregado aparecem no rodapé da tela de Suporte. Hoje o valor é provisório ("a definir").

---

## 10. Auditoria (só o dono)

- **Lista de eventos:** data e hora, usuário, ação, paciente e IP.
- **Filtros combináveis:**
  - **Paciente.**
  - **Tipo de ação:** Acessos ao prontuário, Cadastro e consentimentos, Registros clínicos, Exportações, Agenda, Usuários e permissões, Consultório e acesso, Suporte.
  - **Usuário:** inclui quem já foi desativado. Clicar no nome de um usuário numa linha também filtra por ele.
- **Cadeia de integridade:** cada evento guarda o hash do anterior. A tela mostra "Cadeia de integridade verificada" ou "com divergência". O banco não permite alterar nem apagar eventos.
- **O que é registrado (35 ações):**
  - abrir cadastro, histórico clínico, odontograma e anamnese;
  - criar, alterar, assinar e adendar registros;
  - cadastrar, alterar, inativar e reativar pacientes;
  - mudar consentimentos;
  - exportar;
  - criar e alterar compromissos na agenda;
  - adicionar usuários e mudar papel, permissões e ativação;
  - alterar dados e segurança do consultório;
  - aceitar o DPA;
  - ações do suporte;
  - entrar no consultório.
- **O que não é registrado na auditoria:** login, falhas de login, logout, eventos de 2FA e leituras da agenda. O aceite de termos fica num registro próprio.
- **Log de acesso técnico:** separado da auditoria. Guarda IP, método, rota e status de cada requisição por 6 meses e é apagado automaticamente depois disso (Marco Civil da Internet).

---

## 11. Usuários e papéis (Configurações · Usuários e papéis)

| Papel | Permissões padrão |
|---|---|
| **Proprietário(a)** | Todas |
| **Dentista** | Ver e editar pacientes e agenda, ver dados clínicos, registrar atendimento, editar modelo de anamnese, exportar prontuário |
| **Recepção** | Ver e editar pacientes e agenda (**sem dados clínicos**) |

**Permissões**
- Ver cadastro de pacientes e agenda.
- Editar cadastro de pacientes e agenda.
- Ver dados clínicos.
- Registrar atendimento.
- Editar modelo de anamnese.
- Exportar prontuário.
- Gerenciar usuários *(só dono)*.
- Configurar consultório *(só dono)*.
- Ver auditoria *(só dono)*.
- Autorizar acesso do suporte *(só dono)*.

**Regras**
- O dono pode **personalizar** as permissões de cada usuário, marcando ou desmarcando, e pode **restaurar o padrão**. As quatro permissões "só dono" nunca podem ser dadas a outros papéis.
- **Adicionar usuário:**
  - campos: nome, e-mail, papel, CRO (obrigatório para dentista) e **senha inicial**, que o dono entrega por um canal seguro;
  - **não há convite por e-mail**;
  - se o e-mail já tiver conta, a pessoa só é vinculada ao consultório.
- Usuários são **desativados**, nunca excluídos. O histórico continua e a pessoa pode ser reativada.
- Ninguém pode remover o próprio acesso de proprietário(a).
- A tela mostra a situação de cada usuário e se ele tem 2FA ativo.
- Toda alteração de papel, permissão ou ativação vai para a auditoria com o "antes e depois".

---

## 12. Configurações

| Aba | Quem vê | Conteúdo |
|---|---|---|
| **Consultório** | Todos (só o dono edita) | Nome fantasia, razão social, CNPJ, telefone, e-mail, responsável técnico e CRO, endereço. "Base legal para lembretes de consulta" (Não definido / Tutela da saúde / Consentimento do paciente): só registra a decisão do consultório. Painel do **DPA** (situação, ler e aceitar) |
| **Usuários e papéis** | Dono | Ver seção 11 |
| **Modelo de anamnese** | Quem tem a permissão | Editor de perguntas (texto, tipo, seção, se gera alerta), com reordenação. **"Publicar nova versão"** e histórico de versões. Anamneses antigas continuam com a versão em que foram respondidas |
| **Segurança** | Todos | Ativar e desativar o 2FA, dispositivos lembrados. Para o dono: "Exigir 2FA de todos os usuários" |
| **Aparência** | Todos | Claro, Escuro ou Igual ao sistema (salvo no navegador) |
| **Plano** | Todos | Situação, plano e dias restantes do teste. "Contratar pelo suporte". **Exportar todos os dados** |

---

## 13. Segurança e conformidade (resumo técnico)

**Controles implementados**
- **Isolamento por consultório:**
  - toda consulta ao banco roda com o consultório da sessão e passa por RLS;
  - a API usa um papel de banco sem privilégio para ignorar a RLS;
  - as migrações usam outro papel.
- **Dados que não podem ser apagados:** pacientes, prontuário, anamneses, consentimentos, chamados, agenda e auditoria. Gatilhos no banco bloqueiam a exclusão e, quando é o caso, a alteração. Registros assinados ficam travados.
- **Senhas:** argon2id (parâmetros OWASP).
- **Tokens:** os de sessão e de dispositivo ficam no banco só como hash.
- **CSRF:** gravações exigem o cabeçalho `x-fichaclin: 1`. Front e API na mesma origem, sem CORS.
- **Cabeçalhos HTTP (pelo Caddy):** HSTS, CSP restritiva, X-Frame-Options DENY, nosniff, Referrer-Policy no-referrer.
- **Logs:** não registram dados de pacientes nem cookies.
- **Backup:**
  - `pg_dump` diário, criptografado com `age` (a chave privada fica fora do servidor);
  - cópia local mantida por 7 dias;
  - envio para fora da VPS via rclone;
  - script de restauração.

**Lacunas conhecidas (não implementadas)**
- Limite de requisições (rate limit). Existe só o bloqueio de conta.
- Criptografia em repouso do banco, que depende do disco do provedor. O segredo do 2FA fica em texto claro no banco.
- Recuperação de senha e códigos de recuperação do 2FA.
- Geração de PDF no servidor e assinatura ICP-Brasil.
- Anexos com armazenamento criptografado.
- Painel interno da equipe de suporte e acesso efetivo do suporte.
- Plano de resposta a incidentes, contrato do storage de backup e domínio. São itens fora do software.

**Documentação de conformidade:** `docs/conformidade/MATRIZ.md` lista os 34 requisitos legais (REQ-01 a REQ-34), com status e onde cada um está implementado. Os textos jurídicos e várias decisões dependem de validação por advogado (`docs/conformidade/DUVIDAS_JURIDICAS.md`).

---

## 14. O que o sistema não tem (para evitar suposições)

- **Paciente:** portal ou app do paciente; agendamento online.
- **Financeiro:** financeiro, orçamentos, planos de tratamento com valores, convênios, cobrança, nota fiscal.
- **Integrações:** WhatsApp, e-mail, SMS, Google Agenda, laboratórios, prescrição/receituário digital.
- **Clínico:** anexos e imagens (radiografias, fotos); dentição decídua no odontograma; TCLE eletrônico.
- **Relatórios:** relatórios e indicadores (dashboards, métricas).
- **Conta:** convite de usuário por e-mail, troca e recuperação de senha.
- **Suporte:** painel administrativo do Fichaclin (equipe interna).

---

## 15. Como rodar localmente

```bash
cp .env.example .env
docker compose up -d --build          # stack completa em http://localhost:8080
docker compose exec -e ALLOW_DEV_SEED=1 api node apps/api/dist/db/seed.js   # dados fictícios
```

Modo de desenvolvimento com recarga automática: `npm install`, `docker compose up -d db`, `npm run db:migrate`, `npm run db:seed`, `npm run dev` (API em `:3333`, web em `:5173`). Para criar o próprio usuário dono: `npm run user:create -- --email voce@exemplo.com --name "Seu Nome"`.

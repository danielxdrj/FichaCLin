# Produção — VPS com Portainer

Estrutura decidida no [ADR-002](../arquitetura/ADR-002-producao.md): **tudo em uma VPS no Brasil**, em uma
stack do Portainer, com backup criptografado enviado para fora da VPS.

```
Internet ──443──► web (Caddy: HTTPS + front + /api + site) ──► api ──► db
                                                         ▲
                                       migrate (roda e termina antes da api)
                                       backup ──► dump diário criptografado ──► storage fora da VPS
```

| Serviço | Imagem | Porta pública | Observação |
|---|---|---|---|
| `web` | `fichaclin-web` (Caddy + build do front e do site institucional) | 80, 443 | Emite e renova os certificados TLS sozinho; atende o sistema (`SITE_ADDRESS`) e o site (`WWW_ADDRESS`) |
| `api` | `fichaclin-api` | nenhuma | Usuário do banco `fichaclin_app` (sujeito ao RLS) |
| `migrate` | `fichaclin-api` | nenhuma | Usuário `fichaclin_owner`; executa e termina |
| `db` | `postgres:16-alpine` | **nenhuma** | Rede interna sem saída para a internet |
| `backup` | `fichaclin-backup` | nenhuma | Único serviço com saída para a internet (envio do backup) |

O mesmo `docker-compose.yml` roda no seu computador (veja o [README](../../README.md)). No Portainer, **não**
use o `docker-compose.override.yml`: ele existe só para o ambiente local (abre a porta do banco e permite
backup sem criptografia).

## 1. Antes de subir

- [ ] VPS em **datacenter no Brasil** (confirmar no contrato) — REQ-13
- [ ] Disco/volume da VPS **criptografado** — REQ-28
- [ ] Domínio apontando para o IP da VPS (registro A/AAAA de `app.seudominio.com.br`)
- [ ] Para o site institucional: registros A/AAAA de `seudominio.com.br` e de `www.seudominio.com.br` para o
      mesmo IP. O site envia HSTS com `includeSubDomains`: todo subdomínio do domínio precisa atender em HTTPS
- [ ] Firewall da VPS: liberar só 22 (SSH, de preferência restrito ao seu IP), 80 e 443
- [ ] Storage para o backup **fora da VPS**, também no Brasil (bucket S3-compatível)
- [ ] Par de chaves `age` para o backup (passo 2)

## 2. Chave do backup

Gere **no seu computador**, não na VPS:

```bash
age-keygen -o fichaclin-backup-chave-privada.txt
```

- A linha `# public key: age1...` é a **chave pública** → vai para `BACKUP_AGE_RECIPIENT` na stack.
- O arquivo inteiro é a **chave privada** → guarde fora do servidor (cofre de senhas + uma cópia offline).
  Sem ela, os backups não podem ser abertos. Ela só vai para a VPS durante um teste de restauração.

## 3. Criar a stack no Portainer

1. **Stacks → Add stack → Repository**, apontando para este repositório e para o arquivo `docker-compose.yml`
   (ou cole o conteúdo do arquivo no editor web, se preferir).
2. Em **Environment variables**, defina:

| Variável | Exemplo | Obrigatória |
|---|---|---|
| `DB_OWNER_PASSWORD` | senha longa aleatória | sim (só o `migrate` e o `backup` recebem) |
| `APP_DB_PASSWORD` | outra senha longa aleatória | sim |
| `TOTP_ENC_KEYS` | `k1:<32 bytes em base64>` (gere com `openssl rand -base64 32`) | sim: cifra o segredo do 2FA; sem ela a API não sobe |
| `SITE_ADDRESS` | `app.seudominio.com.br` | sim |
| `PUBLIC_URL` | `https://app.seudominio.com.br` | recomendado (links de convite e de redefinição de senha; é também para onde os botões do site institucional levam) |
| `WWW_ADDRESS` | `seudominio.com.br, www.seudominio.com.br` | para publicar o site institucional (sem ela o site não fica acessível) |
| `WWW_URL` | `https://seudominio.com.br` | recomendado com o site (link canônico e sitemap) |
| `FICHACLIN_VERSION` | `0.1.0` | recomendado (permite voltar versão) |
| `DPO_NAME` / `DPO_EMAIL` | encarregado nomeado | sim (REQ-10) |
| `CONTACT_EMAIL` | caixa da equipe do Fichaclin que recebe os pedidos de assinatura e as mensagens do Fale conosco do site | recomendado (sem ela, consulte os pedidos e as mensagens pelo CLI) |
| `BACKUP_AGE_RECIPIENT` | `age1...` | sim (sem ela o backup não roda) |
| `BACKUP_RCLONE_REMOTE` | `backup:fichaclin-backups` | sim (REQ-29) |
| `BACKUP_RCLONE_TYPE` | `s3` | sim |
| `BACKUP_RCLONE_PROVIDER` | `Other` (ou o do provedor) | sim |
| `BACKUP_RCLONE_ENDPOINT` | URL S3 do provedor | sim |
| `BACKUP_RCLONE_ACCESS_KEY_ID` / `BACKUP_RCLONE_SECRET_ACCESS_KEY` | credenciais do bucket | sim |
| `BACKUP_KEEP_DAYS` | `7` (cópias locais; o histórico longo fica no bucket) | não |
| `BACKUP_HOUR` | `3` (hora de São Paulo do backup diário) | não |
| `BACKUP_AGE_RECIPIENT_2` | `age1...` (chave pública de contingência, guardada offline) | recomendado |

Gere as senhas com `openssl rand -hex 32` (sem `/` nem `+`, que quebram a URL de conexão). **Nunca** coloque esses valores no Git.

**Chave do 2FA (`TOTP_ENC_KEYS`).** Guarde uma cópia no cofre de senhas: sem ela, os segredos do 2FA não podem
ser lidos e cada pessoa precisa recadastrar o aplicativo (o suporte desativa o 2FA da conta, após confirmar a
identidade). Para trocar a chave: publique `k2:<nova>,k1:<antiga>`; os segredos são regravados com a nova no
próximo uso; depois de algumas semanas, remova a antiga.

3. **Deploy the stack.** Ordem automática: `db` saudável → `migrate` aplica as migrações e termina → `api`
   saudável → `web` sobe e pede o certificado.

## 4. Primeiro acesso

O cliente cria a conta pela própria tela de cadastro; a equipe do consultório entra por **convite**
(Workspace · Usuários e acessos). Ninguém define senha de outra pessoa.

**Plano e teste grátis.** Os planos são **Simples** e **Max**; os preços, o que cada um inclui e a duração do
teste ficam num lugar só (`apps/api/src/domain/entitlements.ts`) e saem pela rota pública `GET /api/plans`.

- O link do site leva o plano escolhido: `/cadastro?plano=simples` ou `/cadastro?plano=max`. O teste grátis de
  7 dias começa no cadastro, já no plano escolhido, sem cartão.
- O botão "Assinar agora" do site acrescenta `&assinar=1`: depois do cadastro (ou da entrada), a pessoa confirma
  o pedido de assinatura em **Workspace · Plano e assinatura**.
- Quem se cadastra sem plano no link escolhe no primeiro acesso (**Workspace · Plano e assinatura**, "Escolha o
  seu plano"). Até a escolha, nada é gravado nas clínicas da conta (somente leitura, código `PLAN_REQUIRED`).
- Só quem responde pela assinatura escolhe o plano, e o teste vale **uma vez por conta**.
- O cadastro pergunta se a pessoa também atende: quem atende informa o CRO e entra como dentista; quem só
  administra fica Master, sem acesso aos prontuários.

**Antes de abrir o cadastro**, publique os Termos de Uso e a Política de Privacidade revisados pelo advogado
(tabela `legal_documents`, uma linha por versão) — REQ-34. Sem eles, o cadastro responde "indisponível".

Os CLIs de operação rodam no container de migração (é ele que tem a credencial do dono; a `api` não tem):

```bash
# acesso de operação a UM consultório (a senha é pedida no terminal): função de atendimento (--role dentist|reception),
# Master da conta daquele consultório (--master), ou as duas coisas
docker compose run --rm migrate node apps/api/dist/cli/create-user.js --email voce@exemplo.com --name "Seu Nome" --clinic <id-do-consultório> --master
# link de redefinição de senha para entregar ao próprio usuário, por canal verificado (válido 24 h, uso único)
docker compose run --rm migrate node apps/api/dist/cli/reset-link.js --email pessoa@exemplo.com
```

Enquanto não houver provedor de e-mail transacional, a recuperação de senha é feita assim, pelo suporte,
**depois de confirmar a identidade** pelo contato já cadastrado no consultório.

**Nunca** rode o seed de desenvolvimento em produção: ele é bloqueado com `NODE_ENV=production`.

**Master e responsável pela assinatura.** Quem contrata é o Master responsável pela assinatura da conta e nunca
deixa de ser Master. Ele mesmo torna outras pessoas Master e transfere a responsabilidade para outro Master, pelo
Workspace, confirmando com a senha. Só quando o responsável **não pode** fazer a transferência (saiu da sociedade,
vendeu a clínica, faleceu) o suporte troca o responsável, **depois de receber e arquivar o documento** que comprova
o direito de quem assume (contrato social, procuração, alvará):

```bash
docker compose run --rm migrate node apps/api/dist/cli/account-transfer.js --account <id-da-conta> --email novo.responsavel@exemplo.com --reason "Contrato social de 01/12/2026, chamado 123"
```

A troca fica na auditoria de cada clínica da conta (com o documento citado em `--reason`) e na atividade das
duas pessoas. O responsável anterior continua Master comum; o novo decide se o mantém.

**Fim do teste grátis.** A API trata o teste vencido como somente leitura na hora e, a cada 15 minutos, grava a
mudança (`suspended`, motivo `trial_expired`) com auditoria.

**Lembretes do teste.** Na mesma rotina, quem responde pela assinatura recebe um e-mail no 5º e outro no 7º dia
do teste (uma vez cada, mesmo com várias réplicas da API). Eles **só saem com um provedor de e-mail configurado**
(`setMailer`, ver `apps/api/src/services/mailer.ts`); sem provedor nada é enviado nem marcado como avisado.

O plano, o teste e a assinatura são da **conta** (tabela `accounts`), e valem para todas as clínicas dela. Quem
contratou é o Master responsável pela assinatura (`accounts.owner_user_id`).

**Assinatura (sem meio de pagamento integrado).** O sistema **não cobra ninguém**: ele registra o pedido, o
ciclo mensal, as trocas de plano e o histórico; o pagamento é combinado fora dele.

1. O responsável clica em **Assinar agora** (Workspace · Plano e assinatura). O pedido fica registrado e, se
   `CONTACT_EMAIL` e o provedor de e-mail estiverem configurados, a equipe recebe um aviso. Conta nova que pede a
   assinatura sem ter feito o teste ganha os 7 dias do mesmo jeito, para já poder usar.
2. A equipe combina o pagamento com o responsável e, com ele confirmado, ativa a conta:

```bash
# pedidos em aberto (conta, plano pedido, responsável e e-mail)
docker compose run --rm migrate node apps/api/dist/cli/account-subscription.js requests
# ativa a assinatura. Sem --plan vale o plano do pedido; sem --start o primeiro período pago começa agora, ou no
# fim do teste grátis se ele ainda não terminou (quem assina no teste não perde os dias que faltam)
docker compose run --rm migrate node apps/api/dist/cli/account-subscription.js activate --account <id-da-conta> [--plan simples|max] [--start 2026-12-10]
# registra no histórico um pagamento recebido
docker compose run --rm migrate node apps/api/dist/cli/account-subscription.js payment --account <id-da-conta> --amount 149,90 --ref "PIX de 10/12/2026"
```

Depois de ativa, a conta segue sozinha (rotina de 15 minutos):

- **Ciclo mensal.** No fim de cada período o ciclo avança um mês e a mensalidade (plano + clínicas adicionais)
  entra no histórico como valor devido. Não há suspensão automática por falta de pagamento: quem suspende é a
  equipe (`UPDATE accounts SET billing_status = 'suspended', suspension_reason = 'nonpayment', suspended_at = now() WHERE id = '<id-da-conta>';`,
  como `fichaclin_owner`).
- **Troca de plano.** O responsável muda pelo Workspace. Para o plano maior vale na hora e o proporcional aos dias
  que faltam entra no histórico; para o menor, vale na virada do ciclo. No teste a troca é livre e não cobra nada.
- **Cancelamento.** O responsável cancela pelo Workspace, confirmando com a senha. A assinatura vale até o fim do
  período pago; depois a conta fica somente leitura (motivo `canceled`, código `SUBSCRIPTION_CANCELED`), sem
  apagar nada. Para voltar, ele pede a assinatura de novo.
- **Clínica adicional.** O plano inclui 1 clínica. As demais exigem assinatura ativa, só o responsável cria e a
  tela pede a confirmação do valor mensal. Enquanto o valor não estiver definido
  (`ADDITIONAL_CLINIC_PRICE_CENTS = null` em `entitlements.ts`), a tela mostra "sob consulta" e o histórico
  registra a clínica com o valor "a combinar".

O histórico (`account_billing_events`) é só de acréscimo: nem o papel da aplicação nem o dono alteram ou apagam
linhas. Contas que já estavam ativas antes desta versão ganham o primeiro ciclo a partir da data da atualização.

O Modelo 3D faz parte do plano Max. Para liberar a uma conta do Simples (por exemplo, quem já usava antes da
mudança): `UPDATE accounts SET feature_overrides = feature_overrides || '{"model3d": true}' WHERE id = '<id-da-conta>';`

### Site institucional e Fale conosco

O site (`apps/site`) é uma página estática, gerada junto com a imagem `fichaclin-web` e servida pelo mesmo Caddy
no endereço `WWW_ADDRESS`. Como ele é montado: [apps/site/LEIA-ME.md](../../apps/site/LEIA-ME.md).

- **Preços e planos** saem da mesma tabela da API (`apps/api/src/domain/entitlements.ts`). Mudou lá, o site
  mostra o valor novo na próxima imagem gerada.
- **Endereços gravados no build.** Os botões Entrar, Cadastrar e os dos planos levam para `PUBLIC_URL`
  (`/cadastro?plano=simples|max`, com `&assinar=1` em "Assinar agora"). O link canônico e o `sitemap.xml` usam
  `WWW_URL`. Mudou um dos dois, gere a imagem `web` de novo.
- **Do endereço do site só `/api/site/*` chega à API** (o Fale conosco). Entrar, cadastro e todo o resto da API
  respondem apenas no endereço do sistema.

**Fale conosco.** A mensagem (nome, e-mail, telefone opcional e texto) fica na tabela `site_contacts`. O papel da
aplicação só consegue **inserir**: ler e marcar como respondida é pelo CLI, com o papel dono. Se `CONTACT_EMAIL`
e o provedor de e-mail estiverem configurados, a equipe também recebe um aviso; se o e-mail falhar, a mensagem
continua guardada. Limite de 5 mensagens por hora por endereço IP.

```bash
# mensagens aguardando resposta (com --all, também as já respondidas)
docker compose run --rm migrate node apps/api/dist/cli/site-contacts.js
# marca como respondida, depois de responder pelo e-mail informado
docker compose run --rm migrate node apps/api/dist/cli/site-contacts.js done --id <id-da-mensagem>
```

As mensagens são apagadas sozinhas 180 dias depois de recebidas (rotina de 15 minutos), como o aviso do
formulário informa. Para atender antes um pedido de exclusão, como `fichaclin_owner`:
`DELETE FROM site_contacts WHERE email = '<e-mail de quem pediu>';`

## 5. Atualizar versão

1. **Faça um backup agora:** `docker compose exec backup backup.sh --once` (precisa terminar com `concluído`).
2. Gere as imagens da nova versão (`FICHACLIN_VERSION=0.2.0`).
3. No Portainer, altere `FICHACLIN_VERSION` e clique em **Update the stack**.
4. O `migrate` roda de novo antes da `api` nova subir (com lock: duas execuções simultâneas não colidem; uma
   migração já aplicada que tenha sido editada é recusada). Migrações são só para frente; para voltar de
   versão, restaure o backup do passo 1.

## 6. Backup e restauração (REQ-29)

- O serviço `backup` faz um dump por dia (às `BACKUP_HOUR` horas de São Paulo), cifra com a chave pública
  **durante** o dump (nenhum arquivo em texto claro no disco) e envia ao bucket com até 3 tentativas.
- Se só o envio falhar (bucket fora do ar), o arquivo do dia fica marcado como pendente (`.pendente`) e é
  reenviado a cada 10 minutos, sem gerar outro dump. A retenção local nunca apaga um arquivo pendente.
- **Falha não passa em silêncio:** qualquer etapa com erro (dump, criptografia, envio) encerra o backup com
  erro, mantém as cópias anteriores e deixa o container **unhealthy** no Portainer se não houver backup bem-sucedido
  nas últimas 26 horas. Configure um alerta para esse estado.
- Logs: **Containers → fichaclin-backup → Logs** (`gerado ...`, `enviado para ...`, `concluído`).
- Backup manual imediato: `docker compose exec backup backup.sh --once`
- Reenvio manual do que ficou pendente: `docker compose exec backup backup.sh --retry-upload`
- No bucket, use uma credencial **sem permissão de exclusão** e, se o provedor oferecer, versionamento ou
  Object Lock: quem invadir a VPS não consegue apagar o histórico.

**Teste de restauração — mensal, registrado, FORA da VPS de produção:**

Baixe um arquivo do bucket para um computador de operação e restaure num Postgres descartável (a chave privada
nunca vai para a VPS). Roteiro usado no teste de 28/11/2026:

```bash
docker network create --internal fc-teste
docker run -d --name fc-teste-db --network fc-teste -e POSTGRES_USER=fichaclin_owner -e POSTGRES_PASSWORD=teste -e POSTGRES_DB=postgres postgres:16-alpine
docker run --rm --network fc-teste -e PGHOST=fc-teste-db -e PGUSER=fichaclin_owner -e PGPASSWORD=teste -e PGDATABASE=postgres \
  -v "$PWD:/b" --entrypoint restore.sh fichaclin-backup:<versão> /b/fichaclin-AAAAMMDDTHHMMSSZ.dump.age fichaclin /b/chave-privada.txt
# o script mostra contagens e se as cadeias de auditoria estão íntegras; depois:
docker rm -fv fc-teste-db && docker network rm fc-teste && rm chave-privada.txt
```

Anote data, arquivo usado, tempo de restauração, contagens e quem fez o teste — é a evidência pedida pelo REQ-29.

**Recuperação de desastre (VPS nova):**

1. Suba a stack normalmente com as mesmas variáveis (o `migrate` cria o papel da aplicação e o schema vazio).
2. Pare `api` e `web`: `docker compose stop api web`.
3. No container `db`: `dropdb -U fichaclin_owner fichaclin` (o banco vazio criado no passo 1).
4. Restaure o arquivo mais recente no banco `fichaclin` com o `restore.sh`, executado com `PGDATABASE=postgres`
   (ele cria o banco e recusa restaurar por cima de um banco existente).
5. Suba de novo: `docker compose up -d`. O `migrate` deve responder "Banco já está atualizado".
6. Faça login de teste e confira a auditoria (Cadeia de integridade verificada).

O backup é **interno da operação do Fichaclin**. A cópia que o consultório leva é a exportação completa
(Workspace · Clínicas · Exportar dados), que um Master da conta pode gerar quando quiser.

## 7. O que este guia ainda não cobre

- Monitoramento de disponibilidade e alertas (ex.: Uptime Kuma ou serviço externo).
- Plano de resposta a incidentes e aviso ao consultório em 24h (REQ-09) — processo, fora do software.
- Pipeline para publicar as imagens num registro (ex.: GHCR) em vez de construir na VPS.

# Fichaclin

SaaS de prontuário odontológico multi-consultório (projeto FORGE / Fichaclin — Protótipo MVP).

> **Aviso.** Este software implementa controles técnicos derivados do documento
> [`docs/conformidade/Fichaclin_Requisitos_Legais.pdf`](docs/conformidade/Fichaclin_Requisitos_Legais.pdf).
> Implementar um controle **não** significa conformidade legal. O status de cada requisito
> (implementado, parcial, pendente ou dependente de validação jurídica) está na
> [matriz de conformidade](docs/conformidade/MATRIZ.md).

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `apps/api` | API em Node.js + Fastify + PostgreSQL (RLS por consultório) |
| `apps/web` | Interface em React + Vite (telas do protótipo do Figma) |
| `apps/site` | Site institucional: página estática (Vite) com as áreas, os planos e o Fale conosco ([como funciona](apps/site/LEIA-ME.md)) |
| `docs/conformidade` | PDF de requisitos legais, matriz de conformidade, dúvidas jurídicas |
| `docs/arquitetura` | Decisões de arquitetura (ADRs) |

## Rodando localmente

Pré-requisitos: Node.js 22+, Docker. Primeiro copie as variáveis de exemplo (valores só de desenvolvimento):

```bash
cp .env.example .env
```

### Opção 1 — stack completa, igual à produção

Sobe os mesmos serviços da VPS: `web` (Caddy + front + site institucional), `api`, `migrate`, `db` e `backup`
([ADR-002](docs/arquitetura/ADR-002-producao.md), [guia de produção](docs/deploy/PRODUCAO.md)).

```bash
docker compose up -d --build
```

Acesse http://localhost:8080 (o site institucional fica em http://localhost:8081). Para criar dados fictícios de
teste na primeira vez (o seed roda no container
de migração, que é o único com a credencial do dono do banco):

```bash
docker compose run --rm -e ALLOW_DEV_SEED=1 migrate node apps/api/dist/db/seed.js
```

Os backups locais (sem criptografia, só para dados fictícios) aparecem em `./backups`.

### Opção 2 — desenvolvimento com recarga automática

```bash
npm install
docker compose up -d db          # só o PostgreSQL (porta 5434)
npm run db:migrate               # cria tabelas, RLS e gatilhos
npm run db:seed                  # dados FICTÍCIOS de desenvolvimento
npm run dev                      # API em :3333 e web em :5173
npm run dev:site                 # site institucional em :5175 (opcional; o Fale conosco usa a API)
```

Acesse http://localhost:5173. As credenciais de desenvolvimento ficam em
[`apps/api/src/db/seed.ts`](apps/api/src/db/seed.ts) (somente dados fictícios).
Dono e dentista exigem 2FA; para ver o código atual dos usuários de teste:

```bash
npm run dev:totp
```

Para criar o **seu** acesso de operação, rode no terminal; a senha é pedida sem aparecer na tela. O consultório
precisa ser informado (`--all-clinics` só funciona fora de produção). Com `--master` você administra a conta daquele
consultório pelo Workspace; com `--role dentist|reception` você atende nele (dá para usar os dois):

```bash
npm run user:create -- --email voce@exemplo.com --name "Seu Nome" --clinic <id-do-consultório> --master
npm run user:reset-link -- --email pessoa@exemplo.com   # link de redefinição de senha (uso único, 24 h)
```

### Opção 3: demonstração com dados fictícios (banco separado)

Um banco à parte (`fichaclin_demo`), com agenda da semana, pacientes, prontuário e chamados **fictícios**, para
apresentar o produto sem mexer no banco de desenvolvimento. As variáveis ficam em `.env.demo` (só valores de
desenvolvimento, iguais aos do `.env.example`).

```bash
docker compose exec db createdb -U fichaclin_owner fichaclin_demo   # uma vez
npm run demo:setup                                                   # migrações + seed + agenda da semana
npm run dev:demo                                                     # API (banco de demonstração) + web
```

Entre com `helena.prado@dev.fichaclin.test` (Master da conta e dentista) ou `camila.souza@dev.fichaclin.test` (recepção);
a senha está em `apps/api/src/db/seed.ts` e o código do 2FA sai com `npm run dev:totp`.

O usuário de recepção não usa 2FA e não vê dados clínicos (REQ-22). O consultório
"Odonto Centro Vila Nova" do seed está suspenso, para demonstrar o modo somente leitura (REQ-32).
Para recriar o banco do zero: `docker compose down -v` e repita os passos acima.

> A porta do Postgres é **5434**, para não conflitar com outros projetos locais.

## Testes

```bash
npm test                         # testes de domínio e de integração (precisa do db rodando)
npm run typecheck                # TypeScript da API, da web e do site
npm run build                    # build da API, da web e do site
```

Os testes usam o banco `fichaclin_test` (recriado a cada execução), nunca o de desenvolvimento. Cobrem, entre
outros: acesso cruzado entre consultórios em todas as rotas do prontuário, RLS em todas as tabelas, cadeia de
auditoria com gravações simultâneas, bloqueio de login sob tentativas paralelas, limite de requisições,
convites, troca e redefinição de senha, 2FA (anti-reuso e códigos de recuperação), fim do teste grátis,
logotipo do consultório e conflitos de agenda com gravações simultâneas.

Diagnóstico e plano da rodada de 28/11/2026: [docs/produto/AUDITORIA-E-PLANO.md](docs/produto/AUDITORIA-E-PLANO.md).

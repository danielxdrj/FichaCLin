# Site institucional do Fichaclin

Página única e estática, com menu fixo (Início · Áreas · Personalização · Planos · Entrar · Cadastrar) e o
Fale conosco no fim. É HTML pronto no build (bom para os buscadores), sem React: o JavaScript cuida só do menu no
celular, da seção ativa, do "voltar ao topo", da demonstração de aparência e do envio do formulário.

```bash
npm run dev:site          # http://localhost:5175 (o Fale conosco usa a API em :3333)
npm run build -w apps/site
```

## De onde vem cada coisa

| O quê | Fonte |
|---|---|
| Planos, preços, dias de teste e o que cada plano inclui | `apps/api/src/domain/entitlements.ts`, a mesma tabela da API e da tela "Plano e assinatura". O `vite.config.ts` lê no build e troca os marcadores `{{…}}` do `index.html` |
| Cores, modo claro/escuro, paletas e tipografia | `apps/web/src/styles/tokens.css` (os mesmos tokens do sistema) |
| Foto de fundo do início | `apps/web/src/assets/entrada/consultorio.webp` (a mesma da tela de entrada) |
| Endereço do sistema nos botões | variável `APP_URL` no build (padrão: `http://localhost:5173` no `dev`, `https://app.fichaclin.com.br` no `build`) |
| Link canônico, `robots.txt` e `sitemap.xml` | variável `WWW_URL` no build (padrão no `build`: `https://fichaclin.com.br`) |

Os botões dos planos levam a escolha para o cadastro: `…/cadastro?plano=simples|max` em "Testar 7 dias grátis" e
o mesmo link com `&assinar=1` em "Assinar agora".

## Regras

- **Capturas de tela só com dados fictícios.** As imagens de `src/img` foram tiradas do sistema rodando com o
  seed de desenvolvimento e o de demonstração (`npm run db:seed` e `npm run db:seed:demo`). Nunca use tela com
  paciente real. Formato: WebP, 1600 px de largura (a do início, 1800 px).
- **"Em breve".** Recurso que está no catálogo de planos mas ainda não funciona para o cliente aparece com a
  etiqueta "em breve", no site e no sistema. A lista é uma só: `COMING_SOON`, em
  `apps/api/src/domain/entitlements.ts`. Hoje: automações (o envio dos lembretes ainda não
  foi ligado) e leitura de radiografia por IA (desligada no servidor por padrão, ADR-005). Quando entrar em
  operação, tire da lista.
- **Sem script dentro do HTML.** A política de segurança do servidor (`deploy/Caddyfile`) só aceita script de
  arquivo; por isso o tema inicial fica em `public/tema.js`.
- **Sem cor fixa no CSS.** Tudo usa os tokens, para a página acompanhar o modo e a paleta (é o que a seção
  Personalização demonstra). A escolha feita ali vale só enquanto a página está aberta.

## Fale conosco

O formulário envia para `POST /api/site/contact` (`apps/api/src/routes/site.ts`). A mensagem fica guardada no
banco, é lida pelo CLI `npm run site:contacts` e some sozinha depois de 180 dias. Em produção, do endereço do
site só `/api/site/*` chega à API. Operação: [docs/deploy/PRODUCAO.md](../../docs/deploy/PRODUCAO.md).

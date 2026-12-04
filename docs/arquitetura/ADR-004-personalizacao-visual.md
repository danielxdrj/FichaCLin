# ADR-004 — Personalização visual: aparência pessoal × identidade do consultório

- **Data:** 28/11/2026
- **Status:** Aceita e implementada (alterações não commitadas, na mesma branch da rodada de evolução)
- **Arquivos principais:** `apps/web/src/styles/tokens.css`, `apps/web/src/lib/appearance.tsx`,
  `apps/web/public/aparencia.js`, `apps/web/src/components/AppearanceControls.tsx`, `apps/web/src/components/Layout.tsx`,
  `apps/api/src/domain/appearance.ts`, `apps/api/src/db/migrations/011_aparencia.sql`

## Contexto

A identidade verde-petróleo e menta foi aprovada como padrão. O pedido é deixar cada pessoa escolher como
trabalha (modo, paleta e posição do menu) sem que a escolha de uma pessoa mude a tela das outras, e sem
confundir isso com a identidade do consultório nem com os recursos do plano.

O que existia:

- **Tema:** claro, escuro ou sistema, guardado só no navegador (`fichaclin-theme`). Num computador
  compartilhado, como o da recepção, todos herdavam a escolha de quem mexeu por último.
- **Cor do consultório:** o proprietário escolhia uma cor que repintava a interface **de toda a equipe**.
  Com paletas pessoais, as duas escolhas brigariam. Além disso, a cor não ia para os documentos (a tela
  dizia que ia) e continuava aplicada mesmo sem o recurso do plano.
- **Modo escuro:** era uma versão escura do próprio verde, e não uma base neutra.
- **Agenda:** "consulta" usava a cor da marca e "retorno" era azul; numa paleta azul, os dois ficariam iguais.

## Decisão

1. **Tokens em três camadas** (`tokens.css`):
   - base neutra por modo (claro: branco levemente aquecido; escuro: **grafite**, igual em todas as paletas);
   - paleta, só com valores crus (`--pal-l-*`, `--pal-d-*` e `--pal-brand-*`), num bloco `[data-palette='…']`;
   - tokens semânticos (`--color-primary`, `--color-link`, `--nav-active-bg`, `--focus-ring`, `--color-selection`…),
     que os componentes usam.

   O modo escuro só troca a origem dos valores. Nenhum componente testa o tema (não existe
   `if (theme === 'dark')`). O atributo `data-palette` vale em qualquer elemento, e é assim que a tela de
   Aparência desenha a prévia de cada paleta com o CSS real. Os nomes antigos (`--brand-primary`…) seguem como
   apelidos.
2. **Cinco paletas:** Verde Fichaclin (padrão), Clássico, Azul, Rosa e Violeta. Cada uma define primária,
   hover, pressionado, texto sobre a primária, fundo suave, texto na cor da paleta, destaque e o painel da
   tela de entrada.
   - No Clássico, o link é sempre sublinhado, porque a cor dele é quase a do texto.
   - O Rosa puxa para o malva, para não ser confundido com o vermelho de erro.
3. **Fixos em todas as paletas:** cores de estado (sucesso, alerta, erro, informação), odontograma e tipos de
   compromisso da agenda, que ganharam tokens próprios (`--kind-*`).
4. **Onde a escolha fica guardada:**
   - **Neste navegador** (`localStorage 'fichaclin-aparencia'`): aplicada por `public/aparencia.js`,
     carregado de forma síncrona no `<head>`, antes de a página aparecer. Por isso não pisca o tema errado.
     É um arquivo, e não um script embutido, porque a CSP só aceita scripts do próprio endereço.
   - **Na conta** (`users.appearance`, `PUT /api/account/appearance`, com sessão completa): vale em qualquer
     computador.
   - **Ao entrar, nesta ordem:**
     1. a escolha feita na tela de entrada **nesta aba** é gravada na conta de quem entrou;
     2. senão vale a da conta;
     3. senão, o padrão (Sistema, Verde, Lateral).

     Quem nunca escolheu **não herda** a escolha de outra pessoa que usou o mesmo computador. O tema da versão
     anterior é aproveitado uma vez, na primeira entrada.
5. **Identidade do consultório separada da aparência pessoal:**
   - O logotipo e a **cor da marca** são do proprietário, valem para todos e dependem do recurso do plano
     (como já era o logotipo).
   - A cor da marca aparece no **monograma do consultório** (menu e prévia) e nos **prontuários exportados e
     impressos**. Não muda as cores da interface de ninguém.
   - Esse bloco passou de Configurações › Aparência para Configurações › Consultório. Aparência ficou só pessoal.
     Com o Workspace do Master (v0.12.0), ele fica em Workspace › Clínicas › Dados e identidade.
6. **Menu superior de verdade:**
   - uma barra com a identidade do consultório, os módulos com marcação do item atual, a busca, o aviso do
     teste e o menu da conta (Configurações, Aparência, Trocar consultório, Sair);
   - conteúdo centralizado e alinhado à barra;
   - entre 768 e 1199 px a barra se compacta (busca vira ícone, nome some);
   - **abaixo de 768 px vale sempre a navegação de celular** (barra com botão de menu e gaveta), qualquer que
     seja a preferência.
7. **Tela de entrada:** um botão discreto "Aparência" no canto superior direito, com modo e paleta. A troca é
   imediata e continua valendo depois do login.

## Alternativas consideradas

- **Guardar só no navegador:** rejeitada. Em computador compartilhado, a escolha de uma pessoa vira a tela
  das outras.
- **Cor do consultório como paleta padrão da equipe:** adiada. As chaves não batem com as paletas e
  competiriam com a escolha pessoal. Possível evolução: o proprietário sugere uma paleta inicial para quem
  ainda não escolheu.
- **Seletor de cor livre:** fora do escopo, por pedido explícito. As cinco paletas têm contraste conferido.

## Consequências

- **Migração 011:** acrescenta a coluna `users.appearance`, que pode ficar vazia. Os dados existentes não
  mudam.
- **Nova paleta:** um bloco em `tokens.css`, uma linha em `PALETTES` (`lib/appearance.tsx`) e a chave em
  `APPEARANCE_PALETTES` (API). Nenhum componente muda.
- **Troca de pessoa no mesmo computador:** a tela de entrada mostra a última aparência usada ali. Depois do
  login, a interface troca para a da pessoa.
- **`npm run check:contrast -w apps/web`:** confere o contraste das 10 combinações (WCAG AA) e a distância
  entre a cor principal e a cor de erro. Use-o ao criar ou ajustar paletas.

## Validação (28/11/2026)

- **Contraste:** 10 combinações aprovadas. O menor contraste numa paleta foi 5,06:1 (Rosa escuro). A menor
  distância entre a cor principal e a de erro foi ΔE 28 (Rosa escuro).
- **API:** 5 testes novos, de 106 no total, todos aprovados. Cobrem:
  - a escolha fica na conta e não muda colegas nem o consultório;
  - só aceita os valores definidos;
  - exige sessão completa;
  - um valor antigo inválido é ignorado;
  - a cor da marca vai para o documento e depende do plano.
- **Navegador, demonstração com dados fictícios:**
  - tela de entrada e painel inicial nas 10 combinações;
  - pacientes, odontograma, histórico, anamnese, agenda em calendário, diálogo com aviso de conflito, erro de
    formulário, aviso temporário, identidade do consultório e tela de Aparência;
  - menu superior em 1280, 1024 e 375 px;
  - escolha feita na tela de entrada mantida após o login;
  - outra pessoa no mesmo navegador recebe o padrão;
  - a escolha da primeira pessoa volta quando ela entra de novo.

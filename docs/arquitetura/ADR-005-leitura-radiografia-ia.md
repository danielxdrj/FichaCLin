# ADR-005 — Leitura de radiografia por IA que atualiza o Modelo 3D

- **Data:** 28/11/2026
- **Status:** Aceita e implementada para testes; uso com pacientes reais depende das pendências abaixo
- **Arquivos principais:** `apps/api/src/services/radiograph-reading.ts`, `apps/api/src/routes/readings.ts`,
  `apps/api/src/db/migrations/014_leitura_radiografia.sql`, `apps/web/src/lib/radiograph-reading.ts`,
  `apps/web/src/pages/record/Model3DTab.tsx`, `apps/web/src/components/Model3DViewer.tsx`

## Contexto

O Modelo 3D mostra uma arcada genérica com a situação do odontograma. A ideia do produto é que ele passe a refletir
o paciente: um "agente" lê a radiografia e ajusta cada dente (ausências, dentes inclusos e inclinados, tratamentos,
cárie com profundidade, lesão no ápice). É um diferencial, mas mexe com dado de saúde, com um serviço externo e
com o prontuário assinado.

## Decisão

1. **Posição do dente faz parte do odontograma.** Campos opcionais por dente: `eruption` (`parcial` = semi-incluso,
   `incluso`), `tilt` (inclinação mesiodistal em graus, positiva com a coroa para a mesial) e `periapical` (lesão no
   ápice). Dá para editar à mão (odontograma e dente isolado) e o 3D aplica: o dente afunda no osso e inclina em torno
   do colo; a lesão aparece no ápice de cada raiz. Versões antigas continuam válidas.
2. **A IA só sugere.** "Atualizar modelo" lê a radiografia mais recente e grava a leitura em `radiograph_readings`
   como `pendente`. O dentista escolhe as sugestões (as de confiança ≥ 0,6 vêm marcadas), vê o resultado no 3D e,
   se aplicar, assina uma nova versão do odontograma pela rota normal do prontuário (autor e CRO dele). A leitura
   fica `aplicada` (com a versão assinada) ou `descartada`; nada é apagado.
3. **Uma chamada, não um agente autônomo.** Cada leitura é uma única chamada à API do Claude (`claude-opus-5-5`,
   pensamento adaptativo, esforço alto), com saída estruturada validada por schema, `fallbacks: "default"` para
   recusas e o roteiro de leitura em cache. Mais rápida, mais barata e com menos dado de saúde retido do que um
   agente gerenciado. Estimativa: US$ 0,10 a 0,30 por radiografia (a medir).
4. **Roteiro odontológico no prompt.** Tipos de radiografia e o que cada um mostra, orientação da panorâmica
   (direito do paciente à esquerda), numeração FDI, radiopaco × radiolúcido, cárie só em M, D e O (vestibular e
   lingual se sobrepõem no 2D), escala de profundidade, erupção e inclinação (terceiros molares), ausência × incluso,
   lesão periapical, comparação com o odontograma atual e "não sei" em vez de inventar.
5. **O mínimo vai para a IA.** A imagem, a idade em anos e a situação dos dentes, sem nome, CPF nem observações
   livres. O roteiro pede para não transcrever dados escritos na imagem.
6. **Desligada por padrão.** Recurso `ai_radiografia` do plano Master **e** `AI_RADIOGRAPH_ENABLED=true` no servidor,
   com credenciais da Anthropic no ambiente (nunca no repositório). Limite de 20 leituras por hora por usuário.
   Auditoria da leitura, da abertura e da revisão, sem o conteúdo.

## Pendências antes de usar com pacientes reais

- **LGPD:** radiografia é dado de saúde e a leitura a envia para a Anthropic, fora do Brasil (operador e
  transferência internacional). Falta contrato de tratamento de dados (de preferência com retenção zero),
  atualizar política de privacidade e termos, e definir como informar o paciente (cuidado extra com menores).
- **ANVISA:** software que analisa imagem para apoiar diagnóstico pode ser enquadrado como dispositivo médico
  (RDC 657/2022). Precisa de avaliação regulatória antes de oferecer aos clientes.
- **Acerto medido:** montar um conjunto de radiografias já laudadas por dentistas (sem identificação) e medir
  acerto por tipo de achado antes de divulgar. Modelos de imagem gerais erram mais em cárie pequena, numeração em
  regiões apinhadas e medidas.
- **Implante:** o odontograma ainda não tem essa situação; a sugestão aparece, mas não é aplicada.

## Consequências

- O 3D continua genérico na anatomia; a posição e a situação vêm do odontograma assinado, venham da mão ou da IA.
- Radiografia é 2D: rotação e posição vestibulolingual exigem tomografia (fase futura, com os arquivos de scanner).
- A versão das instruções (`READING_PROMPT_VERSION`) e o modelo ficam gravados em cada leitura, para comparar
  resultados quando o roteiro mudar.

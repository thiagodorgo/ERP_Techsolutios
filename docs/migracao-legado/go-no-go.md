# Go/no-go

O verificador recebe a etapa da solicitação. A composição do serviço vincula as origens ao lote aprovado. O verificador relê essas origens a cada avaliação, verifica o vínculo ao lote, snapshot e head e calcula o resultado. Os hashes públicos saem da medição validada. Cada origem ausente tem motivo próprio no relatório.

A F10a entrega o contrato e os validadores puros. A leitura operacional dos registros privados e do ambiente pertence à F10b. Enquanto não existir a origem operacional comprovada para a etapa, o gate correspondente fica bloqueado. A junta de virada e a ordem expressa do dono autorizam a abertura.

As ferramentas de medição e leitura operacional já estão disponíveis em
`cutover.sh --record-evidence`, `rehearsal-step.ts` e `cutover.sh --dry-run --origins`.
As faltas de execução e registros abaixo não são prova de ausência dessas ferramentas:
referem-se às evidências privadas do lote aprovado, ainda necessárias para o aceite.
O fechamento por `cutover.sh --seal-package` segue a sequência
[candidato, dry-run e pacote final](roteiro-corte.md#do-candidato-ao-pacote-final).
Gerar o arquivo selado não preenche esses aceites.

| Gate | Origem de prova | Verificação | Teste |
|---|---|---|---|
| 01 | Resultado da sonda de congelamento da fonte no ambiente do corte | Prova do bloqueio de escrita; falta a sonda da F10b. | T-10A-01 |
| 02 | Snapshot e manifesto finais, versões do contrato, código e transformadores aprovados | Releitura e comparação das versões e dos arquivos; falta o pacote final da F10b/F10d. | T-10A-01, T-10A-04 |
| 03 | Dados de dinheiro do lote usados por `reconcileLegacySnapshot` | Recalcular o relatório com o motor de reconciliação e aplicar o bloqueador `MONEY_UNEXPLAINED`. | T-10A-06 |
| 04 | Registros fiscais usados pelo mesmo motor | Cruzar os documentos; bloquear duplicidade, reemissão ou diferença. | T-10A-08 |
| 05 | Inventário de chaves de origem e destino usado pelo mesmo motor | Recalcular o destino de cada leitura: preservada, em espera ou `structure_only`. | T-10A-07 |
| 06 | Manifesto de mídia M14-07 com classificação indispensável | Exigir todas as referências indispensáveis armazenadas e verificadas; falta o manifesto privado vinculado ao ensaio. | T-10A-08 |
| 07 | Manifesto M14-07 e registro escrito de pedido de reposição da mídia | Conferir pedido, responsável, prazo e aceite por referência pendente; falta a junção dos registros privados. | T-10A-08, T-10A-14 |
| 08 | Pendências do lote na área de espera e registro de aceites | Impedir bloqueante aberta; conferir cada aceite formal não bloqueante e o prazo; falta o registro consolidado vinculado ao ensaio. | T-10A-01 |
| 09 | Inventário nominal de fluxos em uso e resultados individuais da paridade | Exigir os 89 IDs do inventário, aprovados uma única vez; falta o inventário operacional com os resultados. | T-10A-09 |
| 10 | Registros de uso e aceite de T5/T7 no M14-08 | Exigir as duas telas disponíveis, cada uma com aceite datado e vinculado; falta a publicação dos registros do ensaio. | T-10A-10 |
| 11 | Artefato realmente restaurado e contagens do `scripts/restore-drill.sh` | Conferir artefato, resultado e contagens; falta persistir prova vinculada ao snapshot, sem executar o drill dentro do verificador puro. | T-10A-10 |
| 12 | Recibos privados `pre_open` e `post_open` do M14-11 | Validar campos, digest recalculado, identidade e igualdade dos eventos. O ensaio produz o arquivo das duas voltas (`rehearsal-step.ts`); falta a execução real. | T-10A-10 |
| 13 | Recibo privado do ensaio de aceite e recibos dos módulos M01–M13 | Exigir o contrato para aceite e o catálogo completo; faltam os recibos operacionais e a composição do ensaio F10b. | T-10A-02, T-10A-03, T-10A-04, T-10A-14 |
| 14 | Duração de cada fase no recibo do ensaio e janela acordada | Recalcular `ceil(maior fase × 1,5) + testes e aceite`; falta a medição da F10b. | T-10A-05 |
| 15 | Escala do ensaio e registro de aceites escritos, com consolidação do administrador do grupo | Cruzar os responsáveis e as datas de todas as áreas e conferir o consolidado; falta o registro auditado do ensaio. | T-10A-11 |
| 16 | Confirmação em `segredos-do-legado.md`, verificada por `scripts/legacy-import/vault-check.mjs` | Exigir rotação/desativação anterior ao primeiro ensaio; falta a execução vinculada a esse ensaio. | T-10A-01, T-10A-14 |
| 17 | Resumos que seriam publicados | Aplicar a allowlist aos artefatos e calcular seus hashes; falta o pacote de artefatos do ensaio. | T-10A-12, T-10A-13 |
| 18 | Resultado da sonda de efeitos externos no ensaio | Exigir zero efeitos; falta a sonda da F10b. | T-10A-01 |

O checklist inclui `D-DONO-0612-M14-LOTE1`, `D-DONO-0712-M14-LOTE2` e `D-DONO-0712-M14-MIDIA-PRAZO`. O prazo da mídia é 22/12/2026 e o ensaio de aceite começa a partir dessa data. Pendências aceitas permanecem visíveis. O resumo público divulga agregados e hashes, sem nomes, caminhos ou identificadores privados.

| Decisão do dono | Aplicação ao portão |
|---|---|
| `D-DONO-0612-M14-LOTE1` | Lote identificado por escopo, snapshot e versões; linhas de teste preservadas fora dos totais; mídia indispensável e pendências de dinheiro/fiscal bloqueiam; rotação antes do primeiro ensaio. |
| `D-DONO-0712-M14-LOTE2` | Primeiro ensaio técnico, segundo de aceite em ambiente descartável; responsáveis por área e consolidação escrita do administrador; congelamento comprovado; duas provas de rollback; autorização da junta no evento. |
| `D-DONO-0712-M14-MIDIA-PRAZO` | Aceite a partir de 22/12/2026 em São Paulo; mídia opcional ausente conserva a referência e exige pedido e prazo. |

## F10c/F10d — ensaios e pacote (artefatos sintéticos)

A F10c entrega a forma dos dois ensaios e a comparação; a F10d sela o pacote. Como a origem operacional
(recibos privados reais) pertence à F10b e ao evento, os artefatos aqui são **sintéticos e sanitizados** —
nenhum dado do legado real: `organization-synthetic`, `batch-synthetic`, snapshot `a…64`, manifesto `b…64`,
head `c…40`, `cutover_contract@1`, `transformers@12`. Eles provam a maquinaria, não substituem as provas de produção.

| Artefato | Conteúdo | Teste que fica vermelho sem ele |
|---|---|---|
| `ensaios/ensaio-1.public.json` | Primeiro ensaio, técnico (`rehearsal-1`), restore + `pre_open`/`post_open` passando. | T-10C-01…04 |
| `ensaios/ensaio-2.public.json` | Segundo ensaio, aceite (`rehearsal-2`), mesma identidade, aceite datado ≥ 22/12/2026. | T-10C-01…04 |
| `ensaios/comparacao.public.json` | `consistent: true`, `differences: []`, refs `rehearsal-1`/`rehearsal-2`. | T-10C-03 |
| `cutover-ready.public.json` | Saída de `sealCutoverPackage` (`cutover_package@3`) para os ensaios sintéticos: `blocked`, com a lista do que falta, `integrity_sha256` `49ffc8c2…c4005`. | T-10D-01, T-10D-02 |

- **T-10C-01** mesmo lote/versões nos dois ensaios; **T-10C-02** segundo é aceite com `execution_ref` próprio;
  **T-10C-03** `compareIntegralRehearsals` sem divergência; **T-10C-04** restore + `validateRollbackProof` pré/pós passam.
- **T-10D-01** o pacote público é exatamente a saída do selo para os ensaios sintéticos, sem edição à mão. Ele referencia
  o ensaio de aceite, o manifesto final (`b…64`), as duas provas de volta do ensaio 2 e a janela, e fica `blocked`.
- **T-10D-02** hash sintético não vira "pronto". O recibo de restore, carga, contagens ou aprovações cujo hash não sai do
  próprio conteúdo é recusado; mesmo com esses recibos íntegros, o pacote continua `blocked`
  (`operational_rehearsal_pending`) enquanto faltar medição, e `missing_evidence` nomeia cada uma. Adulterar qualquer
  campo quebra o selo.
- Os artefatos são **sintéticos e provam a maquinaria**, não a execução. O gate permanece `blocked` até as medições
  abaixo serem feitas no evento.

Para sair de `blocked`, o selo exige em `operational_evidence`, todas do mesmo escopo e com o hash do próprio conteúdo:

| `missing_evidence` | O que a medição precisa trazer |
|---|---|
| `technical_rehearsal` | Primeiro ensaio integral: `execution_ref`, início e fim, `restore_seconds` e `post_open_seconds` maiores que zero. |
| `acceptance_rehearsal` | Segundo ensaio, outra execução, iniciado depois do fim do primeiro; é o mesmo recibo citado pela prova `acceptance_rehearsal`. |
| `measured_restore` | Bytes e hash da cópia, hash do arquivo restaurado igual, contagens esperadas e restauradas iguais; é o mesmo recibo da prova `restore`. |
| `final_dry_run` | Ensaio seco depois do aceite, sem efeito externo, citando o `content_sha256` do pacote conferido. Mudou uma prova, ele deixa de valer. |

Os quatro recibos são gravados por `cutover.sh` (comandos em `roteiro-corte.md`, "Gravação das medições"), que mede e
recusa número digitado.

O selo confere forma, coerência e vínculo; não sabe se alguém inventou os números. A autenticidade das medições é
conferida pela junta no recibo privado, e a abertura segue bloqueada por fora do pacote.

### FALTA — ensaio integral (não simulado)

As seguintes evidências **ainda não foram executadas** e não são fabricadas neste repositório; cada uma é operação
sobre o ambiente descartável e sobre o lote aprovado, fora de PR:

1. **Duas execuções integrais** (primeira técnica, segunda de aceite) com recibos privados `restore`, `pre_open` e
   `post_open` medidos de verdade — os JSONs acima são a FORMA sintética, não a medição.
2. **Restore medido** com `scripts/restore-drill.sh` (ou o comando equivalente aprovado), registrando bytes, contagens
   antes/depois e hash do artefato restaurado.
3. **Dry-run final** `cutover.sh --dry-run` sobre o pacote exato aprovado, conferindo hashes e o recibo de prontidão.

Enquanto esses três itens não existirem e forem registrados no recibo privado vinculado ao snapshot, o pacote público
permanece `blocked` (`operational_rehearsal_pending`) e a junta/ordem do dono não podem abrir o corte.

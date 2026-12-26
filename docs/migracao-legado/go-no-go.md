# Go/no-go

O verificador recebe a etapa da solicitação. A composição do serviço vincula as origens ao lote aprovado. O verificador relê essas origens a cada avaliação, verifica o vínculo ao lote, snapshot e head e calcula o resultado. Os hashes públicos saem da medição validada. Cada origem ausente tem motivo próprio no relatório.

A F10a entrega o contrato e os validadores puros. A leitura operacional dos registros privados e do ambiente pertence à F10b. Enquanto não existir a origem operacional comprovada para a etapa, o gate correspondente fica bloqueado. A junta de virada e a ordem expressa do dono autorizam a abertura.

| Gate | Origem de prova | Verificação |
|---|---|---|
| 01 | Resultado da sonda de congelamento da fonte no ambiente do corte | Prova do bloqueio de escrita; falta a sonda da F10b. |
| 02 | Snapshot e manifesto finais, versões do contrato, código e transformadores aprovados | Releitura e comparação das versões e dos arquivos; falta o pacote final da F10b/F10d. |
| 03 | Dados de dinheiro do lote usados por `reconcileLegacySnapshot` | Recalcular o relatório com o motor de reconciliação e aplicar o bloqueador `MONEY_UNEXPLAINED`. |
| 04 | Registros fiscais usados pelo mesmo motor | Cruzar os documentos; bloquear duplicidade, reemissão ou diferença. |
| 05 | Inventário de chaves de origem e destino usado pelo mesmo motor | Recalcular o destino de cada leitura: preservada, em espera ou `structure_only`. |
| 06 | Manifesto de mídia M14-07 com classificação indispensável | Exigir todas as referências indispensáveis armazenadas e verificadas; falta o manifesto privado vinculado ao ensaio. |
| 07 | Manifesto M14-07 e registro escrito de pedido de reposição da mídia | Conferir pedido, responsável, prazo e aceite por referência pendente; falta a junção dos registros privados. |
| 08 | Pendências do lote na área de espera e registro de aceites | Impedir bloqueante aberta; conferir cada aceite formal não bloqueante e o prazo; falta o registro consolidado vinculado ao ensaio. |
| 09 | Inventário nominal de fluxos em uso e resultados individuais da paridade | Exigir os 89 IDs do inventário, aprovados uma única vez; falta o inventário operacional com os resultados. |
| 10 | Registros de uso e aceite de T5/T7 no M14-08 | Exigir as duas telas disponíveis, cada uma com aceite datado e vinculado; falta a publicação dos registros do ensaio. |
| 11 | Artefato realmente restaurado e contagens do `scripts/restore-drill.sh` | Conferir artefato, resultado e contagens; falta persistir prova vinculada ao snapshot, sem executar o drill dentro do verificador puro. |
| 12 | Recibos privados `pre_open` e `post_open` do M14-11 | Validar campos, digest recalculado, identidade e igualdade dos eventos; falta o produtor M14-11. |
| 13 | Recibo privado do ensaio de aceite e recibos dos módulos M01–M13 | Exigir o contrato para aceite e o catálogo completo; faltam os recibos operacionais e a composição do ensaio F10b. |
| 14 | Duração de cada fase no recibo do ensaio e janela acordada | Recalcular `ceil(maior fase × 1,5) + testes e aceite`; falta a medição da F10b. |
| 15 | Escala do ensaio e registro de aceites escritos, com consolidação do administrador do grupo | Cruzar os responsáveis e as datas de todas as áreas e conferir o consolidado; falta o registro auditado do ensaio. |
| 16 | Confirmação em `segredos-do-legado.md`, verificada por `scripts/legacy-import/vault-check.mjs` | Exigir rotação/desativação anterior ao primeiro ensaio; falta a execução vinculada a esse ensaio. |
| 17 | Resumos que seriam publicados | Aplicar a allowlist aos artefatos e calcular seus hashes; falta o pacote de artefatos do ensaio. |
| 18 | Resultado da sonda de efeitos externos no ensaio | Exigir zero efeitos; falta a sonda da F10b. |

O checklist inclui `D-DONO-0612-M14-LOTE1`, `D-DONO-0712-M14-LOTE2` e `D-DONO-0712-M14-MIDIA-PRAZO`. O prazo da mídia é 22/12/2026 e o ensaio de aceite começa a partir dessa data. Pendências aceitas permanecem visíveis. O resumo público divulga agregados e hashes, sem nomes, caminhos ou identificadores privados.

| Decisão do dono | Aplicação ao portão |
|---|---|
| `D-DONO-0612-M14-LOTE1` | Lote identificado por escopo, snapshot e versões; linhas de teste preservadas fora dos totais; mídia indispensável e pendências de dinheiro/fiscal bloqueiam; rotação antes do primeiro ensaio. |
| `D-DONO-0712-M14-LOTE2` | Primeiro ensaio técnico, segundo de aceite em ambiente descartável; responsáveis por área e consolidação escrita do administrador; congelamento comprovado; duas provas de rollback; autorização da junta no evento. |
| `D-DONO-0712-M14-MIDIA-PRAZO` | Aceite a partir de 22/12/2026 em São Paulo; mídia opcional ausente conserva a referência e exige pedido e prazo. |

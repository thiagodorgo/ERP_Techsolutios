# Reconciliação da migração legada

O bloco `B-LEG-M14-09` produz um relatório agregado por lote antes do corte. A fonte deve fechar com os destinos por conjunto de chaves: `lidas = preservadas + em espera + structure_only`. Dinheiro é calculado em centavos inteiros, separado em calculado, cobrado, pago, estornado, líquido e saldo. A chave opaca de cada baixa impede contagem duplicada; duas ocorrências da mesma chave com valores diferentes falham fechado.

O relatório também fecha documentos fiscais por tipo, série e situação, e mídia por referências e objetos. Linha marcada `record_class=test` permanece no arquivo, aparece na contagem de excluídas e não entra em total financeiro. Qualquer diferença financeira não explicada gera `MONEY_UNEXPLAINED` e deixa o relatório `blocked`; fiscal divergente e mídia indispensável ausente também bloqueiam.

`GET /api/v1/legacy-import/batches/:batchId/reconciliation` exige simultaneamente `legacy_import:read` e `legacy_import:read_reconciliation`. A resposta contém somente agregados, códigos controlados, referências opacas e o SHA-256 de integridade. Ela nunca contém chaves de origem, CPF, placa, e-mail, `tenant_id`, caminho, bucket, `storage_key`, base64 ou conteúdo binário.

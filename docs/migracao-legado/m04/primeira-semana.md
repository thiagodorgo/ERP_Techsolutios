# Primeira semana pós-abertura — M04-09

Janela de cinco dias úteis, iniciada no primeiro dia útil após a abertura. O administrador do
grupo e os líderes de Operação e Financeiro conferem os critérios e registram o encerramento.
O Financeiro do piloto exporta e importa diariamente enquanto houver resto e durante a janela
de compensação do provedor, mesmo que ultrapasse os cinco dias de acompanhamento inicial.

## Critérios de encerramento

- Toda origem com destino declarado e toda diferença monetária encerrada em zero ou aceite
  financeiro escrito por grupo, campo e valor com sinal, anterior à execução, por designado
  habilitado e independente, com justificativa, responsável e prazo (contrato §14=B).
- Nenhum título/entrada duplicado; nenhum repasse em dobro por obrigação (D11/Q16).
- Cobrança antiga: quitação confirmada ou risco rastreado com reemissão vinculada pelo novo fluxo;
  restos conciliados por obrigação, com extrato diário coberto.
- Mídia indispensável resolvida; pendências aceitas permanecem visíveis e com prazo.
- Fatos pós-abertura reentrados uma única vez, com vínculo original (pagamento, nota, webhook,
  entrada) e reconciliação M14-11 verde.

## Rotina diária

`export` → `import` → conciliação por obrigação (pago antes e ainda não compensado incluído);
intervalo já devido sem cobertura bloqueia; dia sem movimento exige export válido com contagem zero.

Nenhuma etapa pós-abertura restaura ou substitui dados do ERP; nada de estorno/reemissão automática
como forma de reentrada.

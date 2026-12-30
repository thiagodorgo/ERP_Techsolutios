# Ensaio descartável M09 (07b)

O job `backend-postgres` roteia `tests/leg-m09-07-rehearsal-db.test.ts` pela convenção `-db.test.ts`. O teste prepara duas organizações sintéticas independentes no PostgreSQL descartável do job. A mesma fixture e versões dão a identidade esperada aos dois lotes. A segunda execução injeta uma falha antes da segunda tabela, depois de confirmar a primeira. Cada execução registra a espera de origem, decide a pendência e retoma o lote pelo runner e repositório de produção.

O TAP produz dois diagnósticos JSON `m09_rehearsal@1`. Cada diagnóstico guarda métricas, versões, códigos e referências opacas. `executionRef` e `batchRef` devem ser distintos. `snapshotSha256`, `scopeSha256`, versões, `outcomeSha256`, partições e códigos devem coincidir. A duração mede cada execução individual. A amostra valida o registro de origem, o mapa, o destino vivo e a entrada no acervo pela mesma organização.

No GitHub, o executor PostgreSQL publica duas linhas JSON após o sucesso da suíte. Cada linha contém a versão e o estado do recibo, as referências opacas de execução e lote, os resumos do resultado, da cópia e do escopo, e a duração. O job falha quando a suíte passa sem produzir os dois recibos ou quando as referências e os resumos são incompatíveis.

A fatia 07c exige duas linhas JSON com `status` igual a `ready` no mesmo head verde do GitHub. Registre o head e o identificador da execução do CI com as duas linhas. O recibo público usa referências opacas. O teste usa os IDs internos dos lotes somente durante a validação. A prontidão final continua sujeita ao cenário ponta a ponta.

## Situação da primeira prova

O ensaio curto em memória passou após a restauração do controle de efeito externo. O projetor arquiva o chamado encerrado e o exclui da projeção de ordem e despacho. O teste do PostgreSQL exige `live = 0` para essa classe e registra `M09_COMPLETED_LIVE_TARGET` se houver alvo vivo na carga descartável. Os dois recibos aguardam a execução no GitHub.

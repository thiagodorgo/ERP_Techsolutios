# Go/no-go do corte financeiro — M04-09

O relatório público registra o **mecanismo aprovado** (`mechanismApproved: true`); ele **não**
autoriza a abertura. A autorização de produção é um ato separado da junta do dia, registrado no
repositório privado de evidências.

Os JSONs desta pasta são exemplos sintéticos reproduzidos por testes em memória. Seus heads,
tempos e aceites declarados não comprovam execução operacional nem assinatura real. Sem os
comprovantes privados dos dois ensaios e das áreas, a decisão operacional permanece **NO-GO**.

Os responsáveis de área seguem segregados (plano `:45-49`), com aceite escrito, datado e auditado,
consolidado pelo administrador do grupo:

| Área | Responsabilidade | Limite |
|---|---|---|
| Técnico | sonda de freeze, carga, reconciliação | não decide go/no-go |
| Financeiro | saldos, títulos, entradas, estornos, pagamentos, notas, impressos | participa do rollback com pagamento/nota |
| Operação | aberto, histórico, acervo, espera, documentos | não aceita diferença monetária |
| Segurança/Dados | RLS, allowlist, arquivo, ausência de segredo | acesso à evidência bruta privado/mínimo |
| Administrador do grupo | consolida aceites | não substitui o responsável de cada área |

## Bloqueadores (códigos fixos)

A lista completa é `FINANCIAL_CUTOVER_BLOCKER_CODES`. Entre eles: `MONEY_ACCEPTANCE`, `GROUP_ATTRIBUTION`,
`DESTINATION_PARTITION`, `DUPLICATE_PAYOUT`, `POST_OPEN_DELTA`, `CUTOVER_CHARGE_RISK`,
`CUTOVER_CANCEL_EVIDENCE`, `CUTOVER_REISSUE`, `CUTOVER_STATEMENT`, `CUTOVER_FISCAL`,
`CUTOVER_PARITY`, `ROLLBACK_UNREADABLE` (a volta não conseguiria reler), `CUTOVER_COUNT`, `CUTOVER_MEDIA` (final), `CUTOVER_MEDIA_PROVISIONAL`
(rehearsal1), `ROTATION_PROOF`, `RECONCILIATION_WITNESS`, `RECONCILIATION_STALE`,
`ARCHIVE_COVERAGE`, `SETTLEMENT_COLLISION`, `IMPORTER_GATEWAY_CALL`, `OLD_GATEWAY_ACTIVE`.

A evidência leva em `snapshot.carried` a cópia exata de `counts.carried` do relatório da carga. O portão confere o selo:
resumo diferente do gravado não abre.

Um `GRAVE` reproduzível basta para voltar; para abrir, as duas cadeiras precisam aprovar. A junta
de virada decide em produção; o PR prova o mecanismo.

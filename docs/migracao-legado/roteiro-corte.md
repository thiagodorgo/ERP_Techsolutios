# Roteiro de corte

Em T−7 confirme aceite do segundo ensaio, inventário e versões congelados, restore e as duas provas de volta atrás, responsáveis e janela acordada.

Em T0 bloqueie a escrita na origem, prove o bloqueio, drene sessões e jobs e mantenha o ERP fechado para escrita. Gere e confira os hashes do snapshot e do manifesto finais. Se a origem ainda escreve, pare antes de qualquer carga.

Antes da abertura confira núcleo, arquivo, chaves, contagens, saldos, fiscal, mídia, acessos e smoke sem emissão real. A abertura depende do voto da junta sobre o objeto exato e da ordem expressa do dono.

O comando `cutover.sh --verify-package <pacote.json> <aprovacao.json>` confere
o pacote pelo digest e pela identidade constantes da aprovação privada emitida
para o lote. A aprovação de conferência contém `identity`, com a referência
opaca da organização, e `integrity_sha256`. A conferência lê somente os dois
arquivos. O ensaio seco mantém a abertura bloqueada.

`cutover.sh --verify-authorization <pacote.json> <aprovacao.json> <recibo.json>`
acrescenta a conferência seca do recibo privado. Confere o objeto, o prazo,
o registro de uso, a unanimidade e a ordem expressa. A origem auditada
do recibo e a execução do corte pertencem ao evento operacional.

## Escritores a conferir antes da abertura

Inventário inicial de F10b. Cada integração deve observar a política de virada no executor que grava, antes de travar processo, período ou lote. As operações de corte e volta precisam da trava exclusiva da mesma organização. A leitura de estado com `FOR UPDATE` no leitor da virada cobre apenas a linha persistida.

| Entrada | Unidade que grava ou produz efeito | Cobertura e prova exigida |
|---|---|---|
| `/impound-processes/:processId/charges/settle` | [charge.service.ts](../../src/modules/charging/charge.service.ts), `settle`, com a unidade de quitação de [charge-prisma.repository.ts](../../src/modules/charging/charge-prisma.repository.ts) | Consulta a política antes das travas financeiras. T-10B-EST-W prova recusa antes dos efeitos e operação normal após abertura. |
| `/impound-processes/:processId/settlement-receipt/:id/reverse` | [charge.settlement-reversal.ts](../../src/modules/charging/charge.settlement-reversal.ts), estorno no executor da quitação | Consulta a política nos estornos manuais antes de travar período e vaga. T-10B-EST-REV cobre bloqueio e replay. |
| `/legacy-import/run` | [import-batch.runner.ts](../../src/modules/legacy-import/import-batch.runner.ts), `LegacyImportBatchRunner.run`; passadas e fecho do lote sob lease | Pendente. Provar observância em cada unidade persistente, inclusive na retomada e nas projeções, antes dos efeitos do lote. |
| `/impound-processes/:processId/online-payment` e reemissão | [impound-payment-prisma.repository.ts](../../src/modules/impound-payments/impound-payment-prisma.repository.ts), onde a criação grava intenção e livro e arma o despacho | Pendente. Provar que a recusa preserva intenção, livros e fila. |
| `runPatioChargeDispatch` | [patio-charge.dispatch.ts](../../src/modules/impound-payments/patio-charge.dispatch.ts), posse do item, chamada ao provedor e confirmação | Pendente. Provar ausência de nova chamada externa durante o bloqueio e reconciliação de uma chamada que já estava em curso. |
| `applyOnlinePayment`, acionada pela fila de notificações do provedor | [impound-payment.online-apply.ts](../../src/modules/impound-payments/impound-payment.online-apply.ts), gravação financeira em `runner.run`; o fluxo lê o calendário antes do executor que trava períodos e processo | Pendente. Provar que a notificação continua recuperável e que o bloqueio precede baixa, crédito, estorno ou ajuste. Conferir também as entradas de reconsulta e de aplicação da retenção. |
| `/impound-processes/:processId/release/consume` | [release-prisma.repository.ts](../../src/modules/release/release-prisma.repository.ts), `consumeReleaseAtomic` sob os locks da liberação e do processo | Pendente. Provar estado intacto de liberação, processo, vaga, custódia e cobrança. Conferir demais vias de retirada no censo final. |
| `/impound-processes/:processId/charges/:chargeId/nfse` | [fiscal-document-prisma.repository.ts](../../src/modules/fiscal/fiscal-document-prisma.repository.ts), `executeIssue` e reserva do documento | Pendente. Provar ausência de documento ou mensagem nova; incluir cancelamento e documento manual no censo final. |
| `createNationalNfseDispatchJobHandler` | [national-nfse-dispatch.job.ts](../../src/modules/fiscal/national-nfse-dispatch.job.ts), despacho fiscal em fila | Pendente. Conferir emissão, cancelamento e atualização, e provar que efeitos iniciados podem ser retomados sem duplicação. |
| `createChargingAccrueDailyJobHandler` | [charge.jobs.ts](../../src/modules/charging/charge.jobs.ts), rotina que aciona a apropriação de diárias | Pendente. Provar ausência de novo lançamento enquanto a virada bloqueia escrita. |

Revalidar as entradas HTTP, jobs e importadores com o montador, incluindo o executor, a ordem de locks e a prova de recusa antes de efeitos para cada via. Manter a abertura bloqueada até confirmar a cobertura da trava e as provas de volta no mesmo executor.

## Conferência financeira da abertura

Na etapa de abertura, confira o parecer financeiro da mesma organização, do
mesmo lote e das mesmas versões sob a trava do corte. O serviço exige que o
leitor injetado devolva `overall: "ready"` e uma lista `blockers` vazia.
Se aparecer `financial_gate_blocked`, mantenha a escrita fechada. Confira
com a equipe financeira se o leitor está ligado e se o parecer corresponde
ao corte em análise. Corrija a pendência na origem e repita a conferência
do conjunto de provas. Um parecer favorável ainda exige os demais portões,
o voto da junta e a ordem do dono.

O comando desta versão usa o repositório sem o leitor financeiro. Na etapa
`opening`, a simulação por essa entrada fica bloqueada até a integração.
A conferência de um pacote ou recibo isolado não libera a escrita.

# Roteiro de corte

Em T−7 confirme aceite do segundo ensaio, inventário e versões congelados, restore e as duas provas de volta atrás, responsáveis e janela acordada.

T0 é o instante marcado para a abertura, depois do fim previsto da carga. No congelamento, bloqueie a escrita na origem, prove o bloqueio, drene sessões e jobs e mantenha o ERP fechado para escrita. Gere e confira os hashes do snapshot e do manifesto finais. Se a origem ainda escreve, pare antes de qualquer carga.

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
| `/legacy-import/run` | [import-batch.runner.ts](../../src/modules/legacy-import/import-batch.runner.ts), `LegacyImportBatchRunner.run`; passadas e fecho do lote sob lease | Coberta. `assertCutoverLoad` compara organização, lote, versões, fase e dreno na transação de cada unidade. Prova em `legacy-cutover-edges`. |
| `/impound-processes/:processId/online-payment` e reemissão | [impound-payment-prisma.repository.ts](../../src/modules/impound-payments/impound-payment-prisma.repository.ts), onde a criação grava intenção e livro e arma o despacho | A guarda central de `/api/v1` ([cutover-work.ts](../../src/modules/legacy-import/cutover-work.ts)) recusa com 409 antes do serviço, sem intenção, livro ou fila. Prova em `legacy-cutover-edges`. |
| `runPatioChargeDispatch` | [patio-charge.dispatch.ts](../../src/modules/impound-payments/patio-charge.dispatch.ts), posse do item, chamada ao provedor e confirmação | Coberta. Congelada, a fila não reserva, não gasta tentativa e não confirma a posse; o envio guarda recibo de dreno até o resultado ser conhecido. Prova em `legacy-cutover-dispatch`. |
| `applyOnlinePayment`, acionada pela fila de notificações do provedor | [impound-payment.online-apply.ts](../../src/modules/impound-payments/impound-payment.online-apply.ts), gravação financeira em `runner.run`; o fluxo lê o calendário antes do executor que trava períodos e processo | Coberta. O aviso verificado fica na caixa durável e a unidade financeira recusa a baixa antes de qualquer trava ou gravação; a reconsulta aplica depois da abertura. Prova em `n9-onlbaixa`. |
| `/impound-processes/:processId/release/consume` | [release-prisma.repository.ts](../../src/modules/release/release-prisma.repository.ts), `consumeReleaseAtomic` sob os locks da liberação e do processo | A guarda central de `/api/v1` ([cutover-work.ts](../../src/modules/legacy-import/cutover-work.ts)) recusa com 409 antes do serviço. Os portais públicos passam pela mesma admissão, com prova em `legacy-cutover-portals`. |
| `/impound-processes/:processId/charges/:chargeId/nfse` | [fiscal-document-prisma.repository.ts](../../src/modules/fiscal/fiscal-document-prisma.repository.ts), `executeIssue` e reserva do documento | A guarda central de `/api/v1` ([cutover-work.ts](../../src/modules/legacy-import/cutover-work.ts)) recusa com 409 antes do serviço. Cancelamento e documento manual usam o mesmo prefixo. |
| `createNationalNfseDispatchJobHandler` | [national-nfse-dispatch.job.ts](../../src/modules/fiscal/national-nfse-dispatch.job.ts), despacho fiscal em fila | Coberta. O executor de filas pede admissão antes de reservar a tarefa, e o despacho municipal guarda recibo de dreno enquanto o resultado é incerto. Prova em `legacy-cutover-edges`. |
| `createChargingAccrueDailyJobHandler` | [charge.jobs.ts](../../src/modules/charging/charge.jobs.ts), rotina que aciona a apropriação de diárias | Coberta. A apropriação pede admissão por organização antes da fatia de lançamentos ([charge.accrual.service.ts](../../src/modules/charging/charge.accrual.service.ts)). |

Entradas públicas fora de `/api/v1` também passam pela admissão: portal do
proprietário, portal da autoridade, link do leiloeiro e emissão de CT-e. Com a
organização congelada, os portais respondem 503 com texto neutro, sem revelar a
virada nem a validade da sessão. A consulta continua disponível.

A guarda `legacy-cutover-boundaries` falha quando uma rota, tarefa ou envio novo
entra sem classificação. Antes do corte, rode essa guarda e as provas de banco da
virada no commit exato que será usado e repita a conferência se ele mudar.

## Conferência financeira da abertura

Na etapa de abertura, confira o parecer financeiro da mesma organização, do
mesmo lote e das mesmas versões sob a trava do corte. O ERP calcula
o parecer na hora, a partir da evidência privada, por `createFinancialReadiness`.
Ela só vale se for a do pacote final, do commit, do retrato, do manifesto, do
transformador e do lote correntes, com a conciliação citada gravada no banco.
Se aparecer `financial_gate_blocked`, mantenha a escrita fechada. Confira
com a equipe financeira se a evidência foi entregue e se corresponde
ao corte em análise. Corrija a pendência na origem e repita a conferência
do conjunto de provas. Um parecer favorável ainda exige os demais portões,
o voto da junta e a ordem do dono.

O comando `cutover.sh` não abre a escrita. A abertura é composta só por
`composePrismaCutoverTransitions`, que já liga o portão financeiro. Só o comando
`cutover-transition.ts` a chama, seco por padrão e apenas em banco desta máquina. Sem a evidência, a etapa `opening` e a transição de abertura ficam bloqueadas com
`financial_gate_blocked`. A conferência de um pacote ou recibo isolado também não
libera a escrita.

## Pacote selado e conferência seca

O pacote público `docs/migracao-legado/cutover-ready.public.json` é selado por `sealCutoverPackage`
(`cutover_package@3`) com `integrity_sha256` `49ffc8c2e0b4e2eec41a3ad06a27af0d32ed8b463ab203df7719cf6a445c4005`
e status `blocked`: ele prova a maquinaria do selo, não a execução.
`cutover.sh --verify-package` confere esse digest contra a aprovação privada (identidade opaca + `integrity_sha256`) e,
com o pacote íntegro e bloqueado, imprime `blocker_codes` e `missing_evidence`: as medições que ainda faltam.
O formato de cada medição está em `go-no-go.md`.
A adulteração de qualquer hash do pacote devolve `blocked` (T-10D-02). O ensaio seco conserva a abertura bloqueada:
a autorização (`--verify-authorization`) exige junta unânime + ordem expressa e nunca abre sozinha.

### Do candidato ao pacote final

Depois dos dois ensaios, monte a entrada privada do selo com os recibos medidos.
`bash scripts/legacy-import/cutover.sh --seal-package <entrada.json> <pacote-novo.json>`
chama `sealCutoverPackage`, sem conexão com banco, carga ou abertura. O destino deve
ser novo e ficar fora do repositório. O comando grava também o resultado bloqueado:
código 1 significa que há impedimentos; código 0 significa pacote pronto para
conferência. Ambos conservam `opening: blocked` na saída. Código 2 indica uso inválido.
Erro de leitura, entrada ou gravação retorna 1 e não deve ser tratado como pacote produzido.

A entrada usa o contrato `CutoverPackageInput` de `src/modules/legacy-import/cutover-package.ts`:

| Campo | Origem |
|---|---|
| `identity` | Escopo aprovado completo, incluindo a referência opaca da organização. |
| `acceptance_rehearsal` | Recibo medido do segundo ensaio, também em `operational_evidence.acceptance_rehearsal`. |
| `comparison` | Escopo aprovado, `consistent` e `differences`, calculados com os agregados dos dois ensaios. |
| `restore` | Recibo medido do restore, também em `operational_evidence.measured_restore`. |
| `rollback_pre_open`, `rollback_post_open` | Recibos das duas voltas, do mesmo escopo e versões. |
| `load`, `counts`, `approvals` | Recibos privados conferidos, com digest do próprio conteúdo. |
| `final_manifest` | Escopo aprovado e digest do manifesto final medido. |
| `window` | Escopo aprovado e `window_ms` calculado e acordado. |
| `operational_evidence` | Recibos `technical_rehearsal`, `acceptance_rehearsal`, `measured_restore` e, no fechamento, `final_dry_run`. |

1. Sele um **candidato** com os três primeiros recibos operacionais. Só prossiga
   quando `blocker_codes` for exatamente `["operational_rehearsal_pending"]` e
   `missing_evidence` for exatamente `["final_dry_run"]`. Qualquer outro impedimento
   exige completar ou corrigir a evidência de origem.
2. A conferência privada fixa `identity` e `integrity_sha256` desse candidato na
   aprovação. O comando de selo não gera essa aprovação nem a ordem do dono.
3. Rode `cutover.sh --dry-run <solicitacao-opening> --origins <indice>
   --record <candidato> <aprovacao-candidato> <recibo-seco-novo>`. Esse passo exige
   a janela de banco descartável e todas as origens operacionais; não roda em produção.
4. Acrescente somente o recibo retornado em `operational_evidence.final_dry_run`
   e sele novamente, com outro destino. O `content_sha256` deve permanecer igual
   ao do candidato; o `integrity_sha256` muda porque agora inclui a medição final.
5. Confira o novo pacote e fixe seu digest na aprovação final. Uma aprovação do
   candidato não serve para o pacote final. Conserve candidato, recibo e pacote final.

Mudança de prova após o ensaio seco exige nova conferência e nova medição; mudança
de snapshot ou versões exige nova série de dois ensaios. Nunca edite digest ou
`status` para remover impedimento. Mesmo um pacote `ready` não autoriza o corte:
a junta do dia e a ordem expressa continuam pertencendo ao evento operacional.

### Gravação das medições

`cutover.sh` mede e grava os quatro recibos. O pedido traz só o que não se mede (escopo, referência, comandos, arquivo);
uma medida digitada nele é recusada. O recibo é um arquivo novo, fora de qualquer repositório, e a saída do comando mostra
apenas o nome da evidência e o hash.

| Recibo | Comando |
|---|---|
| `technical_rehearsal` | `cutover.sh --record-evidence technical_rehearsal <pedido> <recibo-novo>` |
| `acceptance_rehearsal` | `cutover.sh --record-evidence acceptance_rehearsal <pedido> <recibo-novo> <recibo-tecnico>` |
| `measured_restore` | `cutover.sh --record-evidence measured_restore <pedido> <recibo-novo>` |
| `final_dry_run` | `cutover.sh --dry-run <solicitacao> --origins <indice> --record <pacote> <aprovacao> <recibo-novo>` |

- **Ensaios.** O pedido tem `scope`, `execution_ref`, `phases` e `probe`. `phases` traz um comando (lista de argumentos)
  para cada fase: `source_frozen`, `load`, `reconciliation`, `restore`, `return_pre_open`, `return_post_open` e
  `external_effects`. Cada comando recebe o contexto em `ERP_REHEARSAL_CONTEXT` e responde, na última linha da saída, um JSON
  com `phase`, `status`, `execution_ref`, `organization_ref` e `identity`. O `probe` responde as medidas de volume. Resposta
  de outra execução ou fase reprovada encerra sem recibo. O comando cronometra; não julga se cada fase fez o trabalho certo:
  os comandos usados são conferidos pela junta.
- **Restore.** O pedido tem `scope` e `backup_path`. `ERP_EVIDENCE_SOURCE_URL` aponta a base do ensaio e
  `ERP_EVIDENCE_RESTORE_URL` o banco vazio `erp_restore_drill`, ambos nesta máquina. Exige `pg_restore` no PATH e usuário que
  enxergue todas as organizações.
- **Ensaio seco final.** Vale para o pacote aprovado cuja única falta é ele próprio, na etapa `opening`. Conta as linhas que a
  transação gravou e as chamadas HTTP do processo; qualquer uma impede o recibo, assim como relatório diferente de `ready`.
  Só chega a `ready` com a organização congelada, sem trabalho em andamento, com os 18 portões atendidos e com a
  cobertura dos escritores conferida: o comando roda no commit aprovado, com a árvore limpa, e as guardas
  `legacy-cutover-boundaries` e `legacy-cutover-writer-map` passam. Faltando isso, recusa com `write_lock_missing` ou com
  o impedimento do portão. Num contêiner sem git, recusa sempre.

### Origens do ensaio seco

`--origins` recebe um índice privado em JSON, `nome -> arquivo`. Nome desconhecido, arquivo ilegível, recibo adulterado ou
identidade diferente da solicitação param o comando. Origem ausente mantém bloqueado o portão dela.

| Formato | Nomes |
|---|---|
| Arquivo como está | `snapshot`, `manifest`, `backup` |
| Recibo selado pelo `cutover.sh` | `technicalReceipt`, `acceptanceReceipt`, `restoreReceipt` |
| Registro `{ identity, content }` | `writeFreezeProbe`, `mediaManifest`, `optionalMediaRequests`, `issueApprovals`, `reconciliation`, `acceptanceRehearsal`, `flowInventory`, `flowResults`, `screenAcceptance`, `rollbackReceipts`, `rehearsalWindow`, `areaRoster`, `approvalRegister`, `keyRotation`, `publicEvidence`, `financialEvidence` |

O comando lê do banco as pendências, a paridade do acervo e a conciliação da carga, e usa o próprio relógio como hora da
avaliação. Dinheiro e fiscal da conciliação saem do registro `reconciliation`, recalculados. `financialEvidence` traz a
evidência do portão financeiro (`m04-financial-cutover@1`), e o parecer é calculado pelo comando; parecer pronto é recusado. `identity.batch_ref` precisa ser o identificador do lote.

### Mapa das rotas, tarefas e envios

`tests/fixtures/legacy-cutover-boundaries.json` tem uma linha por rota, tarefa ou envio do código, cada uma com o motivo.
O censo `T-X7-MAPA` recusa entrada nova sem linha, linha sem código correspondente, motivo ausente e entrada repetida. O mapa
diz qual proteção se espera; quem prova a proteção são os testes de cada borda.

Ficam fora da trava central: acesso e identidade, avisos de provedor (que param na caixa durável), consultas dos portais,
tarefas sem organização, o recebimento de posição do rastreador e as rotas de plataforma. Durante a virada, não use as rotas
de plataforma que gravam e desligue o encaminhamento do rastreador.

**Lacuna conhecida:** a plataforma ainda consegue designar ou revogar um confirmador com a organização congelada. A carga
não usa essa tabela, mas quem conduz a virada deve evitar o ato nesse período.

Os recibos dos ensaios e do restore não são gravados com `NODE_ENV=production` nem com banco remoto.

**FALTA — ensaio integral:** as duas execuções integrais (técnica e aceite), o restore medido e o dry-run final sobre
o lote aprovado ainda não foram executados e não são fabricados aqui. O pacote permanece `blocked`
(`operational_rehearsal_pending`) até que o recibo privado vinculado ao snapshot registre essas três evidências e o
`cutover.sh --dry-run` confira os hashes exatos do pacote aprovado.

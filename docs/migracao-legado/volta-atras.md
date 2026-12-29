# Volta atrás por organização (M14-11 · F1)

## Antes da abertura

1. `POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open`
   — autoridade **plataforma** com `platform:legacy-import:run`.
2. O servidor dobra o ledger (`LegacyCutoverEvent`) e só finaliza com a sequência
   de aprovações completa (`REQUESTED → PLATFORM_APPROVED → GROUP_APPROVED
   [→ FINANCE_APPROVED se houver dinheiro/fiscal] → PREOPEN_READY`).
3. Na mesma transação e sob a trava exclusiva da virada (`legacy_cutover:<org>`):
   - finaliza a fase anterior à abertura (`PREOPEN_EXECUTED →
     LEGACY_REOPEN_AUTHORIZED → LEGACY_REOPEN_CONFIRMED → FINALIZED`);
   - marca o lote `rolled_back` (`LegacyImportBatch.state`);
   - desativa o corte da organização (`legacy_cutover_states.is_current=false`).
4. Ação irreversível: quem pode, o motivo e a trilha vivem no ledger imutável.
   O velho só reabre após autorização do grupo e confirmação do responsável
   técnico (decisões do dono §21 e §23).

## Depois da abertura

Congelamento, captura, reentrada e reconciliação — F2, dependente de F1 verde.

## Avisos que chegaram fechado

Ficam na caixa durável sem consumo; o destino se o ERP seguir fechado após a
volta é pergunta ao dono (emenda 29/12 §4). Até resposta: guardar, não encaminhar.
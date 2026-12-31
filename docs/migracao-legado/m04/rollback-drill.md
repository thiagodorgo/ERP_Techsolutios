# Drill de rollback/restore — M04-09

Roteiro medido do ensaio 1: snapshot → falha controlada → restore → reconciliação.
Ambiente descartável próprio; nunca a base viva (5432/6379).

1. **Congelar** a escrita no sistema antigo e confirmar por sonda (`freezeConfirmed`).
2. **Snapshot** antes da carga; gravar `snapshotSha256`.
3. **Carga** pelo `LegacyImportBatchRunner` existente (nenhum segundo carregador).
4. **Falha controlada** no meio da escrita.
5. **Restore** pelo snapshot; gravar `rollbackSha256` e `restoreSeconds` (5 s medidos).
6. **Repetir** a carga; conferir idempotência, chaves, contagens e hash iguais, uma unidade
   financeira por par Pátio/Gestor.
7. **Pós-abertura**: registrar T0, produzir pagamento/nota/webhook/entrada fictícios pelos dublês
   locais e reentrar cada fato uma única vez (`postOpenFactsRecoveredOnce`).

O teste `T-10`/`T-D6` prova que restaurar com sucesso técnico mas omitir um fato (pagamento ou
nota) ou trocar uma chave mantém o corte bloqueado (`POST_OPEN_DELTA`); `RESTORE_TIME` exige
`restoreSeconds > 0`.

Nenhum comando destrutivo com variável, curinga ou shell aninhado. Limpeza só do banco descartável
do próprio ensaio, por caminho literal, após autorização do orquestrador.
```
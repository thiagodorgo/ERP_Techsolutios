# Runbook do dia do corte financeiro — M04-09

Ordem de execução no dia, ainda com dado fictício/autorizado até a virada; produção só pela junta
do dia.

1. **Portões**: confirmar os heads aprovados dos módulos e a ausência de pendência bloqueante.
2. **Freeze**: congelar a escrita no sistema antigo; a sonda confirma e registra o instante.
3. **Extração**: retrato novo para o ambiente autorizado; nunca usar contagem histórica.
4. **Manifesto**: validar manifesto, hash, escopo, dicionários e versões com o M14.
5. **Carga**: `LegacyImportBatchRunner` existente com o adaptador M04-08 (nenhum segundo carregador).
6. **Reconciliação**: gerar pelo motor existente e aplicar a catraca M04-09 (diferença zero).
7. **Conferência**: contagens, quatro destinos, títulos/entradas/baixas/reversões, vínculo
   `LegacyRecordMap`, relatórios e impressos.
8. **Aparências**: exercitar A/B/C e a matriz categoria×tela×ação.
9. **Rollback**: falha controlada, restore, repetição, idempotência; rotação da chave anterior ao
   primeiro ensaio confirmada por escrito.
10. **Reconciliação pós-abertura**: reentrada por evento do M14-11, RPO de negócio zero, RTO medido.
11. **Relatório público** sanitizado; a evidência completa fica no repositório privado aprovado.
12. **Junta**: decidir abrir. O runbook registra; não substitui a decisão.

Parâmetros como identificador do ambiente, local privado de evidências e horário da janela são
preenchidos antes do ensaio e não entram em arquivo público.
```
# Ensaio 1 — corte financeiro (dado sintético)

Ensaio de virada em ambiente descartável, dado fictício, sem cliente real e sem produção.
Registra o mecanismo; **não** autoriza abertura.

| Item | Valor |
|---|---|
| ID público | `run-pub-reh1` |
| Modo | `rehearsal1` |
| Head aprovado | `6938f372eabe912d9230fc775e4ef9f81ee6984c` |
| Ambiente | `desc-1` (descartável) |
| Capacidade | 160% (piloto + 50%) |
| Início/fim | 2026-12-20T00:00Z → 2026-12-20T01:00Z |
| Restore/rollback | 5 s medidos (snapshot → falha → restore → reconciliação) |
| Pós-abertura | 5 s medidos; fatos reentrados uma vez, sem duplicidade |

## Resultado

- A catraca `evaluateFinancialCutover` devolveu `overall: "ready"`.
- Os seis campos monetários fecharam em zero com dado fictício; nenhuma diferença explicada foi
  necessária nesta passada (ver contrato §14=B para a régua de aceite por grupo).
- Gateway antigo: `credentialRemoved: true`, zero chamada do importador.
- Mídia indispensável: nenhuma pendência nesta passada sintética (o aviso provisório
  `CUTOVER_MEDIA_PROVISIONAL` existe para o caso real de mídia faltante no ensaio 1).

## Pendências

Por código opaco no relatório privado; nenhuma pendência de bloqueio nesta passada.
```
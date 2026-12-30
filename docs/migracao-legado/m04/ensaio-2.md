# Ensaio 2 — corte financeiro (dado sintético)

Segundo ensaio, distinto e posterior ao primeiro, ainda com dado fictício. Confirma restauração,
reentrada e pacote go/no-go; **não** autoriza abertura.

| Item | Valor |
|---|---|
| ID público | `run-pub-reh2` |
| Modo | `final` |
| Head aprovado | `6938f372eabe912d9230fc775e4ef9f81ee6984c` |
| Ambiente | `desc-1` (reh-1) e `desc-2` (reh-2; janela distinta 2026-12-23) |
| Data civil | 2026-12-23T00:00Z (≥ 22/12/2026) |
| Restore/rollback | 5 s cada um dos dois ensaios |
| Mídia indispensável | resolvida neste modo (nenhuma ausência) |

## Comparação com o ensaio 1

- IDs públicos distintos (`run-pub-reh1` ≠ `run-pub-reh2`), janelas e instâncias independentes.
- Ambos verdes, restauráveis, com tempos medidos e delta pós-abertura reentrado sem duplicidade.
- A mesma cópia autorizada pode ter o mesmo hash nas duas execuções.

O pacote final exige a data civil local, mídia indispensável resolvida, decisões fechadas e os
aceites por área consolidados pelo administrador do grupo (`go-no-go-financeiro.md`).
```

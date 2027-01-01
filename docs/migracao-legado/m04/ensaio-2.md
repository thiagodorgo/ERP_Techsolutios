# Ensaio 2 — corte financeiro (dado sintético)

Exemplo sintético do pacote final, distinto e posterior ao primeiro na fixture. Os testes
conferem o contrato de restauração, reentrada e go/no-go em memória; os valores declarados
não são medições operacionais. **Não** comprova dois ensaios reais nem autoriza abertura.

| Item | Valor |
|---|---|
| ID público | `run-pub-reh2` |
| Modo | `final` |
| Head fictício do contrato | `6938f372eabe912d9230fc775e4ef9f81ee6984c` |
| Ambiente | `desc-1` (reh-1) e `desc-2` (reh-2; janela distinta 2026-12-23) |
| Data civil em São Paulo | 22/12/2026 às 21h (2026-12-23T00:00Z) |
| Restore/rollback | 5 s fictícios por ensaio; medição operacional pendente |
| Mídia indispensável | resolvida neste modo (nenhuma ausência) |

## Comparação com o ensaio 1

- IDs públicos distintos (`run-pub-reh1` ≠ `run-pub-reh2`), janelas e instâncias independentes.
- Ambos produzem `ready` para os fatos sintéticos declarados; tempos e recuperações reais não
  são comprovados pelo teste em memória.
- A mesma cópia autorizada pode ter o mesmo hash nas duas execuções.

O pacote final exige a data civil local, mídia indispensável resolvida, decisões fechadas e os
aceites por área consolidados pelo administrador do grupo (`go-no-go-financeiro.md`).

O teste `T-E2` reproduz o JSON final e `T-E3` impede confundir o contrato com autorização.
Antes do uso operacional, exigir dois ensaios medidos, aceites autenticados por área e os
comprovantes de carga, impressos, mídia, restauração e reentrada dos produtores.

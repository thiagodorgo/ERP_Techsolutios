# Ensaio 1 — corte financeiro (dado sintético)

Exemplo de evidência sintética avaliado em memória, sem cliente real e sem produção.
Os valores abaixo são entradas da fixture, não medições de um ambiente de ensaio.
Registra o contrato do mecanismo; **não** comprova ensaio operacional nem autoriza abertura.

| Item | Valor |
|---|---|
| ID público | `run-pub-reh1` |
| Modo | `rehearsal1` |
| Head fictício do contrato | `6938f372eabe912d9230fc775e4ef9f81ee6984c` |
| Ambiente declarado na fixture | `desc-1` |
| Capacidade declarada na fixture | 160%; o ensaio real exige medição ≥ 150% do piloto |
| Início/fim | 2026-12-20T00:00Z → 2026-12-20T01:00Z |
| Restore/rollback | 5 s fictícios; medição operacional pendente |
| Pós-abertura | 5 s fictícios; reentrada operacional pendente |

## Resultado

- A catraca `evaluateFinancialCutover` devolveu `overall: "ready"`.
- Os seis campos monetários fecharam em zero com dado fictício; nenhuma diferença explicada foi
  necessária nesta passada (ver contrato §14=B para a régua de aceite por grupo).
- Gateway antigo: `credentialRemoved: true`, zero chamada do importador.
- Mídia indispensável: nenhuma pendência nesta passada sintética (o aviso provisório
  `CUTOVER_MEDIA_PROVISIONAL` existe para o caso real de mídia faltante no ensaio 1).

## Pendências

O teste `T-E1` reproduz o JSON público a partir da fixture e confere seu contrato.
Capacidade, freeze, carga, restore, replay e reentrada reais dependem da janela autorizada,
dos produtores e das evidências privadas. Nenhum valor desta tabela substitui essas provas.

# M09 — fechamento técnico da carga, reconciliação e virada

## Situação medida

As três fatias do B-LEG-M09-07 já estão implementadas. A existência dos testes e
dos documentos não equivale a uma autorização de corte nem comprova a execução
do PostgreSQL no head em avaliação.

| Fatia | Implementação e prova existente | Condição para uso |
|---|---|---|
| 07a | `m09-cutover-readiness.ts`, censo versionado e `leg-m09-07-readiness.test.ts`; `assertBatchIdentity` compara o dicionário antes da escrita | 151 itens com evidências válidas, identidade igual e teste de atomicidade no PostgreSQL |
| 07b | `leg-m09-07-rehearsal-db.test.ts`: dois ensaios, replay, checkpoint, espera, reconciliação e cadeia | Dois recibos independentes e consistentes no mesmo head aprovado |
| 07c | `leg-m09-07-e2e-db.test.ts` e [virada.md](virada.md): chamado, custódia, saída e revogação append-only | Ponta a ponta verde e todas as demais dimensões fechadas |
| Consumo pelo M14 | `readPersistedM09Readiness` e `M09ReadinessRepository.readSnapshot` | Prova privada recalculada na transação da abertura, com lote concluído e elos persistidos |

Os caminhos de implementação acima pertencem a `src/modules/legacy-import/`;
os caminhos de teste pertencem a `tests/`. Não é necessário outro importador,
outra rota, outra tabela ou outra tela para esta prontidão.

## O que ainda impede o recibo final

Na rastreabilidade desta revisão há **61 linhas-fonte: 54 comprovadas e sete
pendentes**. Os oito curingas representam 98 colunas, já incluídas no total
expandido: **144 de 151 itens comprovados** (18 fluxos, dez telas, 25 E/S e 98
colunas). O percentual administrativo de crédito do bloco não é essa contagem.

| Item pendente | Assunto que a evidência deve fechar |
|---|---|
| `usuarios-acesso-046` | Cadastro de Auto Socorro e remuneração pela comissão comum |
| `E-010` | Correspondência da antiga escrita de `CadAutoSocorro.php` em `auto_socorro_planilha` |
| `E-011` | Correspondência da antiga escrita de `CadAutoSocorro.php` em `itens_planilha_setor` |
| `E-012` | Correspondência da antiga escrita de `CadAutoSocorro.php` em `patios_planilha` |
| `E-037` | Correspondência da antiga escrita de `CadPatios.php` em `auto_socorro_planilha` |
| `E-050` | Correspondência da antiga escrita de `CadSetores.php` em `auto_socorro_planilha` |
| `E-063` | Correspondência da antiga escrita de `CadUOP.php` em `auto_socorro_planilha` |

A decisão **AS-1 de 27/12** determina o uso da comissão comum, sem planilha
própria de Auto Socorro. O plano B-LEG-M09-03 também distingue a tarifa cobrada
pela remoção da remuneração do prestador. Fechar os itens exige registrar a
equivalência aprovada e a prova correspondente; criar uma planilha paralela ou
usar a tarifa de venda como remuneração contrariaria essa separação.

Há provas candidatas já implementadas, que o responsável pelo registro deve
confrontar com **cada** item antes de alterar seu estado:

- `tests/b-comissao-motor-uma-vez.test.ts`: regra comum, evento e cálculo único
  por OS; sem política não cria comissão.
- `tests/b-comissao-motor-conta.test.ts`: cálculo inteiro em centavos, regra por
  pessoa/serviço/padrão e vigência.
- `tests/commission-settlement.test.ts`: crédito pelo valor da comissão,
  independente da tarifa de venda, e liquidação idempotente.
- `tests/leg-m01-10-yard-price-sheet.test.ts`: cadastro e edição de itens de
  planilha de pátio com os modos de cobrança.
- `tests/leg-m09-03-removal.test.ts` e seu par `-db`: cobrança de remoção pela
  tarifa resolvida, com quantidade, unitário e total preservados.

Essas referências não são declaração de que os sete contratos de equivalência
já foram comprovados. A atualização formal do censo fica com o responsável pelo
registro do lote; até lá o recibo continua **blocked**.

## Prova curta sobre o censo de verdade

`T-M09-PERSIST-08`, em `tests/leg-m09-07-persisted-readiness.test.ts`, aplica o
estado de cada linha do censo versionado à porta de prontidão persistida. O
retrato sintético tem os elos completos e todas as outras dimensões satisfeitas.
Assim, a falta de evidência não fica mascarada por um erro de fixture nem pelo
controle positivo que fecha artificialmente todos os itens.

O diagnóstico `m09_versioned_readiness@1` contém os IDs pendentes e o recibo
agregado. Nesta revisão o resultado esperado é `blocked`, `closed: 144` e
`traceability_evidence_invalid`. O teste calcula os itens a partir do CSV para
acompanhar o fechamento posterior, sem congelar pendências já resolvidas.

Execute o arquivo pela fila oficial, com `CORE_SAAS_PERSISTENCE=memory`:

```bash
timeout 900 node --test --import tsx tests/leg-m09-07-persisted-readiness.test.ts
```

Isso comprova o comportamento do avaliador e da porta em memória. PostgreSQL,
dois ensaios reais, ponta a ponta e atomicidade continuam sujeitos aos arquivos
`-db` e à execução autorizada no CI/janela, conforme [virada.md](virada.md).

## Entrega ao executor do M14

1. Atualizar formalmente as sete evidências depois da conferência dos contratos.
2. Executar os testes de identidade, ensaio, ponta a ponta e prontidão persistida
   no mesmo head aprovado; conservar os dois recibos de ensaio e o TAP.
3. Produzir a entrada privada da abertura com as evidências do dia e conferir o
   lote persistido. Recibo sintético `ready` não é prova da organização real.
4. Executar o corte único somente sob o rito e a ordem do M14. Este bloco não
   abre escrita em produção e não executa corte nem rollback.

# Catraca final de corte financeiro — M04-09

Este documento descreve o contrato público e a operação da catraca que prova, na virada do
Financeiro, que cada registro de origem tem destino declarado, que os centavos fecham, que nada
duplica e que nenhuma credencial nem chamada ao gateway antigo participa.

A catraca **pura** (`evaluateFinancialCutover`) não abre banco, não abre rede e não cria rota nem
permissão. Ela consome a reconciliação já emitida pelo motor M14 (`reconcileLegacySnapshot`) e as
evidências dos módulos, aplica os aceites e devolve somente o DTO público sanitizado.

## Entrada privada (nunca commitada)

`FinancialCutoverEvidence`, lida por arquivo local explícito pelo executor autenticado:

- `mode` (`rehearsal1` | `final`), `sourceSnapshotSha256`, `manifestSha256`, versões de
  transformadores/dicionários e `approvedHead`;
- `snapshot` do motor e `reconciliationWitness` (hash de integridade, instantes e identidade da
  execução, fornecidos pelo executor — nunca pelo arquivo);
- `destinations`, `holds`, `acceptances`, `routeAtomicity`, `printParity`, `screenMatrix`,
  `gatewayProbe`, `rehearsals`, `financialEffects`, `openChargesAtCutover`, `moneyGroups`,
  `moneyAcceptances`, `parityCompositions`, `mediaRequests`, `areaSignoffs`, `legacyCloudKeyRotated`;
- `approvedInventory`: o que tem de ser provado (tabelas, aceites, rotas, impressos, telas,
  relatórios, documentos fiscais, mídias, cobranças antigas e emissor da rotação). O executor o
  vincula, como o testemunho. Lista vazia só vale quando o inventário a declara vazia; tabelas,
  aceites, rotas, impressos, telas e relatórios nunca podem ser vazios.

A entrada é fechada em toda a profundidade: campo ausente, vazio, desconhecido, data que não existe
no calendário ou chave a mais bloqueia com `EVIDENCE_SHAPE` e com o código da prova que faltou.

O arquivo de entrada não fornece ator, relógio, conclusão do `generate` nem assinatura financeira.

## Saída pública (allowlist)

`FinancialCutoverPublicReport` contém exclusivamente as chaves de
`FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS`: versão, head aprovado, ID público de
execução, horário UTC, estados por dimensão, bloqueadores e avisos de código fixo, contagens de
itens de checklist (nunca volume financeiro), tempos de ensaio/rollback, atestado de zero chamada ao
importador e credencial removida.

Nenhum total de origem/destino, montante, nome, documento, placa, `tenant_id`, caminho, bucket,
storage key, base64, segredo ou hash privado aparece na saída. Qualquer chave fora da allowlist
bloqueia e não produz arquivo parcial.

`sourceSnapshotSha256` e `manifestSha256` continuam obrigatórios na entrada privada, mas são
recusados no esquema público, inclusive em relatório bloqueado. Para verificar a integridade
do DTO público, usar `financialCutoverPublicReportHash`: ele calcula somente o hash do DTO
canônico. Não publicar hashes do retrato ou do manifesto nem seus prefixos.

Os JSONs `ensaio-1-publico.json` e `ensaio-2-publico.json` são saídas reproduzíveis de fixtures
sintéticas. Tempos, capacidade, heads e aceites dessas fixtures não atestam ensaio operacional.

## Regras de aprovação (resumo)

A lista completa está em `FINANCIAL_CUTOVER_CONDITIONS`. O relatório sai `ready` somente quando
todas as condições estão provadas; condição que não pode ser avaliada conta como não provada. Regra
nova entra nessa lista, com um caso de teste que retira a prova.

A diferença é comparada grupo a grupo, campo a campo, em centavos inteiros. O total geral nunca
compensa grupos. O aceite vale para um único grupo e valor, com sinal, e traz justificativa, autor,
data anterior ao início, responsável e prazo.

`ready` exige, ao mesmo tempo: testemunho da reconciliação coerente e fresco; inventário e head
completos; partição exata sem duplicar acervo; diferença zero nos seis campos monetários ou aceite
financeiro escrito por grupo, com signatário designado, habilitado e independente do executor (e
anterior ao início); um único efeito financeiro por par Pátio/Gestor; espera com motivo, dono, prazo
e decisão; credencial removida e zero chamada ao gateway; matriz categoria×tela×ação com A/B/C;
impressos literalmente iguais ao legado; acervo coberto por hash; fiscal e paridade sem diferença
não coberta; mídia indispensável resolvida (com aviso provisório apenas no ensaio 1); rotação da
chave anterior ao primeiro ensaio; dois ensaios distintos medidos com rollback e delta pós-abertura;
e cobrança antiga (D11/Q16) por obrigação/instrumento.

## Operação

A CLI fina (`scripts/legacy-import/m04-financial-cutover-gate.ts`) recebe ator/serviço/testemunhos
do executor autenticado, lê o manifesto privado, chama a função pura e escreve o DTO público
atomicamente. Execução direta é recusada. `pronto = exit 0`; bloqueio de negócio = não zero com
relatório sanitizado; entrada ilegível ou saída com chave estranha = não zero sem substituir saída
válida.

A autorização de abrir produção é um ato separado da junta do dia; o relatório registra o mecanismo
(`mechanismApproved`), nunca autoriza a abertura.

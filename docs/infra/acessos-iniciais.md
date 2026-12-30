# Acessos iniciais de cada pátio

A ferramenta de virada usa as organizações ativas do PostgreSQL e os perfis de cada pessoa. Todo comando recebe `--banco <nome do banco>` e `--organizacao-esperada <UUID>`. Nos modos com vários arquivos, a organização esperada serve para confirmar o ambiente. Nas operações sobre um único arquivo ou lote ela deve ser a organização da operação.

| Operação | Argumentos depois de `npx tsx scripts/acessos-iniciais.ts` |
| --- | --- |
| Preparar propostas | `--listar --saida <pasta> [--propostas <CSV de propostas>]` |
| Preparar a leitura para aprovação | `--mostrar --arquivo <CSV> --saida <pasta fora do Git>` |
| Simular | `--arquivo <CSV>` |
| Gravar após aprovação | `--arquivo <CSV> --gravar --operador <UUID> --autorizacao "<texto da aprovação>" --resumo <SHA-256>` |
| Conferir todos os arquivos | `--conferir --arquivo <CSV> --resumo <SHA-256> [--arquivo <CSV> --resumo <SHA-256> ...]` |
| Reverter um lote | `--desfazer <UUID do lote> --organizacao <UUID> --operador <UUID>` |

A listagem escreve um CSV de códigos por organização, inclusive quando ela está sem pessoas ativas. O cabeçalho é `organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos`. O CSV opcional de propostas usa `organizacao;pessoa;proposta;avisos`. A ferramenta usa essa entrada, os vínculos do legado carregado e os pátios da filial cadastrada para sugerir recursos. O campo `alcance` começa vazio.

A leitura para o dono gera um arquivo com nomes, agrupado pelas decisões, e o resumo SHA-256 do CSV. Depois da decisão, o orquestrador preenche alcance, recursos e motivo no CSV e gera novamente a leitura. A aprovação precisa citar o resumo final. A trilha guarda o SHA-256 dos bytes aprovados e uma referência `sha256:<hash>` calculada sobre o texto exato de `--autorizacao`. A pasta da leitura deve ficar fora do repositório e ter acesso restrito no sistema operacional.

`RESTRITO` exige ao menos um `YARD:<UUID>` ou `BRANCH:<UUID>` e pode incluir `TEAM:<UUID>`. Separe recursos com vírgulas. Escreva um motivo para `ORGANIZACAO`, `SEM_PATIO` e para toda filial inteira. Confirme na lista que o gestor do grupo tem `ORGANIZACAO`. Quem tem filial no cadastro ou é administrador da organização precisa de uma decisão de alcance diferente de `SEM_PATIO`.

Simule e confira a lista antes de gravar. A prévia conta os processos com o filtro do servidor e destaca os registros do setor guardados em outros pátios que ficariam fora do alcance. A gravação valida o operador ativo, o arquivo aprovado e o alcance existente. A operação cria os escopos ausentes e suas entradas de auditoria na mesma transação, após a qual devolve o identificador do lote quando houve criação. Guarde esse identificador para a reversão. Para uma organização ativa sem pessoas, use o nome de arquivo `<UUID da organização>.csv` na conferência.

A conferência retorna `0` quando a medição fecha, `1` quando há divergência e `2` quando a operação foi recusada ou ficou sem medição. Sem arquivos, o modo procura pessoas ativas sem linha de alcance gravada. Com arquivos, compara cada pessoa com a decisão aprovada e aponta organizações sem arquivo. Repetir uma gravação igual mantém as linhas existentes. A reversão remove as linhas originais auditadas pelo lote que ainda existem. Quando remove linhas, registra na mesma transação o operador, o horário da auditoria, a referência da autorização original, o resumo do CSV e a quantidade de pessoas afetadas. Se a auditoria falhar, as linhas permanecem. Em lotes antigos, referência e resumo ficam nulos se a gravação original não os registrou.

Na conferência de áreas, uma liberação de Frota vigente dada pela organização bloqueia a subida. Se a Plataforma concedeu a mesma tela depois, vale a autoria da liberação atual. O registro continua com o criador original e a auditoria guarda a alteração.

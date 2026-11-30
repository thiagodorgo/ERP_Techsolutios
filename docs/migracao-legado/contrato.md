# Contrato de recebimento do legado

Bloco: `B-LEG-M14-01`  
Versão: `legacy-receipt@2026-11-30.b-leg-m14-01`

## Estado e limite deste bloco

Este contrato prepara o recebimento do sistema antigo. Ele não autoriza copiar, importar ou publicar dado real. Conforme `D-MIG-BANCO-SO-NA-VIRADA`, a carga será feita apenas na virada com o original daquele dia; até lá, o gerador é exercitado somente com dados sintéticos.

O denominador do estudo é de 88 tabelas e 1.127.662 linhas. Ele serve para provar o contrato agora, não para substituir a nova medição da virada. O inventário público contém apenas nomes técnicos e contagens agregadas, sem conteúdo de linha.

## Pacote esperado

O responsável pelo sistema antigo entrega, por canal privado aprovado:

1. dump consistente e somente leitura, com ponto temporal, encoding, timezone, esquema e contagem exata por tabela;
2. cópia da pasta de fotos, acompanhada de inventário de nomes relativos, tamanhos e hashes;
3. cópia dos objetos do armazenamento antigo, acompanhada do inventário de objetos, tamanhos e hashes;
4. prova de rotação ou desativação da credencial encontrada em código antigo, sem revelar o valor anterior nem o novo.

O pacote deve ser congelado durante a conferência. Nova extração produz novo `snapshot.id`, novas contagens e novos hashes; nunca sobrescreve um manifesto aceito.

## Pedidos formais

Estes registros são pedidos a formalizar pelo canal operacional. Não afirmam envio nem resposta que não ocorreu.

| Pedido | Registrado em | Estado | Evidência esperada |
|---|---|---|---|
| `REQ-M14-01-DUMP` — dump novo e consistente | 2026-11-30 | `PENDENTE_DE_ENVIO_E_RESPOSTA` | ponto temporal, encoding, timezone, esquema, 88 contagens e hashes |
| `REQ-M14-02-FOTOS` — cópia completa da pasta de fotos | 2026-11-30 | `PENDENTE_DE_ENVIO_E_RESPOSTA` | inventário de arquivos, tamanhos e hashes |
| `REQ-M14-03-OBJETOS` — cópia do armazenamento antigo | 2026-11-30 | `PENDENTE_DE_ENVIO_E_RESPOSTA` | inventário de objetos, tamanhos e hashes, sem credencial |
| `REQ-M14-04-ROTACAO` — rotação/desativação da credencial exposta no legado | 2026-11-30 | `PENDENTE_DE_ENVIO_E_RESPOSTA` | confirmação datada da rotação, sem valor de segredo |

As decisões `D-M14-06` (tratamento da mídia ausente) e `D-M14-08` (momento da rotação) permanecem abertas. Este bloco registra os pedidos e não escolhe respostas por elas.

## Área de preparação

- privada, criptografada e separada do banco e do cache vivos;
- quatro áreas lógicas: bruto preservado, normalizado, em espera e aprovado;
- caminhos relativos, sem `..`, sem caminho absoluto e sem link simbólico;
- nenhuma credencial em nome de arquivo, manifesto, log ou argumento de linha de comando;
- acesso mínimo, nominal e auditado;
- arquivo recebido é somente leitura; transformação escreve em outro local.

O identificador de organização do sistema antigo é dado de origem. Ele nunca define o contexto da organização no ERP.

## Manifesto e aceite

O comando de manifesto:

- exige exatamente as 88 tabelas conhecidas, sem falta nem sobra;
- exige a soma de linhas aprovada para o snapshot em conferência;
- calcula SHA-256 de cada arquivo de tabela;
- calcula o SHA-256 do lote sobre a sequência ordenada `tabela + contagem + hash`;
- inclui os 330 itens do esquema M14, inclusive 59 colunas sempre vazias;
- exige as quatro tabelas M14 sem linhas como estrutura presente com contagem zero;
- recusa campos fora da allowlist e padrões de segredo;
- grava um arquivo novo e se recusa a sobrescrever manifesto existente.

Aceite do recebimento: `tabelas recebidas = tabelas esperadas`, `linhas recebidas = linhas aprovadas`, `330/330 itens de esquema`, hashes calculados e nenhuma divergência silenciosa. Divergência interrompe o lote; dado não é descartado.

## Saída pública e saída privada

No repositório ficam somente este contrato, o inventário agregado do estudo, o denominador de esquema e o código do gerador. O manifesto de uma carga real, os hashes de origem, nomes de arquivos recebidos e qualquer dado pessoal ficam na área privada definida para a migração e nunca entram no repositório, em logs de CI ou no corpo do PR.

# Contrato da triagem de pedidos das autoridades

## Revisão do pedido

O detalhe de um pedido devolve `updatedAt` em ISO 8601. A interface guarda essa revisão junto do rascunho e envia somente os campos alterados no `PATCH` da triagem.

| Operação | Revisões no corpo |
|---|---|
| `PATCH /api/v1/authority-removals/:callId/triage` | `expectedUpdatedAt` |
| `POST /api/v1/authority-removals/:callId/receive` | `expectedUpdatedAt` |
| `POST /api/v1/authority-removals/:callId/merge` | `expectedUpdatedAt` e `targetExpectedUpdatedAt`, além de `targetCallId` |

O aceite e a junção exigem as revisões depois de conferir o alcance e a situação dos pedidos. A ausência retorna 400 (`expected_updated_at_required`). Uma revisão superada retorna 409 (`request_changed`, com o estado atual acessível ao operador). Em ambos os casos o ato não grava nem cria ordem de serviço.

A resposta do `PATCH` representa a gravação efetuada na mesma transação. Se o operador salvar e aceitar no mesmo fluxo, a revisão devolvida no `PATCH` serve ao aceite. Se outra pessoa alterar o pedido antes do aceite, a checagem de revisão recusa o segundo ato.

A falta de proprietário, placa, modelo, cor ou cadastro complementar não impede o envio do pedido pela autoridade. O serviço confere esses dados ao abrir a ordem de serviço na triagem.

## Prazo de reapresentação

O prazo vale durante todo o dia local de São Paulo. No portal, a situação `OVERDUE` começa na abertura do dia seguinte, de acordo com a mesma regra do pátio.

## Reversão da versão da aplicação

A chave `screen:patios.authorityRemovals` é uma adição ao catálogo. Ao voltar a aplicação para uma versão anterior à tela, mantenha a migração aplicada e preserve as concessões e negações já registradas. A versão anterior não usa a tela.

Esse procedimento substitui o trecho de remoção manual da chave comentado na migração `20261229120000_grant_authority_removals_screen`. A remoção física da permissão fica para uma retirada de catálogo planejada. O banco protege as decisões individuais pela chave estrangeira em `user_permission_grants`.

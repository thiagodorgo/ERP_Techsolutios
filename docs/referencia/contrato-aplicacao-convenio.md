# Aplicação do convênio

`POST /api/v1/jurisdiction-profiles` exige uma declaração de aplicação: `appliesToAllYards: true` para todos os pátios, ou `appliesToAllYards: false` e `yardIds` com ao menos um UUID de pátio da organização. Os nomes `applies_to_all_yards` e `yard_ids` também são aceitos. Sem aplicação, a resposta é 422 com `jurisdiction_scope_required`; nenhum perfil é criado.

A resposta inclui `appliesToAllYards` e `yardIds`. `PATCH` preserva a aplicação omitida e não aceita retirar o último pátio sem passar para todos. Perfis anteriores à migração permanecem aplicáveis a todos os pátios.

A lista e o detalhe autenticados respeitam o alcance efetivo de pátios do usuário. Um perfil fora do alcance retorna 404; a paginação considera apenas os perfis visíveis. Para usuários com alcance restrito, `yardIds` contém somente os pátios alcançados.

## PARA A TELA

No cadastro e na edição, oferecer a escolha entre todos os pátios e pátios específicos; nessa segunda opção exigir ao menos um pátio. Enviar a escolha explicitamente na criação, exibir a aplicação retornada e mostrar a mensagem de erro recebida quando faltar a escolha.

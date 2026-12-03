# Segredos do sistema antigo

## Regra permanente

Credenciais antigas não entram no banco do ERP, índice consultável, repositório, PR, CI, log ou artefato. A projeção mostra somente `credencial removida`. O corpo do webhook permanece íntegro apenas no acervo cifrado e nunca é reprocessado.

A única exceção de uso é a chave do provedor de consulta de placa/proprietário: o adaptador lê a cópia do cofre de segredos, nunca o arquivo ou dump legado. A cópia para o cofre é ação autorizada fora deste repositório.

## Chave de nuvem exposta no sistema antigo

- Estado: PENDENTE DE CONFIRMAÇÃO EXTERNA
- Responsável: responsável técnico do sistema antigo
- Prazo: antes do ensaio 1
- Evidência exigida: confirmação escrita, datada, de rotação ou desativação; sem valor, identificador de conta, nome de recurso ou caminho privado.

O script `scripts/legacy-import/vault-check.mjs` falha fechado enquanto este estado estiver pendente. Este documento não declara que a ação externa ocorreu.

## Acessos temporários

Acessos transitórios são revogados após o aceite e a revogação entra no manifesto de encerramento. Nenhum valor de credencial é registrado.

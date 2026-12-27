# Segredos do sistema antigo

## Regra permanente

Credenciais antigas não entram no banco do ERP, índice consultável, repositório, PR, CI, log ou artefato. A projeção mostra somente `credencial removida`. O corpo do webhook passa pela triagem de cartão antes de entrar no acervo cifrado. A versão arquivada permanece somente para consulta.

A única exceção de uso é a chave do provedor de consulta de placa/proprietário: o adaptador lê a cópia do cofre de segredos, nunca o arquivo ou dump legado. A cópia para o cofre é ação autorizada fora deste repositório.

## Dados de cartão na carga financeira

O extrator NDJSON, os carregadores e o arquivo cifrado aplicam a mesma triagem. As credenciais de `conta_corrente`, `plataforma` e `plataforma_pessoa` recebem o marcador de remoção no detalhe do acervo. Em `conta_corrente@2`, o único derivado do corpo de `cc_json` é `card_last4`, com máscara fixa e quatro dígitos quando o número é inequívoco.

Campos desconhecidos do corpo ficam fora da projeção. A carga conta a linha na espera com referência de origem, sem registrar o valor. O corpo original, inclusive a divisão do provedor anterior, permanece sob a custódia já estabelecida para o dump.

As fontes financeiras M03 usam o escopo da pessoa. Vínculos de pátio são lidos na seleção, no detalhe e na exportação. Sem vínculo resolvido, o registro fica disponível ao escopo de organização. O relatório agregado de reconciliação exige escopo de organização.

## Chave de nuvem exposta no sistema antigo

- Estado: PENDENTE DE CONFIRMAÇÃO EXTERNA
- Responsável: responsável técnico do sistema antigo
- Prazo: antes do ensaio 1
- Evidência exigida: confirmação escrita, datada, de rotação ou desativação; sem valor, identificador de conta, nome de recurso ou caminho privado.

O script `scripts/legacy-import/vault-check.mjs` falha fechado enquanto este estado estiver pendente. Este documento não declara que a ação externa ocorreu.

## Acessos temporários

Acessos transitórios são revogados após o aceite e a revogação entra no manifesto de encerramento. Nenhum valor de credencial é registrado.

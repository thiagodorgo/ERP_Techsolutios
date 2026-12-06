# M11 — contrato de identidade, categorias e permissões

Bloco: `B-LEG-M11-01`
Objeto medido: `b378ce2cf77b1d21688af45a61be9eb6d083a13f`
Estado: **congelado e não operacional**.

Este bloco registra o destino dos 196 itens do M11 antes de qualquer mudança de produto. Ele não cria tabela, endpoint, rota de interface, papel, categoria ou permissão no runtime. O catálogo executável continua sendo o código medido no objeto acima; as propostas deste diretório só podem ser ativadas nos blocos posteriores indicados em `rastreabilidade.csv`, com migração, autorização no backend e testes próprios.

## Inventário e destino

- `inventario.csv`: 196 itens — 31 fluxos, 21 telas, 10 entradas/saídas, 28 colunas, 86 capacidades e 20 categorias.
- `rastreabilidade.csv`: exatamente uma linha por item, com o bloco posterior e a forma de resolução.
- `contrato.json`: forma legível por máquina das 10 categorias principais, 10 complementos, 26 chaves propostas, 21 destinos de tela, invariantes e 13 perguntas abertas.

Contagem por destino: M11-02 = 28; M11-03 = 112; M11-04 = 5; M11-05 = 20; M11-06 = 7; M11-07 = 13; M11-08 = 11. O M11-09 reconcilia o conjunto depois dos blocos funcionais e não recebe item exclusivo nesta matriz.

## Regra de autorização congelada

1. O backend é a autoridade final. Menu, rota ou botão oculto nunca substitui a recusa da API.
2. Toda autorização nova nasce negada. Organização vem do contexto autenticado; parâmetro do cliente nunca amplia organização, filial, pátio, setor ou autoridade.
3. Categoria concede a base; complemento ou ajuste individual só existe depois de aprovado e implementado. Quando houver `allow` e `deny`, `deny` vence.
4. Perfil, tela ou vínculo sem correspondência comprovada entra em `PERMISSAO_PENDENTE`; identidade ambígua entra em `IDENTIDADE_PENDENTE`. Nenhum dos dois estados concede acesso.
5. Senha, hash, token de recuperação e chave de segundo fator do sistema antigo nunca autenticam no ERP.
6. `platform_admin` e credencial do portal da autoridade não são atribuíveis por administrador da organização.

## Categorias e complementos

As 10 categorias e os 10 complementos em `contrato.json` são **propostas**, não papéis aprovados. A escolha entre catálogo fixo ampliado e papéis personalizados por organização permanece aberta. Por isso este bloco não altera `Role`, `Permission`, `RolePermission`, `PERMISSION_CATALOG` nem `ROLE_PERMISSIONS`.

As 26 chaves em `contrato.json` também estão `planned_not_active`. O campo `owner` indica o módulo responsável por transformar a proposta em comportamento; ele não concede a chave nem afirma que o domínio já existe.

## Telas e rotas

Cada uma das 21 telas antigas possui um destino explícito. `existing` significa que a rota existe no objeto medido, não que toda paridade esteja pronta. `dependency` aponta uma função que depende de outro bloco ou integração. `archive` preserva a tela no acervo do M14 sem criar produto de varejo. O M11 não tem mais rota proposta: `/controle/usuarios/perfis` passou a existir com a tela Perfis de acesso (B-LEG-M11-06b), depois da decisão sobre o modelo de perfis (`D-MIG-M11-PERFIS-E-STATUS-NA-RECOMENDACAO`, opção A — catálogo fixo ampliado).

Este bloco não implementa tela. Quando os blocos visuais começarem, devem partir de `frontend/src/modules/users/pages/UsersPage.tsx`, `frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx`, `LoginPage.tsx` ou `ChangePasswordPage.tsx`, conforme a tela, e usar as skills `ts-frontend-full` e `ui-ux-pro-max`.

## Perguntas abertas e parada fail-closed

As 13 perguntas estão em `contrato.json` com `status=open` e os blocos afetados. Nenhuma recomendação do estudo tem efeito automático. O trecho dependente para até existir decisão expressa do dono; a parte independente dos demais blocos pode avançar sem relaxar a pergunta.

## Contrato de API nesta etapa

As únicas APIs citadas como existentes são as rotas atuais de usuários e papéis, protegidas por `users.read`, `users.manage` e `roles.manage`. Este bloco não publica endpoint futuro nem reserva resposta HTTP. Toda API posterior deve entrar em `API_CONTRACTS.md` no bloco funcional e repetir a autorização real no backend.

## Prova automatizada

`tests/b-leg-m11-01-contract.test.ts` falha se:

- a cobertura deixar de ser 196/196 ou um item perder destino;
- as contagens por tipo ou bloco mudarem sem atualização explícita;
- categoria, complemento, chave, tela ou pergunta desaparecer ou duplicar;
- uma das 26 chaves for ativada silenciosamente no catálogo de runtime por este bloco;
- uma pergunta aberta virar fato ou uma invariante fail-closed for relaxada;
- uma rota marcada como existente não existir no `App.tsx` do objeto julgado.

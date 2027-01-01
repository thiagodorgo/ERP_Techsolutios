# AGENTS.md — Contrato de execução do Codex (ERP Techsolutions)

> Este arquivo é o **contrato de execução para o Codex** neste repositório. Ele é o **espelho
> adaptado ao Codex** do `CLAUDE.md` e carrega **as mesmas regras**, preservando **a mesma lógica
> de execução por blocos**.
>
> **O Codex DEVE ler o `CLAUDE.md` inteiro antes de qualquer trabalho — ele é a fonte da verdade;
> este `AGENTS.md` é o espelho adaptado. Em divergência, prevalece o `CLAUDE.md`.** As diferenças
> entre os dois arquivos existem **apenas** onde o mecanismo é específico da ferramenta (comandos,
> caminho de descoberta de skills, invocação de subagentes). Toda regra de **produto, arquitetura,
> permissão, alçada, UX, execução e rastreabilidade** é **idêntica** nos dois contratos.
>
> Acima de ambos os contratos valem as **fontes de verdade** (§A1) — nunca a memória do agente.
>
> Leia o arquivo **inteiro** antes de qualquer coisa. Companheiros neste pacote (valem para os dois
> ambientes): `EXECUTION_MODEL.md` (modelo de blocos — detalhado), `comando-template.md` (molde de
> comando), `API_CONTRACTS.md` (contratos REST), `BUILD_ORDER.md` (mapa de fases/PRs).
>
> **Antes de qualquer bloco, leia `PROJECT_MEMORY.md`** — estado real do repositório (blocos
> B-076→B-109, stack confirmada, contratos já conectados, invariantes, KPIs). Ele resume a
> trilha viva de `agent-orchestration/`; onde divergir, vale a trilha no repo.

---

## Regra de espelhamento e interoperabilidade Claude Code ↔ Codex

> **Decisão do dono (2026-07-28, registrada em `agent-orchestration/controle/decisoes.md` — `D-INTEROP-CLAUDE-CODEX`):**
> `CLAUDE.md` é a **fonte da verdade** deste contrato de execução; `AGENTS.md` é o seu **espelho
> adaptado ao Codex**. As duas ferramentas (Claude Code e Codex) seguem **as mesmas regras**;
> `AGENTS.md` só difere onde o mecanismo é específico da ferramenta (comandos, caminho de skills,
> invocação de subagentes).
>
> - **Alterou um, altera o outro no mesmo trabalho** (mesmo bloco, commit e PR) para toda regra
>   comum. Diferenças permitidas **apenas** quando forem estritamente específicas da ferramenta.
> - **Em qualquer divergência, prevalece o `CLAUDE.md`.** As **fontes de verdade** (§A1) seguem
>   valendo acima de tudo; entre os **dois contratos espelhados**, o canônico é o `CLAUDE.md` — este
>   `AGENTS.md` é o espelho e cede em caso de conflito.
> - A sincronização **não apaga** decisões nem regras em silêncio; qualquer divergência é registrada
>   em `agent-orchestration/controle/` antes de consolidar (regra §A2).
> - **Skills nos dois ambientes:** o Claude Code descobre skills em `.claude/skills/`; o Codex, em
>   `.agents/skills/` (espelho em formato portátil `SKILL.md`, **mesmo conteúdo**). Ambos operam a
>   partir deste contrato canônico. A sincronização dos dois diretórios é feita por
>   `scripts/sync-agent-skills.mjs` — rode-o quando criar/alterar uma skill para manter os espelhos
>   idênticos. Ver a **tabela de mapeamento Claude Code ↔ Codex** ao final deste arquivo.

---

# PARTE A — Governança (mesma do `CLAUDE.md`)

## A1. Fontes de verdade (ordem de prioridade)

1. decisões aprovadas **explicitamente** pelo usuário
2. arquivos-base na raiz: `PRODUCT_CONTEXT.md`, `RBAC_MATRIX.md`, `APPROVAL_LIMITS.md`,
   `DESIGN_SYSTEM.md`, `COMPONENT_LIBRARY.md`, este `AGENTS.md`, o `CLAUDE.md` (canônico)
3. documentação em `docs/`
4. estrutura operacional em `agent-orchestration/`
5. implementação em `src/` (+ `frontend/` e o app Flutter em `mobile/flutter_app/`)

Os protótipos `*.dc.html` deste pacote são **fonte de verdade de UX/visual e de lógica de
interação** (steppers, validações, fluxos, estados), **subordinados** às fontes 1–2 para
**domínio, permissão e regra de negócio**. Divergência de **regra** (não de pixel) → vale o
arquivo-base.

## A2. Regra de conflito (sem consolidação silenciosa)

Conflito entre a base histórica do agente e o repositório atual — ou entre protótipo e
arquivo-base — deve ser **registrado explicitamente antes de qualquer consolidação**, em
`agent-orchestration/controle/`. Não escolha um lado em silêncio. Se bloquear, **pare e peça
validação**. Conflitos já resolvidos (não reabrir):

- **Backend C (memória antiga) × Node.js + TypeScript (repo):** vale **Node.js + TypeScript**.
  Esta divergência está **RESOLVIDA** — não é mais uma "decisão em aberto". O backend real e ativo
  é Node.js + TypeScript.
- **Rótulo de UI × nome técnico:** são **camadas**, não conflito (Parte B §3).

**Decisão do dono é LIMITE do plano (decisão do dono, 2026-11-21, `D-DONO-2111-DECISAO-E-LIMITE`).** Nas palavras do dono:
*"O que é que está acontecendo que eu falo uma coisa e você decide por outro caminho? Como aconteceu aí no CA18."*

- Nenhum plano, emenda ou recomendação corta, adia ou relaxa uma decisão do dono para caber em data.
- Se a regra do dono custa caro, pergunta-se ANTES, com o custo; até a resposta, vale a regra dele.
- Recomendação nunca vira padrão sobre decisão do dono: "sem resposta, vale a recomendação" não alcança uma decisão dele.
- Pergunta aberta fica parada, e o código que depende dela espera a resposta.
- Por quê: a Emenda 1.8 do `B-APP-ORG` tirou a comissão do critério do item 70 e adiou a trava do e-mail único no grupo,
  duas regras do dono, com "sem resposta, vale a recomendação"; a crítica pegou as duas como graves (CA18-01 e CA18-02).

## A3. Estrutura obrigatória (não remover, não esconder)

Preserve na raiz: os cinco arquivos-base, este `AGENTS.md`, o `CLAUDE.md`, `docs/`,
`agent-orchestration/`, `Kpis/`. Este pacote de handoff **não substitui** nenhum deles e deve
viver **fora de `src/`**.

## A4. Claude Code ↔ Codex (paridade de orquestração)

Claude Code e Codex operam a partir da **mesma** estrutura de orquestração e do **mesmo modelo de
blocos** (Parte C). O Codex opera a partir **deste** `AGENTS.md` (espelho) + o `CLAUDE.md`
(canônico) + a mesma estrutura em `agent-orchestration/`. A paridade é obrigatória:

1. **Antes de cada bloco**, leia `agent-orchestration/docs/status-geral.md` e
   `agent-orchestration/controle/` (estado, decisões, pendências) e o log em
   `agent-orchestration/codex/log-execucao.md`.
2. Continue os comandos em `agent-orchestration/codex/comandos/` **no mesmo formato**
   (`comando-template.md`). Claude Code espelha a mesma convenção (podendo isolar seu histórico em
   `agent-orchestration/claude/`) — **nunca apague** o que a outra ferramenta deixou;
   rastreabilidade **entre agentes/ferramentas** é regra.
3. **Valide bloco a bloco** e **só avance após aprovação** (junta — §C7), exatamente no mesmo
   protocolo que o Claude Code segue.

## A5. Fases e persistência

Fases: **Discovery → Definition → Architecture → Execution → Validation → Persistence.** Este
handoff entra em **Execution/Validation**. Tudo materialmente relevante (produto, arquitetura,
permissão, alçada, UX, execução, rastreabilidade) vai para **arquivo/estrutura operacional** —
não fica só no chat nem só no corpo do PR.

## A6. Regra de trabalho

Manter rastreabilidade · preservar organização por **módulos e domínios** · registrar decisões
e pendências em `controle/` · **não esconder conflitos** · separar **fato de hipótese** ·
escalar para documentação/skill especializada em vez de improvisar.


## A6-bis. Registro novo já nasce com os critérios: proibido o "e se faltar" (decisão do dono, 2026-12-25, `D-NAO-EXISTE-E-SE-FALTAR`)

Nas palavras do dono: *"nao existe uma OS concluida sem patio. cade os criterios?"*. Todo cadastro e toda OS só gravam
com os critérios preenchidos, em toda porta (tela, rota, importação, semente, console); a trava é na criação.

- Plano, crítica, código, tela e teste **não** tratam a falta de um critério como caso de negócio: nada de aviso, fila,
  estado, espera ou pergunta ao dono para "e se faltar".
- Porta que cria sem o critério é **defeito da porta**: conserta-se nela.
- Exceções decididas pelo dono: o que já existe vindo do sistema antigo e o pedido do policial, que nunca é recusado e é
  completado na triagem, antes de virar chamado.

## A7. Onde se MEDE — a ref alvo, nunca a árvore da sessão (decisão do dono, 2026-09-08, `D-MEDIR-NA-REF-ALVO`)

Toda afirmação sobre **contrato, elenco de agentes, skills ou configuração do repositório** é medida na
**ref que está sob julgamento** — `git show <ref>:<caminho>`, `git ls-tree <ref>`, `git cat-file` — e
**nunca** lendo o disco da sessão, a menos que a sessão esteja comprovadamente naquela ref.

**Por quê, medido em 2026-09-08.** O diretório da sessão pode estar numa branch qualquer, atrás da `main` e
com trabalho não commitado de outra sessão. Numa rodada só, esse caminho produziu **três contaminações**:
o `inspetor-de-terreno-da-junta` recebeu um item mandando bloquear por um `§C7.1-quater` **que não existia
em ref nenhuma**; o `porteiro-pos-merge` recebeu um **corpo de agente pré-merge**; e o orquestrador leu um
`.gitignore` de **23 commits atrás** e abriu uma **pendência falsa**, fechada no mesmo dia por
não-reprodução. Os dois gates se salvaram porque **mediram antes de aplicar** — quem orquestra não tem gate
e pagou o preço.

**Na prática:**
- **Antes de afirmar** que uma regra, um agente ou um arquivo "existe" / "não existe" / "diz X", diga em
  **qual ref** você mediu, e meça lá.
- **Sessão a partir de um worktree que acompanha a `main`.** É o que remove a classe inteira, em vez de
  detectá-la caso a caso.
- O `inspetor-de-terreno-da-junta` confere **corpo carregado × corpo julgado** (item 3.3) de forma
  **EOL-neutra** — `md5sum` cru dos dois lados **fabrica divergência** sob `core.autocrlf=true`
  (§C7.1-ter(c)).
- **Norma citada que não existe na ref julgada não se aplica.** Bloquear por cláusula que não está escrita é
  reprovação por construção — a patologia que a auditoria de 2026-08-28 mediu em **11 de 16** bloqueantes.

## A8. Decisão ao dono vai em artefato (decisão do dono, 2026-11-16, `D-DONO-1611-DECISAO-EM-ARTEFATO`)
Nas palavras do dono: *"A partir de agora para minhas decisoes vc tem que montar um artefato, com imagens, geficos e tudo mais para melhorar meu entendimento como analise e recomendacao de cada ponto. documente e espalhe a noficia."* **O que vale:** toda decisão que o orquestrador pede ao dono vai num artefato com gráficos e imagens, análise e recomendação por ponto, e o que vale se ele não responder; o chat fica curto. **O canal da resposta (decisão do dono, 2026-11-17, `D-DONO-1711-CANAL-ARTEFATO`):** o dono responde pelo seletor do próprio artefato — a recomendação vem primeiro, com nota opcional, e há um campo de comando livre —, e o orquestrador lê as respostas e os comandos do artefato a cada turno, confirma cada resposta no chat e marca o comando executado como lido.

---

# PARTE B — Guia de implementação do MVP

## 1. O que são os arquivos deste pacote

Os `*.dc.html` são **protótipos de design em HTML** — fonte da verdade de layout, hierarquia,
estados, cópia e **lógica de interação**. **Não são código de produção para copiar.** Recrie
essas telas no ambiente já existente:

- **Portal web** → **React** (`frontend/`)
- **App de campo** → **Flutter** (`mobile/flutter_app/`)
- **Backend** → **Node.js + TypeScript**, REST `/api/v1`, Prisma + PostgreSQL, Redis, monólito
  modular multi-tenant (Outbox para eventos)

Fidelidade **alta**: use os componentes do repo (`DESIGN_SYSTEM.md`, `COMPONENT_LIBRARY.md`);
onde houver equivalente, **use o do repo**.

| Arquivo | Conteúdo |
|---|---|
| `ERP Mobile.dc.html` | App de campo (Flutter) — 37 telas, guincho + prestador |
| `ERP Web.dc.html` | Console ERP (React) — 37 telas, 5 papéis |
| `Login.dc.html` | Login standalone (web + seleção de organização) |
| `Handoff MVP Mobile.dc.html` | Doc: 11 telas MVP mobile, reconciliação spec × protótipo |
| `Catálogo de Telas e Endpoints.dc.html` | Doc: inventário (74 telas) + endpoints |
| `support.js` | Runtime só para abrir os `.dc.html` (não portar) |

Para **ler a lógica**: abra o `.dc.html` como texto. Cada tela é um bloco
`<sc-if value="{{ sc_<screen> }}">…</sc-if>`; estado e handlers estão na `class Component`
(`renderVals()`, `setState`, métodos de ação).

**Skills e subagentes do Codex (mecanismo — mesma FUNÇÃO do Claude Code):**

- **Skills:** o Codex descobre as skills em **`.agents/skills/`** (formato portátil `SKILL.md`,
  espelho do que o Claude Code lê em `.claude/skills/`). Invoque uma skill por **`$nome-da-skill`**
  ou deixe que ela seja **ativada automaticamente pela descrição** quando a tarefa casar. Skills
  especializadas (multi-tenant, RBAC, frontend, Flutter, UI/UX, auditoria de código) devem ser
  usadas em vez de improvisar (§A6). Manter os dois diretórios idênticos via
  `scripts/sync-agent-skills.mjs`.
- **Subagentes / papéis de junta:** os **23 papéis** que o Claude Code roda como subagentes isolados
  (`.claude/agents/*.md`) estão espelhados para o Codex em **`.agents/agents/*.md`** — **corpo verbatim**
  (as instruções e os poderes de **VETO** não sofrem drift), com um preâmbulo de orientação Codex no topo.
  O índice e o **protocolo de emulação da junta** estão em **`.agents/agents/README.md`**: se o seu Codex
  puder criar subagentes isolados, invoque cada arquivo como a definição do subagente; se **não** puder,
  **EMULE** a junta adotando um papel de cada vez (planejador → crítico-adversarial → dev → cada revisor de
  veto num **passe adversarial independente**) e registre os votos na ata (`docs/juntas/`). **A junta é
  OBRIGATÓRIA (§C7); só o mecanismo muda — o papel, os poderes e as regras são os mesmos.** Mantenha
  `.claude/agents/` ↔ `.agents/agents/` em dia via `scripts/sync-agent-agents.mjs`.

## 2. Regras de ouro (não violar)

1. **Siga a arquitetura existente do repo.** Não reestruture pastas, não troque libs, não
   introduza novo state manager sem aprovação.
2. **Trabalho em blocos pequenos e verticais** (Parte C) → **1 bloco = 1 branch = 1 PR no
   GitHub**.
3. **Nada de segredos versionados.** `.env` real nunca entra no git.
4. **API `/api/v1`.** Auth: **Cognito** em prod, **local contract-compatible** em dev. Contexto
   vem dos **claims do JWT** — `sub · tenant_id · tenant_role · tenant_roles · permissions ·
   email · scope`; `tenant_id`+`tenant_role` obrigatórios. **Backend é a autoridade final** de
   autorização; a UI só molda/esconde. `X-Tenant-Id` só resolve a organização ativa em
   multi-org.
5. **Backend é Node.js + TypeScript** (registro histórico em C não vale — A2).
6. **Reconcilie papéis/permissões/alçadas** com `RBAC_MATRIX.md`, `APPROVAL_LIMITS.md`,
   `docs/03-atores-papeis.md`, `docs/04-regras-negocio.md` **antes** de codar permissão.
7. **Offline-first no mobile:** escrita vai para fila local e sincroniza depois (§6).
8. **Segurança de payload/auditoria (allowlist):** nunca exponha `token`, `path`, `bucket`,
   `storage key`, `base64`, conteúdo binário nem `tenant_id` externo em resposta pública ou em
   metadados de auditoria. Tenant sempre resolvido pelo **ator autenticado**.

## 3. Modelo de papéis (linguagem)

Frontend **nunca** exibe termo técnico — camada técnica só no código/claims:

| Interno (código/claims) | Rótulo na UI |
|---|---|
| `platform_admin` | Admin Plataforma |
| `tenant`/`org` | organização |
| `field_dispatcher` | Operação de Campo |
| `field_technician` | Técnico de Campo |
| `role` | perfil · `scope` → contexto · `rbac`/`permission` → permissões |

Papéis canônicos (`RBAC_MATRIX.md`): `platform_admin · tenant_admin · manager · operator ·
finance · inventory · field_technician · auditor · support`. O papel decide navegação, tela
inicial e blocos exclusivos, e vem da **sessão/claims** — nunca de seletor de UI.

## 4. Web (React em `frontend/`)

Tela de montar algo permite arrastar: o item disponível entra onde for solto e a ordem muda arrastando; clique e teclado continuam (decisão do dono, 2027-01-01, D-DONO-0101-PADRAO-ARRASTAR).

Siga o roteamento, a camada de dados e o design system atuais do `frontend/`. Shell: sidebar de 236 px,
sem barra de cima; a busca e o sino ficam na sidebar. A sidebar recolhe para 74 px (os rótulos somem, os
ícones centralizam, os contadores permanecem). A pele é a do modelo aprovado em 27/11/2026
(`D-DONO-2711-SIDEBAR-MODELO-VIDEO`): painel de vidro grafite, solto da borda, com os tokens `--ps-*` do
`DESIGN_SYSTEM.md`. Ícones: **lucide-react**. **37 telas web** em 5 papéis — índice completo em
`Catálogo de Telas e Endpoints.dc.html` (Parte 1); ordem em `BUILD_ORDER.md`.

**Telas bespoke (referência de qualidade):** Cloud Billing (rótulo na tela: Custo da nuvem, decisão do dono de 27/11) ·
Visão Geral da Plataforma · Dashboard Operacional · OS Lista · OS Detalhe · Despachos · Estoque · Organizações ·
Detalhe da Organização · Console Dispatcher · Cobranças.

**Tela nova segue o padrão que JÁ EXISTE no sistema: nada de tela do zero** (decisão do dono, 2026-10-11,
`D-TELAS-SEGUEM-O-PADRAO`). Nas palavras do dono: *"a construção de novas telas tem que acompanhar o padrao do sistema, importante usar as skills de frontend e deixar clarificado que o padrao que ja ha no sistema deve ser seguido, nada de fazer novas telas do inicio. documente e espalhe esse requesito"*.

1. **Comece da tela-modelo.** Antes de criar, ligar ou refazer uma tela, ache a tela EXISTENTE mais parecida e parta
   dela:
   - lista → `frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx`, a lista padronizada que está no ar.
     `frontend/src/pages/WorkOrdersListPage.tsx` e as irmãs dela são legado SEM rota e nunca servem de modelo;
   - cabeçalho e página-padrão → as Telas Padronizadas de `D-OS-CABECALHO-PADRONIZADO` (§11);
   - detalhe, painel ou formulário → o equivalente do mesmo módulo, ou o mais próximo.

   Dela vêm o shell, o cabeçalho, os componentes de `COMPONENT_LIBRARY.md`, os tokens, a camada de dados (service e
   hook) e os estados obrigatórios (§7).
2. **Use as skills de frontend do repositório.** `ts-frontend-full` serve para implementar e `ui-ux-pro-max` para
   revisar. No Codex, as duas ficam em `.agents/skills/`. As skills de "gosto" instaladas fora do repo NÃO criam
   padrão: valem abaixo de `DESIGN_SYSTEM.md`, `COMPONENT_LIBRARY.md`, do §11 e deste item.
3. **Proibido:**
   - layout, componente, paleta, tipografia ou espaçamento novos quando o sistema já tem o equivalente;
   - reescrever do zero uma tela que já existe.

   Componente novo só nasce quando não há equivalente, e nasce NA biblioteca, com registro.
4. **Todo plano e todo prompt de dev de tela citam a tela-modelo (arquivo) e as skills.** O revisor e o
   `cognicao-visual` conferem.
5. **Este item NÃO revoga o §11.** Onde a tela tem referência renderizada, ela continua sendo o alvo de layout e de
   conteúdo ("PNG vence para layout/intenção"), até o dono responder a pergunta registrada em
   `D-TELAS-SEGUEM-O-PADRAO`. O padrão do sistema rege o resto: componentes, tokens, camada de dados, estados e tudo
   aquilo sobre o que a referência não diz nada.
6. **Painel com lista: blocos clicáveis e linha que abre o detalhe** (decisão do dono, 2026-10-12,
   `D-PADRAO-BLOCOS-CLICAVEIS`). Nas palavras do dono, ao aprovar a tela do Financeiro: *"a ultima tela do biling foi
   aprovada e fica como base do sistema os boxs clicaveis as linhas abrindo propriedades, gostei"*. A referência é
   `docs/claude-code-handoff/screen-refs/financeiro-ab.reference.html`:
   - todo indicador e todo bloco de resumo é clicável (botão, com foco visível) e leva à lista já filtrada; o filtro
     aparece acima da lista e sai com um clique;
   - a linha da lista tem UMA linha de altura (até 44 px) e nenhum botão de ação; texto longo corta com reticências e
     mostra o texto inteiro ao passar o mouse;
   - clicar na linha, ou Enter/Espaço com foco nela, abre logo abaixo o detalhe, com as propriedades e as ações; um
     detalhe aberto por vez.

   Vale para tela nova e para tela que for refeita. Os componentes nascem NA biblioteca (item 3) no primeiro bloco
   que usar o padrão. As telas padronizadas de `D-OS-CABECALHO-PADRONIZADO` (§11), cujas linhas levam a uma página de
   detalhe, continuam como estão até o dono responder a pergunta registrada em `D-PADRAO-BLOCOS-CLICAVEIS`.
7. **Toda tela sai em 3 opções para o dono aprovar** (decisão do dono, 2026-10-13, `D-TELAS-TRES-OPCOES`). Nas
   palavras do dono: *"as cinco telas padronizada quero 3 opççoes para cada. documente, memorize e difunda para todos em
   toda tela que sair pronta eu quero tres opções para aprovar"*.
   - **A maquete:** toda tela nova ou refeita, web ou mobile, passa por uma maquete com **3 opções visuais** (A, B e C,
     com seletor para trocar entre elas). Ela é montada a partir da tela-modelo e do padrão do sistema (itens 1 a 6) e
     traz, fora da tela, um quadro com o que já tem dado, o que falta no backend e os prós e contras de cada opção.
   - **A escolha** *(superada em 2026-10-14 pelos itens `D-APARENCIA-POR-USUARIO` e `D-TELAS-SAEM-COM-TRES`, abaixo)*: o dono
     escolhia uma ou pedia a mistura (no Financeiro foi "uma junção de a com b"). Hoje o dono aprova as 3, que vão
     todas para `screen-refs/`, e o plano do bloco cita as 3.
   - **Leitura do orquestrador, declarada como tal (§A6):** as 3 opções vêm ANTES do dev, porque refazer tela pronta
     custa mais, e a tela implementada é conferida contra as opções aprovadas. Se o dono quiser as opções também depois
     da tela pronta, isto se corrige numa linha.
   - **As 5 telas padronizadas** de `D-OS-CABECALHO-PADRONIZADO` ganham as 3 opções agora; até a escolha, ficam como
     estão.
   - **As 3 opções aprovadas ficam TODAS, como aparências que cada usuário escolhe** (decisão do dono, 2026-10-14,
     `D-APARENCIA-POR-USUARIO`; atualiza "A escolha", acima). Nas palavras do dono: *"eu aprovo as telas, todas as tres de toda tela, vamos usar um modo em configuração para mudar o aspecto do sistema de caracter pessoal de cada usuario, as que ja foram feitas as tres versoes, otimo, as demais telas, todas tem que passarem por esse ajuste. por enquanto so documente."*
     - Cada tela tem as 3 aparências aprovadas, e cada usuário escolhe a sua num modo em Configurações. É preferência
       PESSOAL do usuário, não da organização.
     - Já têm as 3 aprovadas: Pátios, Dashboard e Ordens de Serviço (`screen-refs/*-3opcoes.reference.html`). Todas as
       outras telas passam pelo mesmo ajuste.
     - **Toda tela sai com as 3 opções** (decisão do dono, 2026-10-14, `D-TELAS-SAEM-COM-TRES`): *"As telas aparti de
       agora saem com três opções documente e difunda"*. A tela implementada entrega as 3 aparências aprovadas, não só
       uma.
     - **O seletor já existe** (correção factual, §A7, medida na `origin/main` `e7e8d678` em 2026-11-09). Foi entregue
       no PR #461 (`b2f8e6cf`) e fica no menu do usuário (`D-APARENCIA-RESPOSTAS` (c)); a preferência fica no navegador,
       por organização e usuário. Pátios, Dashboard, Ordens de Serviço, Financeiro e Checklist já estão nas 3
       aparências. A `P-APARENCIA-POR-USUARIO` cobre agora só o resíduo das telas de Pátios.
   - **Quem monta a maquete é o Claude, nunca o Gemini** (decisão do dono, 2026-10-13, `D-DESIGN-SO-CLAUDE`): *"nao use
     o gemini free para essas coisas, eu so confio no claude desing"*. Vale para maquete, opção visual e todo trabalho de
     tela.
   - **Telas novas: um LOTE por módulo, e sai UMA tela** (decisão do dono, 2026-11-20, `D-DONO-2011-UMA-TELA-POR-LOTE`; atualiza, só para as telas novas, as regras de 3 opções acima). Nas palavras do dono: *"as telas que faltam você vai passar um lote para mim, por exemplo, lote do estoque, aí eu beleza, aí a gente vai tela por tela definindo quais itens e o que mostrar nessas telas, para você só ter que fazer uma tela ao invés de três"*; e, ao confirmar: *"[as] que tem as três aparências aprovadas, vamos manter. Isso vai servir só para as novas. Vale também para o app. Claro, tem que deixar na ordem. A ordem dos lotes tanto faz."*
     - **O lote:** para as telas que ainda NÃO têm as 3 aparências aprovadas (web e app), o orquestrador apresenta ao dono um lote por módulo, num artefato. Para cada tela, o lote mostra como ela está hoje, o desenho aprovado e a recomendação de itens: o que mostrar, indicadores, filtros e o que abre ao clicar. O dono responde tela a tela pelo seletor do artefato.
     - **A tela sai UMA**, como o dono definiu, no padrão do sistema (itens 1 a 6 deste §4). Não há maquete de 3 opções nem as 3 aparências para essas telas.
     - **As que já têm as 3 aparências aprovadas ficam como estão**, com o seletor de aparência por usuário funcionando.
     - **Leitura do orquestrador, declarada (§A6):** "tem que deixar na ordem" quer dizer que a tela fica arrumada, no padrão do sistema. A ordem dos lotes é do orquestrador. Quem monta o lote e a tela é o Claude (`D-DESIGN-SO-CLAUDE`).
8. **Pop-up (modal) em paisagem, tudo à vista** (decisão do dono, 2026-12-11, `D-POPUP-PAISAGEM`). Nas palavras do
   dono, sobre um painel de registro que abria como uma tira vertical: *"O pop-up ... ele está como uma tira na vertical. Eu gostaria que ele ficasse na mesma proporção da tela, em paisagem, com os campos. ... não ia precisar ficar rolando no mouse para chegar no botão de registrar ... Eu quero que ele fique todo, o pop-up que aparecer, fique todo na frente da janela. ... A partir de agora, de quando nós passar novamente, ajeita o que a gente já fez. Mas por enquanto vamos só para frente. ... Tem como a gente padronizar isso daqui para frente e deixar registrado?"*
   - **Forma:** pop-up (modal) de formulário é centralizado e em PAISAGEM, mais largo que alto, na proporção da tela;
     nunca tira vertical nem gaveta lateral estreita.
   - **Campos em colunas:** os campos se distribuem em 2 a 3 colunas, e o pop-up inteiro, com o botão de ação, fica
     visível de uma vez, sem rolar a página nem o pop-up.
   - **Ações sempre à vista:** os botões de ação (Cancelar, Registrar/Salvar) ficam no rodapé do pop-up, sempre visíveis.
   - **Leitura do orquestrador, declarada (§A6):** "caber" se confere em 1366×768 e em 1440×900; o pop-up ocupa no
     máximo ~90% da altura e ~90% da largura da janela. Se, mesmo em colunas, o conteúdo não couber, rola só o miolo,
     com cabeçalho e rodapé fixos: exceção declarada no plano do bloco, nunca padrão.
   - **Alcance:** toda tela e maquete web NOVA a partir de agora. Tela que já existe se ajusta quando for refeita ou
     tocada de novo ("quando nós passar novamente"); não se abre bloco só para isso agora. A maquete de Pessoas, ainda
     não implementada, já sai no padrão novo.
   - **Leitura do orquestrador, declarada (§A6):** o mobile (Flutter) não entra, porque tela de celular é retrato e vale
     o padrão do app. O dono pode estender.

9. **Fotos no detalhe: faixa deslizante** (decisão do dono, 2026-12-29, `D-FOTOS-DESLIZANTES`). Nas palavras do dono:
   *"fazer tipo um box que conforme tenha mais fotos, dê para ir andando dentro desse box, puxando da direita para a
   esquerda"* e *"ficou massa. Documente isso para padronizar no resto do sistema"*. Toda tela que mostra várias fotos no
   detalhe de um registro (linha aberta, ficha, janela) usa a faixa:
   - as fotos ficam numa linha só, dentro de um box de altura fixa, e andam com o dedo, com o mouse ou pelo teclado;
     setas nas pontas, que somem no começo e no fim; nunca uma pilha de fotos que empurra o resto da tela;
   - cada foto tem legenda, e acima da faixa ficam a quantidade e quantas faltam;
   - foto que falta aparece como espaço marcado, no molde de `VehiclePositionEmpty`, e nunca como foto de exemplo;
   - clicar na foto abre em tamanho grande, com Anterior e Próxima; arrastar a faixa não abre foto;
   - quem não pode ver a foto não a recebe: a faixa mostra só o que o servidor entregou.

   É UM componente da biblioteca, sem dependência nova. **Leitura do orquestrador, declarada (§A6):** vale para tela nova
   e para tela que for refeita ou tocada de novo; no aplicativo, vale o mesmo gesto com o componente do próprio app.

10. **Busca: na barra lateral, resultado que desce do próprio campo** (decisão do dono, 2026-12-29, `D-BUSCA-PADRAO`).
   Nas palavras do dono: *"Essa pesquisa já foi aprovada para ficar na sidebar"*, *"para baixo... Não ficar no meio da
   janela"*, *"Mais compacto. Mas que não deixe faltar detalhes"*, *"Mostra só o que ele está procurando"* e, sobre o
   que a pessoa não pode acessar, *"nem mostra na busca"*. Vale para todo o sistema web:
   - há UM lugar de busca, na barra lateral (inclusive pelo atalho Ctrl+K). Tela nenhuma cria campo de busca próprio: o
     que se procura nela, como uma vistoria ou uma ordem de serviço, sai na mesma busca. Filtro de lista não é busca;
   - o resultado abre para baixo, colado no campo, sem janela no meio da tela e sem escurecer o fundo;
   - a lista é compacta, um pouco mais larga que o campo, e o nome aparece inteiro, sem corte;
   - só o que foi procurado: sem título de grupo e sem o nome do módulo ao lado. O módulo aparece apenas quando dois
     resultados têm o mesmo nome, para a pessoa saber qual é qual;
   - o que a pessoa não pode abrir ou ver não aparece: nem com cadeado, nem levando a "acesso não permitido". Registro
     vem do servidor já recortado pela permissão, pela organização e pelo pátio;
   - setas, Enter e Esc funcionam, e clicar fora fecha.

   É UM componente da biblioteca (`CommandPalette`); não se cria outro. **Leitura do orquestrador, declarada (§A6):**
   campo de busca próprio que já existe numa tela sai quando ela for refeita ou tocada de novo; escolher um valor dentro
   de um formulário (cliente, veículo) não é busca do sistema; o aplicativo segue o padrão dele.

## 5. Mobile (Flutter em `mobile/flutter_app/`)

Siga a estrutura do app existente (test/features já usa a convenção `bNNN_<slug>_test.dart`). A regra de
tela nova do §4 (`D-TELAS-SEGUEM-O-PADRAO`) vale aqui também: a tela-modelo é a feature mais próxima em `lib/features/`.
Persistência local para fila de sync/flags offline. **11 telas do MVP** detalhadas em
`Handoff MVP Mobile.dc.html`; catálogo completo (37) no catálogo geral.

## 6. Offline / sync (mobile)

Escrita local → fila → replay em `POST /api/v1/mobile/sync/*`. **Idempotência = tenant +
usuário + `client_action_id`.** Conflitos com resolução manual inicial (ver B-107). Evidências:
multipart, blob local opaco apagado só em `status=stored`; `rejected/scan_failed/pending_review`
/erro/timeout **preservam** o blob (ver B-108).

## 7. Estados obrigatórios por tela

loading/skeleton · empty · error · **acesso não permitido** · offline/sync (mobile) ·
dados desatualizados. Já desenhados nos protótipos — recriar.

---

# PARTE C — Modelo de execução por blocos (a "lógica" a preservar)

> Resumo operacional. Detalhe completo, com exemplos, em `EXECUTION_MODEL.md`; molde em
> `comando-template.md`. **Este é o mesmo modelo que o Codex sempre seguiu e que o Claude Code
> também segue — mantê-lo é obrigatório nos dois ambientes.**

## C1. O que é um bloco

Unidade de trabalho pequena e vertical, com **ID**, **comando** em
`agent-orchestration/codex/comandos/B-NNN-<slug>.md`, **escopo cirúrgico**, **bateria de
validação** e **rastreabilidade**. Tipos:

| Sufixo | Tipo | Papel |
|---|---|---|
| `B-NNN` | **Feature** | implementa código funcional **e atualiza os KPIs no próprio PR** (C3) |
| `B-NNNK` | **Resumo de marco** (opcional) | consolida KPIs de um marco; deixou de ser etapa obrigatória (C3) |
| `B-NNNF` | **Correção de KPI** | conserta/limpa KPIs e documentação |
| `B-NNNG` | **Gate** | avaliação/aprovação de um bloco de feature |

## C2. Ciclo de vida (não pular etapas)

1. **Ler** status/controle/log e o comando do bloco.
2. **Implementar** só dentro do **escopo permitido**; respeitar o **escopo proibido**.
   **Decisão nova no meio do bloco vira EMENDA do plano antes do código (decisão do dono, 2026-10-17,
   `D-EMENDA-ANTES-DO-CODIGO`; respondida "nas recomendações").** Quando o dono decide algo que muda um bloco já em
   desenvolvimento, a decisão entra primeiro como emenda escrita do plano (com o critério de aceite e os caminhos
   afetados), passa pela revisão do plano (o `critico-adversarial` nos blocos de invariante, §C7.1-ter(b); nos demais, um
   revisor independente), e só então o dev mexe no código. Por quê: no `B-O6R-07c-b1` a trava "No local" entrou
   direto no código, sem plano nem crítica; foi posta num caminho só, e a junta achou 5 desvios (ciclo 1 reprovado).
3. **Validar** com a **bateria exata** do comando (formato → analyze → testes do bloco →
   regressões dos blocos anteriores → suíte → `npm run check/lint/test/build` →
   contratos → `git diff --check`).
4. **Limpar artefatos** (política de limpeza pós-validação).
5. **Atualizar os KPIs no próprio PR** (C3) com contagens de execução real e **abrir PR no GitHub**
   (branch por bloco).
6. **Junta do PR valida** (inclusive os números de KPI). Verde da junta = merge (autonomia por juntas,
   §C7); o humano audita a posteriori pelo history.
7. **Registrar** decisão/estado em `agent-orchestration/`.
8. **PORTEIRO PÓS-MERGE — o gate do próximo start (decisão do dono, 2026-08-12, `D-PORTEIRO-POS-MERGE`).**
   Concluído o merge, nasce o agente `porteiro-pos-merge` (nível menor, Opus declarado — §C7.6). Ele **revalida** o que foi
   entregue — promessa do PR × diff real, contagens **reexecutadas** (não copiadas), KPI com `merge_commit`/
   `approved_head` preenchidos, ata da junta, pendências abertas/fechadas conferidas por amostragem, limpeza
   §C5, e se alguma pendência que **BLOQUEIA** o próximo alvo continua aberta. Só então **autoriza o início
   da próxima demanda** (`LIBERADO` / `LIBERADO COM RESSALVA` / `BLOQUEADO`), e morre até o próximo merge.
   **Sem parecer dele, nenhum bloco novo começa** — antes disso, quem entregava era quem atestava a própria
   entrega e já emendava no bloco seguinte.

## C3. Política de KPI por PR (permanente) — **revoga a política pós-avaliação humana (2026-07-13, D-KPI-PER-PR)**

> **CONGELADO (2026-10-04, `D-GOV-PROPORCIONAL`, §C7 item 8(5)):** até segunda ordem do dono, PR nenhum atualiza `Kpis/*`.

> A política antiga ("KPI só após avaliação humana em bloco `…K`") está **REVOGADA**. Decisão do dono
> (Thiago), rodada Ω-GOV. A junta do PR valida os números; o humano audita a posteriori pelo history.

1. Todo PR que altere **código, teste ou escopo** atualiza `Kpis/kpis-latest.json`, `Kpis/kpis-history.*`
   (append) e `Kpis/index.html` **no mesmo PR**.
   **0. O ARTEFATO PRINCIPAL É O `Kpis/index.html` — não os JSON** (decisão do dono, 2026-08-04,
   `D-KPI-INDEX-PAINEL`). Os JSON são a **fonte de dados**; o painel é a **entrega** — é ele que o dono abre
   para ver onde o projeto está. Consequências obrigatórias:
   - O painel **hidrata em runtime** dos JSON (cards, histórico **e gráficos**). Atualizar os JSON já move o
     painel; **nunca** cravar número no `app.js` que divergisse do JSON (o embutido é só fallback honesto de
     `file://`, congelado no último merge e rotulado como tal).
   - **Visão gráfica obrigatória** (`#charts-section`): cobertura de testes por entrega, blocos entregues,
     entregas por rodada e ritmo de entrega — **SVG inline, zero dependência** (PD-004). Sem dado real
     (`file://`/offline) a seção **fica escondida**; painel não inventa série (D-007).
   - PR que **inaugure uma dimensão nova** (métrica, rodada, trilha) entrega **no mesmo PR** a visualização
     correspondente no painel — número novo sem lugar no painel é entrega incompleta.
   - Guard permanente: `tests/kpi-dashboard-charts.test.ts` executa o `app.js` de verdade e falha se o painel
     defasar do último snapshot, se algum gráfico sumir ou se a seção mentir sem dado.
2. **Política dupla REVOGADA (decisão do dono, 2026-08-12 — `D-KPI-DUPLA-REVOGADA`).** O painel de KPI do
   Flutter (`mobile/flutter_app/Kpis/`) foi **apagado**: existia UM painel por trilha, e manter dois em
   paridade manual só multiplicava o trabalho e o risco de divergirem. **O painel é UM: `Kpis/`.** PR que
   toque Flutter/mobile atualiza `Kpis/*` como qualquer outro, com a métrica `flutter_tests` de execução
   real — nada de segundo conjunto.
3. Contagens de teste **do que o PR exerceu** vêm de **execução real no PR** — nunca copiadas do bloco
   anterior. Métricas de trilhas que o PR **não tocou** (ex.: mobile num PR web-only) carregam o último valor
   oficial **com nota explícita** no history.
4. `mvp_demo`/`mvp_vendavel` só mudam quando o PR **mover escopo**, com 1 linha de justificativa no history.
5. Blocos `…K`/`…F` deixam de ser etapa obrigatória (podem virar **resumo de marco**). Campos `pr`,
   `merge_commit`, `approved_head` referem-se ao **PR corrente**; `status: "published_per_pr"`.
   **`merge_commit`/`approved_head` são `null` na autoria** (só existem pós-merge) e recebem **backfill
   pós-merge** (com a reconciliação de PR#/hash no bloco seguinte); `pr` é preenchido após `gh pr create`.
   `null` nesses campos na autoria **não bloqueia** (a regra antiga de bloqueio por `null` foi revogada).
6. A **validação dos números é da junta do PR**. Todo PR atualiza `Kpis/*` — não há mais segundo conjunto
   (§C3.2). O `Kpis/index.html` é o artefato principal e hidrata dos JSON.

## C4. Disciplina de escopo (por bloco)

Todo comando declara **escopo permitido** e **escopo proibido** com caminhos exatos. Fora de
autorização explícita, **não** tocar: `prisma/**`, `migrations/**`, `infra/**`, `.env`,
lockfiles JS, `pubspec.yaml/lock`, Figma. **KPIs deixaram de ser escopo proibido de feature (D-KPI-PER-PR):**
todo PR que altere código/teste/escopo **DEVE atualizar** `Kpis/*` **no próprio PR** — ver §C3 (o painel é
UM só desde `D-KPI-DUPLA-REVOGADA`).

**Migração nova** (`D-MIGRACAO-COM-TRANSACAO-EXPLICITA`): com mais de uma sentença leva `BEGIN;`/`COMMIT;` no próprio
`migration.sql` e drill por prefixo; DDL não transacional (`CONCURRENTLY`) fica sozinha no arquivo e declara
`-- NAO-ATOMICA: <motivo>`; o guard é `node scripts/migration-transaction-guard.mjs`, que roda no `npm test`.
**Migração nova nasce de `node scripts/nova-migracao.mjs <slug>`** (B-MF-1): o alocador escolhe um carimbo que nunca
colide com a base nem com os PRs abertos; carimbo repetido é barrado antes do merge pelo guard de migração
(`node scripts/main-fluida/carimbos.mjs --base origin/main`, passo do job `backend` no CI).

## C5. Limpeza pós-validação e **pós-merge** (permanente)

Todo bloco que rodar testes/builds/Flutter/Node/Android/iOS/artefatos **limpa os temporários ao
final**, sem apagar arquivos rastreados e preservando untracked explicitamente permitidos (ex.:
os 3 PNGs de marca).

**Limpeza pós-merge OBRIGATÓRIA (disco escasso — decisão do dono, 2026-07-20).** Toda vez que um PR
**merga**, além de já usar `--delete-branch` (remoto), o agente **limpa o lixo local** que cada rodada
deixa — o dono está com pouco espaço em disco e não quer varrer manualmente. Rotina mínima ao concluir
cada merge (script pronto em `scripts/post-merge-cleanup.sh`):

1. **Artefatos de build** (regeneráveis, quase todos gitignored): `frontend/dist/`, `dist/`,
   `coverage/`, `*.tsbuildinfo`, `.vite/`, saídas de `flutter build`/`build/` do app quando houver.
2. **Branches locais já mergeadas**: `git branch --merged main | grep -vE '^\*|(^|\s)main$' | xargs -r git branch -d`.
3. **Referências remotas mortas**: `git remote prune origin` (as branches remotas já caem no `--delete-branch`).
4. **Scratchpad da sessão** e temporários de teste soltos (nunca arquivos rastreados nem os untracked
   permitidos — ex.: 3 PNGs de marca, `.env` local, `.agents/skills/*` e `.claude/skills/*`).

**Limpeza PROFUNDA de caches de ferramenta (disco chegou a 100%, 2026-08-12).** Build artifacts do repositório
não são o que enche o disco — os caches de ferramenta são. Medido nesta máquina: `~/.gradle/caches` 4,0 GB ·
`AppData/Local/Android/Sdk` 7,1 GB · disco virtual do Docker 21,8 GB · npm cache 0,6 GB. Rodar
`DEEP_CLEAN=1 bash scripts/post-merge-cleanup.sh` a cada poucos merges (ou quando o livre cair de ~10 GB):
libera gradle/npm/docker sem tocar em `node_modules`, `.env` nem rastreado. Recuperou **4,85 GB** na primeira
execução. **Armadilha do Docker no Windows:** `docker image prune` libera espaço DENTRO da VM, mas o
`docker_data.vhdx` **não encolhe** — compactar exige `wsl --shutdown`, que derruba PostgreSQL/Redis; por isso
fica fora do automático. **Diretriz completa, com os 3 níveis, o roteiro de compactação passo a passo e a
lista do que NUNCA se apaga: `docs/limpeza-de-disco.md`** (executada em 2026-08-12: 2,1 → 28 GB livres).

**Nunca** apagar: arquivos rastreados, `node_modules`/`.pnpm-store` (reinstalar custa caro), `.env`
real, os untracked explicitamente permitidos. Em dúvida, `git status`/`git clean -nxd` (dry-run) antes.
A limpeza é **reportada em 1 linha** no fechamento do bloco (o que foi removido), nunca silenciosa.

## C6. Rastreabilidade

Todo bloco registra: **ID · PR # · merge commit · approved head · gate · status**
(`published_per_pr` na política vigente; `published_after_human_approval` no histórico anterior).
Contratos versionados por data/bloco (ex.: `mobile_evidence_file_upload@2026-06-18.b108`).

## C7. Política de autonomia por juntas (permanente) — **D-SAN-AUTONOMIA (2026-07-13)**

Norma permanente (não só de uma rodada). Substitui, onde aplicável, a aprovação humana por PR.

1. **Verde da junta = merge + próximo bloco.** Toda decisão que seria humana passa por **junta de agentes**
   (composição por bloco, ≥3): maioria simples nos blocos normais; **unânime com 5 agentes** nas decisões
   críticas (deploy de PRODUÇÃO, dependência nova, contratação/config de serviço externo, **chamada a serviço
   externo tarifado/pago**). Votos+justificativa
   em `agent-orchestration/omega/juntas/J-<n>-<tema>.md`. **Junta sem registro = merge inválido.**

   **1-ter. ESCOPO DO VEREDITO E CALIBRAÇÃO POR RISCO (decisão do dono, 2026-08-28,
   `D-JUNTA-ESCOPO-E-CALIBRACAO`).** Dois ajustes, medidos em `agent-orchestration/omega/auditoria-juntas-2026-08-28.md`
   (≈155 juntas, ≈66 ciclos, 34 defeitos reais de produto pegos — e 3 blocos consumindo 24% dos ciclos,
   com o bloqueante final sendo **processo/medição em 11 dos 16**):

   **(a) Todo voto declara `escopo`, além de `gravidade`.** `dentro-do-bloco` → `bloqueia` reprova, como
   sempre. `pre-existente` (a classe do achado antecede o bloco e/ou está fora do escopo permitido dele)
   → **não reprova**: vira **pendência nomeada com bloco dono**, e o número afetado é publicado com **N,
   forma e causa**. O jurado declara o escopo **com evidência de data ou origem**; a ata registra; o
   `inspetor-de-terreno-da-junta` confere na passada seguinte. **Escopo declarado sem evidência é tratado
   como `dentro-do-bloco`.** O veto continua inteiro para o que o bloco mexeu. Por quê: no ciclo 4 do
   `B-O6R-02` o bloco foi reprovado por um defeito de arnês que ele **não criou** (`audit-security.test.ts`
   é de 08/06; o fixture nasceu no bloco anterior em 19/08; a branch começou em 20/08) e que o §5 do
   próprio plano **proibia** o bloco de consertar.

   **(b) Quórum por risco, agora escrito.** **Unanimidade de 3** quando o bloco toca **dinheiro,
   segurança, permissão ou perda de dado**; **maioria de 3** no resto; **unanimidade de 5** permanece só
   para as decisões críticas do item 1 (produção, dependência nova, serviço externo pago). O
   `critico-adversarial` ataca o plano **apenas** nos blocos de invariante. Por quê: "invariante financeiro
   = 5/5" era regra **não escrita** — vivia só nos corpos dos jurados e nas atas — e reprovou quatro ciclos;
   e a resposta do protocolo à reprovação é escalar, o que **reduz** a chance de unanimidade a cada ciclo
   (16 identidades inelegíveis e 14 especialistas criados só nesse bloco).

   **(c) Duas lições de terreno viram regra.** **Junction/symlink de `node_modules` entre worktrees é
   PROIBIDA** (em 26/08 a remoção de um worktree apagou o `node_modules` do worktree do dev por dentro de
   uma junction e mutilou o da árvore principal): cada worktree roda `npm ci` próprio, remoção só por
   `git worktree remove --force`. E **não se mede o conteúdo de um commit com `git archive` + `tar` sob
   `core.autocrlf=true`** — injeta CR e fabrica divergência (foi assim que "o espelho Codex diverge no
   head" virou pendência ALTA e foi fechada por não-reprodução no mesmo dia); use
   `git -c core.autocrlf=false checkout <head> -- <caminhos>` ou `git show` do blob.


   **1-bis. INSPEÇÃO DE TERRENO ANTES DE TODA JUNTA — fail-closed (decisão do dono, 2026-08-24,
   `D-INSPETOR-TERRENO-JUNTA`).** Antes de a junta votar, nasce o agente `inspetor-de-terreno-da-junta`
   (nível menor, Opus declarado — §C7.6). Ele **não julga o mérito** — julga se o TABULEIRO está limpo: árvore sem mutação
   viva; **worktree próprio para cada jurado que muta** e **cluster Postgres descartável por jurado** (a base
   viva não é alvo de ninguém); insumos do briefing presentes (do ciclo 4 em diante, o parecer da
   auditoria da máquina do §C7.4 e, se ela achou a máquina defeituosa, o registro do conserto);
   afirmações da ata anterior marcadas "a re-verificar" e não herdadas como fato; inelegibilidade dos papéis
   conferida por nome; **fatia S0 executada** (espelho Codex consistente por `sync-agent-agents.mjs --check`);
   baseline honesto medido; **o objeto da junta é um SHA com check-runs CONCLUÍDOS**
   (`gh api repos/<owner>/<repo>/commits/<sha>/check-runs`) — CI **vermelho é insumo do voto**, mas
   **ausência de CI BLOQUEIA o start**, e `cancelled`/`queued` conta como ausente até concluir; e plano de
   perda de jurado declarado. **Sem o `LIBERADO` dele a junta não começa.** Por quê: três ciclos julgaram
   bem e falharam sempre no terreno — a contaminação entre jurados
   "encerrada" num ciclo voltou no seguinte, a fatia S0 faltou dois ciclos seguidos, e uma premissa falsa da
   ata anterior foi herdada como fato. E os PRs **#388 e #389 foram julgados com ZERO check-run no head**:
   o gatilho do CI era só `pull_request`, que exige `refs/pull/N/merge`, e PR de bloco conflita com a `main`
   (todo bloco apensa nos mesmos registros), logo não nascia run nenhum — a junta votava sobre um objeto que
   máquina nenhuma executou (`B-SAN3-B1`, 2026-09-21). O inspetor é para a junta o que o cluster descartável
   é para o jurado de banco: a condição de o voto significar algo.
2. O humano é **informado** (relatório + history de KPI por PR), **não consultado** por PR.
3. **Regra da dúvida:** qualquer dúvida → subagente pesquisador web (≥3 fontes) → registro PD em
   `docs/omega-pd.md` **antes** da decisão. Dúvida sem pesquisa = veto.
   > **Teto de 2 ciclos restabelecido (2026-10-04, `D-GOV-PROPORCIONAL`, §C7 item 8(2)):** a partir do ciclo 3, só defeito de produto grave bloqueia; o resto vira pendência e o bloco mergeia.

4. **Protocolo de dificuldade — SEM TETO DE CICLOS; AUDITORIA DA MÁQUINA NO CICLO 3 (decisão do dono,
   2026-09-27, `D-SEM-TETO-AUDITORIA-NO-3`).** **REVOGA o `D-TETO-DOIS-CICLOS`** (2026-08-29), que por sua vez
   já revogara o teto de 5. **Não há mais teto por contagem de ciclos.**
   - **Reprovação de junta NÃO para o bloco.** Abre-se o ciclo seguinte, com os papéis recompostos pelo
     §C7.4-bis (quem achou ≠ quem planeja ≠ quem desenvolve), identidade nova nas cadeiras que votaram, e o
     registro `omega/reprovacoes/R-<entrega>-<ciclo>.md` de sempre.
   - **EM TODA reprovação de junta, o modelo de TOPO audita e replaneja (decisão do dono, 2026-10-10 —
     `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`).** Antes do ciclo seguinte, uma identidade nova em modelo de topo
     (§C7.6) audita a reprovação — os achados são defeitos reais do produto ou artefatos do processo? — e
     escreve o plano detalhado de resolução; o resto do fluxo segue no nível menor. Quem achou não planeja
     (§C7.4-bis). Devolução de **crítico** não aciona o topo; só reprovação de **junta**. Nas palavras do dono:
     *"numa reprovação de junta, EM TODA REPOVAÇÃO, o falbe/astra entra audita, faz o plano com detalhes para
     resolver a reprovação e o resto segue o fluxo, isso é pra dificultar o segundo loop em diante"*.
   - **GATILHO NO CICLO 3 — auditoria da MÁQUINA, não do bloco.** Se o ciclo 3 também produzir achado
     `bloqueia`, **antes de abrir o ciclo 4** é OBRIGATÓRIA uma auditoria da **orquestração e da junta**, que
     responde **por execução**: (a) os achados são **defeitos reais do produto**, ou artefatos do processo
     (critério impossível de passar, premissa herdada como fato, amostra do próprio autor, guarda que
     reconhece forma em vez de enunciar propriedade)? (b) a **composição** cobre a competência que os achados
     exigem, e a **inelegibilidade** foi conferida por nome? (c) o **planejador** está usando dado podre?
     (d) o **mandato do orquestrador** foi conferido antes do voto? (e) o **terreno** foi limpo em cada
     ciclo, e o inspetor liberou cada junta? Conduz a auditoria uma identidade que **não votou, não planejou
     e não desenvolveu** no bloco. Conta o `bloqueia` que reprova o ciclo 3 — o `pre-existente` não reprova
     (§C7.1-ter(a)) nem abre ciclo 4 —, e a auditoria é a do ciclo 3: o parecer dela serve aos ciclos
     seguintes. O orquestrador a convoca. O parecer vai para `omega/reprovacoes/R-<entrega>-ciclo3-auditoria.md`,
     com o comando executado em cada pergunta e o veredito **máquina sã** ou **máquina defeituosa**; sem ele
     no briefing, o `inspetor-de-terreno-da-junta` não libera junta de ciclo 4 ou seguinte (§C7.1-bis).
   - **Depois da auditoria, CONTINUA-SE.** Ela é checagem de saúde da máquina, **não uma parada**: máquina sã
     → o ciclo 4 abre; máquina defeituosa → conserta-se a máquina primeiro, e então o ciclo 4 abre. Quem
     auditou não conserta (§C7.4-bis); o conserto fica registrado no mesmo arquivo do parecer, e sem esse
     registro o inspetor também não libera o ciclo 4.
   - **A razão do dono, nas palavras dele:** ***"se está encontrando erro está tudo certo."*** Achado é a
     junta funcionando. O que merece vigilância não é o bloco que reprova três vezes — é a possibilidade de a
     máquina estar **fabricando** achados, ou **deixando de ver** os reais.
   - **Risco assumido, declarado:** sem teto por contagem, um bloco que não converge pode consumir
     indefinidamente. A mitigação é o gatilho do ciclo 3, **melhor dirigido que uma contagem** — ele pergunta
     se a máquina está certa, não se o orçamento acabou. O orquestrador relata, a cada ciclo, se a classe de
     defeito **se repetiu sem informação nova**, que é o sinal de não-convergência.
   - A `agente-fabrica` continua criando especialistas por ciclo. As **paradas imediatas irredutíveis**
     (§C7.5) são independentes disto e continuam valendo integralmente.

4-bis. **SEPARAÇÃO DE PAPÉIS NA CORREÇÃO — quem acha NÃO conserta** (decisão do dono, 2026-08-17,
   `D-JUNTA-SEPARACAO-DE-PAPEIS`). Todo ciclo de reprovação distribui **três papéis em três agentes distintos**:
   **quem acha** reporta defeito + evidência executada + **motivo** (e *não* propõe correção); **quem planeja**
   escreve o plano a partir desse relatório; **quem desenvolve** implementa o plano (e não julga a validade do
   achado). A ata do ciclo registra **quem ocupou cada papel** — ata sem isso = ciclo inválido.
   **A cada reprovação**, antes de recompor a junta, responder por escrito na ata: (a) a **composição** cobre a
   competência que o achado exige? (b) **quem achou é quem consertou?** — se sim, o ciclo está contaminado e a
   correção volta para outro agente; (c) o **planejador está usando dado podre** (premissa não medida, versão
   errada do arquivo, afirmação herdada e não verificada)?
   **Por que:** na repaginação do painel de KPI, três rodadas adversariais acharam **quatro** instâncias da
   mesma classe de defeito e **as quatro nasceram em correções, nenhuma no código original** — quem conserta
   acabou de convencer a si mesmo de qual é o problema e escreve o conserto com a mesma confiança que produziu
   o erro. Releitura não pega; só execução por um agente que não escreveu a correção pega.
   **Atualização (2026-12-13, `D-QUEM-ACHA-CONSERTA`, item 19):** quem acha **PODE** consertar na hora, sob as 4
   condições do **item 19** (teste que fica vermelho sem o conserto, conferência de **outra casa**, escopo só nos
   arquivos do achado, mutação extra no grave). Fora dessas condições, este 4-bis segue inteiro.

5. **Paradas imediatas irredutíveis (lista encolhida):** { migration destrutiva; exposição de segredo; ação
   irreversível em produção sem junta unânime prévia }. (A antiga parada por "integração externa" saiu — vira
   decisão de junta + PD. Rodadas específicas podem somar uma parada temporária, ex.: falta de credencial/
   pagamento/domínio externo na trilha de infra — ver D-SAN-AUTONOMIA em `controle/decisoes.md`.)

6. **Modelo de cada papel — TOPO só no plano e em toda reprovação de junta; o resto no nível menor (decisão do
   dono, 2026-10-10 — `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`, que substitui a `D-FABLE-ASTRA-SO-DINHEIRO`;
   o planejador em Fable vem de 2026-08-11 — `D-PLANEJADOR-MODELO-FABLE`).** Nas palavras do dono: *"o modelo
   ("topo só no plano e em toda reprovação de junta; resto no nível menor") fica padrao para nosso projeto, pra
   agregados e nossos agentes internos"*.

   | Nível | Claude Code | Codex | Papéis |
   |---|---|---|---|
   | **Topo** | **Qwen 4 Max** pelo braço externo, desde 2026-11-28 (`D-DONO-2811-TOPO-QWEN4`); **o Fable fica guardado** — era o que valia até 2026-11-27 | GPT-6 Astra | o plano inicial do bloco; em TODA reprovação de junta, a auditoria e o plano de resolução (§C7.4) |
   | **Menor**, sempre DECLARADO no artefato | Opus | **GPT-6 Sol** desde 2026-12-04 (`D-DONO-0412-CODEX-GPT6-SOL`, item 13); era GPT-5.6 Sol até então (§C7.6-bis) | dev, crítico, inspetor, cadeiras da junta, fábrica e porteiro |

   **O TOPO RODA NO QWEN 4 MAX DESDE 2026-11-28 (decisão do dono, `D-DONO-2811-TOPO-QWEN4`).** Nas palavras do
   dono: *"economizar fable, trocar  por qwen4"*. O papel de topo deste item sai do **Fable** e vai para o
   **Qwen 4 Max** (braço `Q4`), pelo **braço externo**; cobre o plano de bloco novo, a emenda com decisão de
   desenho e a auditoria do topo depois de junta (item 10(5)). **O Fable fica guardado**, e nada do que valia
   antes foi apagado: a linha da tabela acima conserva o Fable com a data em que valia, e a escada do item 6-bis
   e o frontmatter `model: fable` do `planejador-mestre` continuam escritos como estavam. **Leituras do
   orquestrador, declaradas como tal (§A6), que o dono pode desfazer:** (1) **o cruzamento continua** — o plano
   do Q4 é criticado por outra casa (Claude Opus ou Codex), nunca pelo Qwen 3.8 nem pelo 4 Max; (2) **tela
   continua só no Claude**, em Opus (`D-DESIGN-SO-CLAUDE`); (3) **se o Qwen 4 faltar, o topo cai para o Opus,
   declarado**; (4) **o subagente `planejador-mestre` não é invocado**, porque o frontmatter dele fixa o Fable —
   o corpo dele serve de base ao mandato do Q4.

   **PREVALÊNCIA DESTA DECISÃO SOBRE O TEXTO ANTIGO (2026-11-28):** enquanto a `D-DONO-2811-TOPO-QWEN4`
   valer, **onde o item 6 e o item 6-bis mandam o topo, o `planejador-mestre`, o replanejamento do protocolo
   de dificuldade (§C7.4) ou a validação do código corrigido rodarem no Fable, vale o Qwen 4 Max** pelo braço
   externo, com as 4 leituras declaradas acima. Isto alcança **toda ordem destes dois itens que nomeia o Fable
   como modelo do topo**: o cabeçalho do item 6, que data o planejador em Fable de 2026-08-11
   (`D-PLANEJADOR-MODELO-FABLE`); o parágrafo "O `planejador-mestre` roda em **Fable por padrão** … o
   **Fable é OBRIGATÓRIO**, não preferência"; o 1º degrau da escada do 6-bis, "Fable disponível → roda em
   **Fable**"; a "volta ao **Fable** quando o limite renovar"; o frontmatter `model: fable` do
   `planejador-mestre` (o arquivo continua dizendo `fable`, porque trocar o `model:` tornaria a degradação
   permanente e invisível — o fallback é do invocador, e a leitura (4) já diz que o subagente não é
   invocado); e a linha "Modelo de topo (§C7.6) | **Fable**" do espelho Codex, cuja coluna Claude Code
   passa a ler **Qwen 4 Max** (a coluna Codex não muda).
   A escada do 6-bis passa a ler **Qwen 4 Max → (faltou) Opus, único substituto autorizado, e DECLARA →
   PARA**, que é a leitura (3). **Nenhum texto antigo foi apagado:** todos continuam escritos e voltam a
   valer inteiros, sem outra mudança, se o dono desfizer esta decisão. Onde o Fable aparece como **fato
   passado**, e não como ordem, nada muda: os gates que eram Fable até 2026-10-10 (`D-INSPETOR-TERRENO-JUNTA`,
   `D-PORTEIRO-POS-MERGE`), a rodada do `B-GOV-ELENCO` que bateu no limite do Fable e do Opus na mesma
   sessão, e o conteúdo obrigatório da nota de substituição ("por que o Fable faltou").

   **O TOPO SÓ EM PROBLEMA PONTUAL DE ALTA GRAVIDADE, O ESFORÇO PADRÃO MÉDIO E O QWEN COMO CASA PAR DO CLAUDE E DO
   CODEX (decisões do dono, 2026-11-28 à tarde — `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO` e
   `D-DONO-2811-QWEN-MESMO-NIVEL`).** Nas palavras do dono, em três mensagens:
   *"o Qwen fica no mesmo nivel do claude e codex"* (recebida antes das **15:01:39**);
   *"E ajuste o uso o esforço dos modelos, inclusive o seu, o framework, os modelos de topo, é só para problemas pontuais de alta gravidade."* (recebida entre **15:06:52** e **15:12:46**);
   e *"onde eu disse framework, entenda Fable."* (recebida entre **15:12:46** e **15:13:24**).
   As horas são as medidas no registro do orquestrador; as falas são literais, com os erros de digitação, e cada uma fica inteira, byte a byte, dentro das suas aspas.

   **Leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:** (1) **os modelos de TOPO — o
   Fable, o Qwen 4 Max e o GPT-6 Astra — só entram em problema pontual de ALTA GRAVIDADE:** perda de dado,
   vazamento entre organizações, permissão quebrada, dinheiro errado, ou a decisão de desenho que trava um conserto
   desses. **Plano e emenda de rotina vão ao NÍVEL MENOR**, com crítica de outra casa; (2) **o esforço padrão de todo
   braço é o MÉDIO**, que é o piso do lançador, e **o alto só entra em problema grave, declarado** no lançamento e no
   registro — nunca por hábito; (3) **os subagentes rodam em esforço médio e em menor número** (no Claude Code, os
   subagentes e os fluxos; no Codex, os subagentes que o braço invoca), e fluxo com várias lentes só quando o risco
   pede; (4) **o Qwen é uma casa inteira, par do Claude e do Codex** — no cruzamento "um faz, o outro verifica"
   (item 11) ele verifica os dois e é verificado por eles, em todo papel que ocupam (plano, crítica, dev,
   pré-revisão, conferência, cadeira, inspetor e porteiro); no nível, **o Qwen 4 Max é o topo** e **o Qwen 3.8 Max é
   o nível menor**, como o Opus e o Sol.

   **PREVALÊNCIA DESTAS DUAS DECISÕES SOBRE O TEXTO ANTIGO (2026-11-28):** enquanto elas valerem, **onde o
   cabeçalho deste item manda o TOPO rodar "só no plano e em toda reprovação de junta"
   (`D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`), vale o topo SÓ em problema pontual de alta gravidade**; e **onde a
   `D-DONO-2811-TOPO-QWEN4` (a decisão das 08:07 de 28/11) e o parágrafo de prevalência acima mandam o Qwen 4 Max
   cobrir "o plano de bloco novo, a emenda com decisão de desenho e a auditoria do topo depois de junta", vale que
   ele É o modelo do topo, mas só entra nesses papéis quando o problema é pontual e de alta gravidade.** O que muda
   é **QUANDO** o topo entra, nunca **QUEM** é: o topo continua no Qwen 4 Max, e a escada do item 6-bis continua
   valendo. Continuam valendo também, sem mudança: o cruzamento do item 11, o design só no Claude, o Gemini nunca
   revisor único, e a regra de 22/11 (`D-DONO-2211-J2S-CADEIRAS-CLAUDE`, as cadeiras da junta no Claude) —
   **leitura do orquestrador, declarada:** a frase "o Qwen fica no mesmo nível" não muda a regra das cadeiras, que é
   do dono e continua até ele dizer outra coisa. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos
   e voltam a valer inteiros, sem outra mudança, se o dono desfizer estas decisões.

   **A ESCADA DE MODELOS E DE ESFORÇO (decisão do dono, 2026-11-28, recebida depois das 16:21:12 —
   `D-DONO-2811-ESCADA-MODELOS-ESFORCO`).** Nas palavras do dono (fala literal, com os erros de digitação): *"Você só vai usar o Qwen4 max em demanda pontuais e de extrema gravidade semelhante e na mesma categoria do fable, o uso normal eh o 3.8 medium, com um pouco mais de demanda usa o 3.8 max, ainda mais demanda aciona o 4 medium e depois o 4 max. documente isso, o codex e o claude vao fucionar assim tambem"*. A hora é a medida no registro do orquestrador. **Leitura do orquestrador, declarada como tal (§A6), que o dono pode desfazer — não faz parte da fala literal do dono:** **sobe-se um degrau SÓ quando o de baixo não basta, e a subida se DECLARA** no lançamento e no registro; quem roda num degrau **não sobe sozinho** — se a tarefa pedir mais, grava e para.

   | Degrau | Qwen | Codex | Claude |
   |---|---|---|---|
   | **1. uso normal** | Qwen 3.8, esforço médio | Sol, esforço médio | Opus, esforço médio |
   | **2. um pouco mais de demanda** | Qwen 3.8, esforço máximo | Sol, esforço máximo | Opus, esforço máximo |
   | **3. ainda mais demanda** | Qwen 4, esforço médio | Astra, esforço médio | Fable, esforço médio |
   | **4. extrema gravidade, pontual** | Qwen 4, esforço máximo | Astra, esforço máximo | Fable, esforço máximo |

   **Leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:** (1) **"max" é o ESFORÇO**, não
   o modelo — os dois Qwen se chamam Max, e a fala alterna modelo e esforço (medium e max em cada um dos dois); é o
   maior nível que o modelo e o lançador aceitam. **Hoje o lançador aceita até `high`**, e o Qwen 3.8 documenta
   `xhigh` como o máximo dele: **aceitar o `xhigh` é um ajuste técnico do lançador, a fazer**; (2) **as colunas do
   Codex e do Claude são o mapeamento que o dono mandou** (*"o codex e o claude vao fucionar assim tambem"*), com o
   **Astra** no lugar do Qwen 4 e o **Fable** no topo do Claude; (3) **os degraus 3 e 4 são os "modelos de topo"**
   da decisão das 15:10 (`D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`), e o **degrau 4 é a "extrema gravidade"**
   dela — perda de dado, vazamento entre organizações, permissão quebrada, dinheiro errado.

   **ESTA DECISÃO REFINA A `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO` E RESOLVE O CARTÃO `qwen-modelo`.** Ela **não revoga nada** da
   `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`: dá a **ordem de subida** que ela não detalhava, com o **nível
   menor em esforço médio como degrau 1** e o **topo nos degraus 3 e 4**. E **resolve o cartão `qwen-modelo`** — o
   **"qwen4" clicado às 15:15:42 de 28/11 NÃO é o padrão**: o padrão é o degrau 1, e o Qwen 4 entra **só pelos
   degraus 3 e 4, na ordem**, o que confirma com a ordem escrita a `D-DONO-2711-QWEN-38-PADRAO` (*"o 4 max so para
   tarefas extremas, usar o 3.8 max no geral"*). **A escada de FALLBACK do item 6-bis é outra coisa e continua
   inteira** — esta é a escada de **subida por demanda**. O que já estava rodando termina como foi lançado,
   declarado. **Nenhum texto antigo foi apagado** (§A2): se o dono desfizer esta decisão, o parágrafo acima volta a
   valer inteiro, sem outra mudança.

   **Gemini, pelo Antigravity** (declaração do dono, 2026-10-13, `D-GEMINI-PRO-NIVEL-CODEX`; e decisão do dono,
   2026-10-14, `D-GEMINI-SEGUNDO-REVISOR`): o **Gemini Pro** equivale ao nível menor e entra pela assinatura ou, desde 2026-10-17, pela **API paga com
   teto em dólar por tarefa autorizado pelo dono** (`D-GEMINI-PRO-API-TETO`). **Leitura do orquestrador, declarada (§A6):** o **Gemini Flash** fica abaixo do nível menor e não
   ocupa cadeira, inspetor, porteiro nem dev de bloco de risco. Como revisor de PR, o Gemini entra **só como segundo
   revisor**, e o achado dele é conferido antes de valer; e não faz design (`D-DESIGN-SO-CLAUDE`).

   **As IAs externas vêm primeiro (decisão do dono, 2026-10-17, `D-IAS-EXTERNAS-PRIMEIRO`).** Nas palavras do dono:
   *"enquanto tiver limites de uso de outras ias, use-as como primeira opção, vc entra para acelerar, cobrir uma que usou
   todo limite, ajudar para acelerar o desenvolvimento. se so uma tarefa se fazer necessaria, use outra ia com limite ok,
   se todas ias estao ocupada e falta uma tarefa fazer num bloco, vc faz"*. Ao distribuir uma tarefa (dev, cadeira,
   inspetor, redator, revisor), o orquestrador escolhe primeiro uma IA externa com limite (Codex, Gemini Pro pela API
   com teto por tarefa, Argon); o Claude da sessão "pode até ajudar": entra para acelerar o desenvolvimento, para cobrir
   uma IA que usou todo o limite, ou para fazer a tarefa que falta num bloco quando todas as externas estão ocupadas. Valem acima disto: design só Claude, Gemini nunca revisor único, topo no
   plano e em toda reprovação, e todo braço externo com vigia que acorde a sessão quando ele para.

   **O Claude coda 40% (decisão do dono, 2026-11-13, `D-CLAUDE-CODA-40`).** Nas palavras do dono: *"vc deve codar tbm.
   40 - 50% das tarefas, deve ser feita por vc, refaca o plano"*; depois, *"usar a api claude e deepseek, corda e cobri(vc),
   entendido?"*; e, fixando a proporção, *"coloque os codex no plano, seus limites de uso agora eh 40% do codigo vc tem
   que fazer. o resto seus bracos"*.
   - O Claude da sessão faz cerca de **40% do código** (dev e conserto), por subagente ou por conta própria, e **cobre
     na hora** o braço que cair, travar ou ficar sem saldo.
   - Os outros 60% vão para os braços: as contas Codex, o DeepSeek e a API Claude. Cada conta faz uma tarefa por vez.
   - Isto atualiza o parágrafo anterior, onde o Claude da sessão só "pode até ajudar". Continuam valendo:
     - design só Claude;
     - Gemini nunca é revisor único;
     - topo no plano e em toda reprovação;
     - o cruzamento do item 11;
     - todo braço externo com vigia;
     - o teto de cada braço, que é do dono.
   - **Leitura do orquestrador, declarada (§A6):** a conta se faz por dia, nas tarefas de código lançadas (dev e conserto).

   O `inspetor-de-terreno-da-junta` e o `porteiro-pos-merge` têm `model: opus` fixado no frontmatter (de
   2026-08-24 e 2026-08-12 até 2026-10-10 eram Fable — `D-INSPETOR-TERRENO-JUNTA`, `D-PORTEIRO-POS-MERGE`).
   Cadeiras, dev, crítico e fábrica rodam no modelo passado na invocação: o nível menor, declarado.

   O `planejador-mestre` roda em **Fable por padrão**. E, quando houve **correção de código e o fluxo volta
   para ele** — o replanejamento do protocolo de dificuldade (§C7.4) e a **validação do código corrigido** —
   o **Fable é OBRIGATÓRIO**, não preferência: é o passo em que um plano fraco reintroduz o defeito que a
   junta acabou de pegar, e este bloco já viu isso acontecer (o plano do PR-04a citava o precedente do
   Tariff para contrariá-lo, e só a junta pegou). Fixado no frontmatter `model:` de
   `.claude/agents/planejador-mestre.md` (e no espelho `.agents/agents/`), para valer **independente do
   modelo da sessão**; quem invoca não precisa lembrar. Chamada de `Agent`/`Workflow` que passe `model`
   diferente para esse papel **contraria o contrato** — a única exceção é indisponibilidade do modelo, que
   vira nota no registro da junta.

6-bis. **ESGOTADO O FABLE, CAI PARA O OPUS. ESGOTADO O OPUS, PARA (decisão do dono, 2026-09-07, ampliada em
   2026-09-08 — `D-FALLBACK-MODELO-FABLE-OPUS`).** O `planejador-mestre` — o papel de topo (§C7.6) — tem
   `model: fable` fixado no frontmatter. O Fable tem limite de uso, e ele acaba no meio de rodadas longas.
   Os gates (inspetor, porteiro) e as cadeiras rodam no nível menor desde 2026-10-10 (§C7.6); para eles a
   escada abaixo começa no segundo degrau: **Opus esgotado → PARA**.

   **A escada é de dois degraus, e o terceiro é uma parada.**

   | Estado | O que fazer |
   |---|---|
   | Fable disponível | roda em **Fable** (o frontmatter) |
   | Fable esgotado | roda em **Opus** — único substituto autorizado — **e DECLARA** |
   | Opus esgotado | **PARA.** Não se desce mais um degrau |

   **Nunca** Sonnet, nunca Haiku, nunca "o modelo da sessão". **Gate degradado é pior que gate ausente**: a
   ausência seria visível; a degradação não — um parecer de porteiro, inspetor ou assento sai com a mesma cara
   de autoridade independentemente do modelo que o produziu. Por isso o fallback é para **um** modelo nomeado,
   e por isso ele **termina numa parada** em vez de continuar descendo.

   **A parada por esgotamento do Opus é da família do §C7.5** (paradas imediatas irredutíveis): o trabalho em
   voo é **registrado onde está** (evidência P1, votos parciais, head medido) e o dono é avisado. Não se
   improvisa modelo, não se pula o gate, não se declara verde por falta de quem meça. Por quê: em 2026-09-08 a
   rodada do `B-GOV-ELENCO` bateu **no limite do Fable e no do Opus na mesma sessão** — a política tinha um
   degrau só, e a saída silenciosa teria sido justamente a que ela proíbe.

   **A substituição é DECLARADA, nunca silenciosa.** Quem invoca registra, no artefato daquele papel e na ata:
   **qual papel · qual modelo rodou · por que o Fable faltou**. Isto **estende** a cláusula do item 6, dando à
   nota **conteúdo obrigatório** e **destino nomeado**.

   **O frontmatter do planejador continua dizendo `fable`.** O fallback é do **invocador**, não do arquivo: trocar o `model:`
   tornaria a degradação **permanente e invisível** para a próxima sessão — exatamente o que o
   `D-PLANEJADOR-MODELO-FABLE` existe para impedir. Quem caiu para Opus **volta ao Fable quando o limite
   renovar**.

   **Espelho Codex — o mapeamento, agora nomeado (decisão do dono, 2026-09-08).** O roster da conta OpenAI é
   **GPT-6 Astra · GPT-5.6 Sol · GPT-5.6 Terra · GPT-5.6 Luna · GPT-5.5**, em ordem decrescente de capacidade.

   | Papel de contrato | Claude Code | Codex |
   |---|---|---|
   | Modelo de topo (§C7.6) | **Fable** | **GPT-6 Astra** — *equivalência declarada pelo dono* |
   | Nível menor (§C7.6) e degrau único de fallback do topo | **Opus** | **GPT-6 Sol** desde 2026-12-04 — *declarado pelo dono* (`D-DONO-0412-CODEX-GPT6-SOL`, item 13); até então **GPT-5.6 Sol** — *derivado da ordem do roster, não declarado nominalmente* |
   | Abaixo disso | **PARA** | **PARA** |

   A linha do Astra é **fato dito pelo dono**; a do Sol é **derivada** de ele ser o degrau imediatamente
   abaixo no roster. A distinção fica escrita porque a segunda se corrige numa linha se estiver errada, e
   porque um contrato de execução não pode apresentar derivação como declaração (§A6). `Terra`, `Luna` e
   `GPT-5.5` **não são fallback de gate em hipótese alguma** — para eles vale a parada.


7. **Protocolo de junta resiliente (decisão do dono, 2026-08-29 — `D-JUNTA-RESILIENTE`; P7 por decisão do dono,
   2026-10-01 — `D-PAUSA-GRAVA-E-PARA`; P8 por decisão do dono, 2026-10-20 — `D-ORQ-QUEDA-DA-SESSAO`; P5 e P8(c)
   emendadas por decisão do dono, 2026-11-10 — `D-JUNTA-PARALELA-1011` e `D-AGENTES-ATE-O-LIMITE-1011`) — P1–P8, inline.**
   Toda junta, inspeção de terreno e porteiro seguem as oito normas abaixo; a **P7** e a **P8** alcançam, além deles, **todo
   agente vivo** — dev, planejador, fábrica — e o orquestrador. Origem medida de P1–P6: **14 quedas de
   agente em ~28 disparos (~50%)** numa única sessão, todas `server_error` de streaming — postmortem em
   `omega/POSTMORTEM-QUEDAS-2026-08-29.md`; narrativa completa e "por quês" longos em
   `agent-orchestration/omega/juntas/PROTOCOLO-JUNTA-RESILIENTE.md` (a fonte; em divergência, ela vale).
   O protocolo muda **como o trabalho sobrevive à morte de quem o fez** (P1–P6) **e à pausa ordenada pelo
   dono** (P7, que não é morte) **e à queda da sessão do orquestrador** (P8) — quóruns, vetos, identidade nova e separação de papéis (§C7.4-bis) ficam
   intactos.

   - **P1 — Evidência incremental.** Após **CADA item medido**, apensar a
     `agent-orchestration/omega/juntas/votos/<JUNTA>/<cadeira>-evidencia.md` três linhas: **comando
     executado → saída resumida → veredito parcial do item**. Nunca só no fim. *Caso:* trabalho ~90%
     feito virou 100% perdido — um inspetor morreu na limpeza com a inspeção pronta; com o arquivo, a
     morte custa só a cauda não medida.
   - **P2 — Voto-arquivo-primeiro.** O voto (`<cadeira>-voto.json`, mesmo diretório) é escrito **ANTES**
     da mensagem final; a mensagem final é **1 linha** apontando o arquivo. Vale para pareceres de
     inspetor e porteiro (`.md`). *Caso:* três jurados morreram streamando o voto — sob P2, essas mortes
     teriam custado zero. **Emenda voto-esqueleto (J-SAN2-2; medida: 5 quedas no MESMO ponto, a
     transição medir→gravar):** o artefato de saída **nasce como esqueleto** com os itens `EM APURAÇÃO`
     e cada item é gravado **ao ser medido**; item grande também se fatia (item de 6 sub-chaves: a queda
     custou 1/6, não 6/6) — **a granularidade do registro acompanha a da medição**: onde medir tem N
     passos, gravar tem N passos.
   - **P3 — Perda de jurado (emenda à R2).** Voto perdido não conta; o sucessor tem identidade nova — e:
     *"**Nada conta sem re-execução própria** — mas evidência **registrada em arquivo** pelo caído (P1) é
     **roteiro de re-execução barata**: o sucessor re-roda cada comando registrado e compara a saída, e
     só então mede a cauda que faltou. **Conclusão sem comando registrado continua sendo não-insumo**,
     inclusive parcial favorável."* *Caso:* a R2 nasceu da contaminação por afirmação herdada (ciclo 4 do
     financeiro) — isso fica; re-rodar comando escrito custa segundos e É verificação própria.
   - **P4 — Mandato ≤3 itens · medir ≠ julgar.** Cadeira com mais de 3 itens vira **duas cadeiras**;
     medição pesada separa **medir** (uma fatia; só números, com N e forma) de **julgar** (outra fatia) —
     o padrão 4a/4b; logs e saídas longas só no arquivo de evidência, nunca na mensagem final. *Caso
     (lição corrigida):* mandato longo não mata — 4 agentes morreram na mensagem 1; morte ≈ exposição ×
     taxa da janela. Mandato curto reduz exposição E custo da perda.
   - **P5 — Disparo em paralelo, salvo dependência; pausa na janela instável (emenda por decisão do dono,
     2026-11-10 — `D-JUNTA-PARALELA-1011`).** Nas palavras do dono: *"a junta pode fazer ao mesmo tempo, salvo se uma
     for dependente da outra"*. As cadeiras de uma junta são disparadas **todas ao mesmo tempo**; só espera a que
     depende do resultado de outra. Deixa de valer o texto anterior ("máximo 2 jurados em paralelo; o terceiro só
     quando um concluir"). **Leitura do redator (`gov-1011-cl`), declarada (§A6):** "dependente" é o que o contrato já
     põe em sequência: a junta só começa depois do `LIBERADO` do inspetor (§C7.1-bis); a fatia que julga espera a fatia
     que mede (P4, padrão 4a/4b); o suplente nasce depois da queda que ele cobre (P3). O disparo em paralelo continua
     sujeito ao orçamento da máquina (P8(c)). **Continua, porque o dono não a revogou:** **2 quedas em <30 min → pausa
     de ~15 min** antes de qualquer redisparo, registrada no arquivo de quedas. *Caso:* as quedas agrupam no tempo;
     redisparar dentro da janela ruim multiplicou as perdas. **Risco assumido, declarado:** mais cadeiras ao mesmo
     tempo expõem mais streams à mesma janela ruim; o que limita o custo de cada queda é P1/P2 (evidência e voto
     gravados item a item), e a série do P6 mostra se a taxa de queda subiu.
   - **P6 — Registro padronizado de quedas.** Toda queda = 1 linha em `votos/<JUNTA>/00-quedas.md`,
     colunas fixas: `agente | modelo (pin/herdado) | mandato (nº itens) | fase da morte | erro | custo do
     redo`. *Caso:* a hipótese "pinar modelo reduz queda" (1/5 × ~13/23 no postmortem) tem n pequeno
     demais — só a série decide; sem ela, cada sessão redescobre o problema.
   - **P7 — Pausa ordenada: grava o estado e para sozinho (decisão do dono, 2026-10-01 —
     `D-PAUSA-GRAVA-E-PARA`).** Ordem de pausa do dono ("pause tudo", "não use mais tokens") **não é
     morte**: é um corte limpo. Também **não é parada** (§C7.5, §C7.6-bis), que nasce de regra e devolve a
     decisão ao dono: a pausa nasce da ordem do dono e se retoma. O orquestrador a **repassa a cada agente vivo**
     (`SendMessage`, 1 linha: `PAUSA`); cada agente **termina o comando em curso, grava uma seção
     `## PAUSA <hora UTC>`** no seu arquivo de evidência (o `<cadeira>-evidencia.md` do P1; quem não tem um —
     dev, planejador, fábrica — usa o arquivo de saída que o seu mandato nomeia, e o orquestrador nomeia um no
     disparo se o mandato não o fizer) — head medido, o que está feito (comando e saída), o que falta, o
     **próximo comando** exato, arquivos meio-escritos nomeados — e **para sozinho**, com a mensagem final de
     1 linha apontando o arquivo (P2). Não inicia item novo. O orquestrador dá o tempo de gravar (ordem de
     minutos), só então para quem não respondeu, para os vigias, registra o roteiro de retomada numa seção
     `## PAUSA <hora UTC>` de `agent-orchestration/docs/status-geral.md` (lido antes de cada bloco, §A4) e
     encerra o turno em 1 linha. **Jobs locais sem modelo** (rodada de mutação, CI, cluster descartável) **não
     são alvo** de uma pausa de tokens — o orquestrador declara quais ficam vivos. **Retomada:** a mesma
     identidade nasce do mesmo mandato e usa a seção `## PAUSA` como roteiro
     (P3: re-executa o que está registrado, mede a cauda; arquivo meio-escrito se **mede** antes de se confiar).
     A ordem **autoriza o gasto mínimo de gravar** — custa um comando e economiza o redo. *Caso:* em 01/10 o
     dono mandou pausar com o limite perto do teto e o orquestrador **matou** o Dev-T4 no meio de uma conversão
     LF→CRLF de um arquivo de teste — parcial possivelmente inconsistente e ~20–40 min de redo; com P7 o corte
     teria sido limpo. P7 **não substitui** P1/P2: quando a pausa não chega (429, queda), é a evidência
     incremental que salva.

   - **P8 — Queda da sessão do orquestrador: registro de agentes vivos, retomada mecânica e orçamento de memória
     (decisão do dono, 2026-10-20 — `D-ORQ-QUEDA-DA-SESSAO`).** Nas palavras do dono, depois de ter de reiniciar o
     VS Code: *"Claude, você bugou. Eu tive que reiniciar VS Code. Faça o seguinte, verifique o que ficou de pe, start
     novamente o que caiu, documente e implemente o conserto na orquestração e espalhe a noticia"*.
     **(a) Registro de agentes vivos.** Todo agente que o orquestrador lança entra, no mesmo passo, num registro
     fora do repositório (`agentes-vivos.tsv`, junto das ferramentas do orquestrador) com id para retomada, papel,
     executor, worktree, arquivo de saída e hora; ao concluir, a linha vira `concluido`. Subagente se retoma pelo
     **id** (com o contexto dele); braço externo, pelo arquivo de status.
     **(b) Retomada mecânica.** Depois de qualquer queda da sessão do orquestrador (IDE reiniciada, PC reiniciado,
     limite de sessão), o primeiro comando é o roteiro de retomada (`retomada.sh`), que lê o registro e mede, de uma
     vez, memória, disco, Docker, saída e worktree de cada agente não concluído, processos externos e vigias. Cada
     agente vivo é retomado pelo id e **mede o parcial antes de seguir** (P3/P7). Vigia, auditor e guarda de uma
     sessão anterior são **órfãos** (ninguém os escuta): mata-se e relança-se na sessão nova. **Antes de qualquer outra coisa, a retomada liga o painel do ERP e os medidores de limite das IAs:** o painel fica sempre aberto enquanto houver trabalho e a aquisição de limites é a cada **60 s** (decisão do dono, 2026-11-18, `D-DONO-1811-PAINEL-OBRIGATORIO-60S`).
     **(c) Orçamento da máquina: até o limite, com a saúde vigiada (emenda por decisão do dono, 2026-11-10 —
     `D-AGENTES-ATE-O-LIMITE-1011`).** Nas palavras do dono: *"agentes ate o limite da maquina, pode arrocrar, se o pc
     aguentar 50 processos simutaneos, pode rodar. monitore a saude do sistema."* Não há mais teto fixo de agentes:
     deixa de valer o "no máximo 3 subagentes Claude ao mesmo tempo", e o limite passa a ser a **saúde da máquina**,
     medida pelos sinais abaixo. Caiu também o teto fixo de 2 trabalhos no Docker, por fala do dono do mesmo dia (21:24
     SP), em resposta a "porque limite de 2 trabalhos?": *"a regra agora é enquanto o sistema suportar pode incluir mais
     trabalho"* (fala ainda sem ID em `controle/decisoes.md`). Com isto se resolve o conflito que o registro de
     `D-ORQ-AGENTES-ATE-O-PC-AGUENTAR-0911` deixou aberto com este item (*"vc pode usar agentes ate o quanto a maquina
     suportar"*, 2026-11-09). **Continuam, porque o dono não as revogou:** só se lança agente novo com **memória de
     commit livre ≥ 4 GB**; e o guarda de memória, abaixo de 1,5 GB livres, **solta o cache de página da VM do Docker**
     (não destrutivo) antes de alertar. **Os sinais de saúde já existem** nas ferramentas do orquestrador, fora do
     repositório: (i) o **semáforo `recursos.status`** do monitor de recursos (`monitor-recursos.ps1`), em VERDE,
     AMARELO ou VERMELHO pela RAM livre, pela memória de commit em uso e pelo disco livre; (ii) o **guarda do Docker**
     (`monitor-docker-3.sh`, o mesmo guarda de memória que solta o cache), que acusa o Docker que não responde, o
     contêiner morto por memória (saída 137) e a memória de commit crítica; (iii) a **contagem de processos zumbis do kernel**
     (`conta-zumbis.ps1`), porque a memória que eles prendem não aparece em processo nenhum e só volta com o reinício
     da máquina, que exige autorização expressa do dono. **Leitura do redator (`gov-1011-cl`), declarada (§A6):** os
     "50 processos" são **ilustração** do limite, não um número: nem teto, nem meta. "Pode arrochar" autoriza
     trabalhar perto do limite, com o piso de 4 GB como mínimo absoluto. "Monitore a saúde do sistema" obriga o
     orquestrador a manter os três sinais vivos enquanto houver agente lançado (vigia de sessão anterior é órfão e se
     relança, P8(b)). Cores e limiares são das ferramentas e se ajustam sem PR; o contrato fixa só o piso e a reação a
     sinal ruim (semáforo VERMELHO, alerta do guarda do Docker, zumbis subindo sem parar): nada novo entra até o sinal
     voltar e, se for preciso aliviar, o orquestrador pausa o mais novo pela P7, nunca o mata no meio. **Risco
     assumido, declarado:** sem teto por contagem, a queda de 20/10 pode voltar; a mitigação são os sinais e o piso, e,
     se ela vier, P1/P2 e P8(a)(b) fazem a retomada sem perda, como no caso abaixo.
     *Caso:* em 20/10, às 01:16, o Windows registrou "memória virtual insuficiente" (VM do Docker 7,4 GB + VS Code
     2,2 GB, com 6 agentes em paralelo) e o VS Code travou; o orquestrador reconstruiu à mão quem estava vivo, e o
     guarda de memória da sessão anterior ficou órfão. Os 4 agentes interrompidos foram retomados pelo id sem perda,
     graças a P1/P2.

     **Atualização vigente (PP-CONTRATO-DOCKER-4):** a decisão D-DONO-3012-DOCKER-TESTE-LOCAL, de 30/12, substitui o teto de quatro de 13/12: o teto é de **2 trabalhos Docker simultâneos**, só para testar consertos em bancos descartáveis, com memória livre acima de **4 GB**. O piso de disco livre de **10 GB** continua sendo uma condição adicional de saúde. Produção, cópia do legado e Traccar não estão autorizados por essa decisão. Tetos de agentes seguem decisões posteriores e o mandato vigente. Mandato que proíba contêiner continua proibindo seu uso.

   **Modelo de mandato (colar no disparo de cada cadeira — verbatim da fonte):**
   ```
   Após CADA item: apense a <cadeira>-evidencia.md → comando · saída resumida · veredito parcial.  [P1]
   Antes da mensagem final: escreva <cadeira>-voto.json. Mensagem final = 1 linha apontando o arquivo.  [P2]
   Máximo 3 itens; logs longos só no arquivo de evidência.  [P4]
   Se você substituir um caído: re-execute cada comando do <cadeira>-evidencia.md dele e compare, depois
   meça a cauda. Conclusão sem comando registrado NÃO é insumo.  [P3]
   Se receber PAUSA: termine o comando em curso, grave `## PAUSA <hora UTC>` em <cadeira>-evidencia.md
   (head · feito · falta · próximo comando · arquivos meio-escritos) e pare sozinho com 1 linha apontando
   o arquivo. Não inicie item novo.  [P7]
   ```
   **Do orquestrador (não do agente):** dispara as cadeiras em paralelo, salvo a que depende de outra, e aplica a pausa
   de janela instável (P5); só lança agente com o piso de memória e mantém vivos os sinais de saúde da máquina (P8(c));
   commita evidência e voto após cada conclusão (agente não commita); preenche `00-quedas.md` no momento
   da perda (P6); na ata, consigna quedas, custo real de redo e o que o suplente re-executou vs mediu de
   novo; **sob ordem de pausa, repassa `PAUSA` a cada agente vivo, dá o tempo de gravar, para os vigias e
   registra o roteiro de retomada antes de encerrar (P7)**.

---

8. **GOVERNANÇA PROPORCIONAL — junta só onde o risco pede, teto de 2 ciclos, menos burocracia, Traccar depois de sanar
   o que está em andamento e KPI congelado (decisão do dono, 2026-10-04 — `D-GOV-PROPORCIONAL`).** Nas palavras do dono, depois de mais de um
   mês com cada bloco levando cerca de uma semana de ciclos de junta: *"me diz como saio desse buraco… preciso sair desse
   loop e continuar fazendo meu sistema, quero implantar o traccar"*; e, sobre a proposta, *"aprovo 1, 2, 3 e 4 kpi
   congelado também"*. **Onde este item divergir de §C1 (feature atualiza KPI), §C2 (itens 5, 6 e 8), §C3, §C4
   (KPI em todo PR), §C7.1, §C7.1-ter(b), §C7.1-bis, §C7.4, §C7.4-bis, §8 (itens 4 e 7), §10 (DoD) e da
   `D-MANDATO-FORMA`, vale este item** — inclusive onde esses trechos mandam todo PR passar por junta ou atualizar `Kpis/*`. As paradas irredutíveis (§C7.5), a separação de papéis
   (§C7.4-bis: quem acha ≠ quem planeja ≠ quem desenvolve) e P1–P8 continuam valendo onde houver junta.

   - **(1) Junta proporcional ao risco.** Junta completa — inspetor de terreno, 3 cadeiras, **unanimidade** — só
     quando o bloco mexe em **dinheiro, segurança, permissão ou perda de dado**. Todo o resto (telas e textos sem
     regra de negócio nova, documentação, registro, KPI, governança, ferramentas de processo) mergeia com **um
     revisor independente** (quem não escreveu nem planejou) **e CI verde**, sem inspetor, sem ata de junta. Esse revisor não é o Gemini: ele entra só como segundo revisor (`D-GEMINI-SEGUNDO-REVISOR`, 2026-10-14).
   - **(2) Teto de 2 ciclos.** Nos ciclos 1 e 2 a junta funciona como hoje. **A partir do ciclo 3, só bloqueia
     defeito de produto grave**: perde dado, vaza dado entre organizações, quebra permissão ou erra dinheiro. Todo
     outro achado — inclusive de processo, registro, mandato, KPI, forma de teste — vira **pendência com dono** e o
     bloco **mergeia**. A auditoria obrigatória da máquina no ciclo 3 (`D-SEM-TETO-AUDITORIA-NO-3`) deixa de ser
     obrigatória.
   - **(3) Menos burocracia.** Mandato forma A com pré-voo **só para inspetor e cadeiras de junta**; planejador,
     dev, fábrica, revisor e porteiro nascem de prompt simples com as referências explícitas. **Registro** em um PR
     semanal (ou no próprio PR do bloco), sem porteiro. **Porteiro** só depois de merge de **produto**. O
     `B-GOV-MANDATO` (PR #393) fica **congelado**: o verificador de mandato não recebe novos ciclos; o que já
     está no ramo segue pela regra (1) (governança = um revisor + CI) ou é estacionado.
   - **(4) Traccar depois de sanar o que está em andamento.** Ajuste do dono no mesmo dia: *"sanar tudo antes de
     começar o traccar"*, e, perguntado o alcance, *"o que está em andamento"*. A trilha do Traccar abre quando os PRs
     em voo em 2026-10-04 estiverem resolvidos (`#400`, `#401`, `#405`, `#389`, `#388` mergeados ou decididos; `#393`
     decidido pela regra (3)), o registro em dia e o disco limpo — **sem esperar** os demais bloqueantes do gate
     (`PLANO_SAN3`), que correm em paralelo. Todo bloco de ingestão do Traccar tem **junta completa de segurança** — a decisão de desenho
     `D-TRACCAR-HTTP-PRIVADO-AWS` e as regras do dono para o Traccar continuam valendo (nunca `tenant_id` do payload
     como contexto confiável; dispositivo não mapeado em quarentena; vínculo ambíguo falha fechado; token nunca em
     código, log, query string, frontend ou payload público, comparado em tempo constante; nenhuma porta pública
     sem decisão, threat model e junta; nunca os servidores públicos de demonstração em produção). **Pré-requisito
     de ingestão em produção:** o `B-SAN3-05` (papel de runtime sem bypass de RLS) mergeado.
   - **(5) KPI congelado.** Até segunda ordem do dono, **PR nenhum atualiza `Kpis/*`** (revoga, enquanto vigorar,
     a `D-KPI-PER-PR` do §C3); o painel fica no último snapshot publicado e a consolidação é por **marco**, num PR
     próprio, quando o dono pedir. A junta não cobra KPI.

     **O loop de KPI** (decisão do dono, 2026-10-15, `D-KPI-LOOP-GEMINI`: *"siga esse loop"*) é a consolidação por
     marco **uma vez por dia, ou quando o dono pedir**, num PR próprio:
     1. o Gemini lê o que entrou na `main` desde a última entrada do histórico e **propõe** só a descrição de cada
        entrega, em linguagem de dono (não edita nada);
     2. o orquestrador confere a proposta e grava cada entrada com `scripts/kpi-history-append.mjs` (PR, merge, data,
        head, rodada de CI e números vêm por comando; ninguém digita referência) e atualiza o `kpis-latest.json`
        só com fato conferido;
     3. **etapa fixa antes do merge:** `scripts/kpi-check-refs.mjs` confere todo commit, rodada de CI e PR
        acrescentado, e os testes do painel (`tests/kpi-*.test.ts`) passam;
     4. um revisor independente e CI verde, e o merge.

     O Gemini não edita o painel: no 1º teste (#435) a proposta dele acertou os números, mas a edição trouxe
     referências e textos inventados.

     **O loop não se esquece (decisão do dono, 2026-10-17, `D-KPI-LOOP-NAO-ESQUECER`: *"rode o loop do gemini para os
     kpis, nao esquecer... documente e difunda"*).** Em 15 e 16/10 o loop não rodou e o painel ficou no marco de 14/10.
     O mecanismo é **leitura do orquestrador, declarada** (o dono pediu "não esquecer" e "documente e difunda"):
     **toda sessão do orquestrador começa conferindo a data do último marco** (`release.block` de
     `Kpis/kpis-latest.json` na `origin/main`); se passou um dia sem marco, o loop é a **primeira** tarefa da sessão,
     antes de bloco novo. O orquestrador também o dispara no **fim do dia** e logo depois de **merge que mova P0 ou
     escopo** (ex.: o último P0) — isto amplia o "uma vez por dia" acima, e o dono pode desfazer. A data do último marco vai
     no "estado" que o dono recebe.
   - **Para os PRs em voo em 2026-10-04:** `#400` (B-SAN3-09) e `#405` (B-SAN3-05) seguem com junta completa
     (segurança/permissão), teto de 2 ciclos; `#401` (B-SAN3-11, rótulo do dossiê) passa à regra (1); `#393` fica
     congelado pela regra (3).

9. **JUNTA: SÓ A CADEIRA VERMELHA É REFEITA, COM TRAVA (decisão do dono, 2026-10-20 — `D-JUNTA-SO-CADEIRA-VERMELHA`).**
   Proposta do dono, nas palavras dele: *"vamos fazer um upgrade na orquestração, quando uma junta votar e por exemplo duas
   cadeiras verdes e uma vermelha, somente a vermelha vai ser trabalhada, nao precisa fazer de novo o que ja esta certo, se de
   uma junta de tres, duas reprovarem, essas duas serao refeita e por ai em diante"*. Aprovada com a trava abaixo (*"sim"*).
   Onde este item divergir do §C7.4 ("identidade nova nas cadeiras que votaram"), do §C7.1-bis ("afirmações da ata anterior
   a re-verificar") ou dos itens 2.1 e 3.1 do corpo do `inspetor-de-terreno-da-junta` (inelegibilidade de "votante do ciclo
   anterior"), vale este item, só para as cadeiras verdes. O voto carregado não é afirmação herdada: ele só vale com o comando
   da regra (1) ou com a revalidação da regra (2).
   - **(0) Todo voto de cadeira declara `arquivos_medidos`:** a lista de caminhos ou globs que a medição dele alcança.
     Comando que mede o código inteiro (`npm test`, `test:smoke`, suíte inteira, `check`, `build`) declara `**`. Voto sem
     o campo, ou com `**`, conta como escopo **total**: ele nunca carrega pela regra (1), só pela (2). É fail-closed: na dúvida,
     revalida.
   - **(1) A cadeira verde carrega o voto** para o ciclo seguinte quando o diff do conserto **não toca o escopo dela**. O
     inspetor confere por comando, com `git diff --name-only <objeto que a cadeira mediu>..<objeto novo>` cruzado com o
     `arquivos_medidos` do voto dela. Interseção vazia significa voto carregado. "Objeto que a cadeira mediu" é o objeto do
     voto original, também quando o voto é carregado por mais de um ciclo.
   - **(2) Se o conserto tocar o escopo dela,** uma identidade NOVA re-executa só os comandos registrados na evidência
     daquela cadeira (o roteiro do P3), sobre o objeto novo, e mede o que mudou. Saída igual mantém o verde. Saída
     diferente gera voto novo, com a régua do ciclo corrente.
   - **(3) A cadeira vermelha é refeita**, com identidade nova e a régua do ciclo corrente, focada no achado mais a
     regressão dos itens dela. Duas ou três vermelhas: refazem-se todas as vermelhas, e as verdes seguem (1) ou (2).
   - **(4) A unanimidade, ou a maioria, é do conjunto** (votos carregados + revalidados + refeitos), todos referidos ao
     **objeto final**. A ata registra, por cadeira, se o voto foi carregado, revalidado ou refeito, e o comando que provou
     isso. Voto carregado sem esse comando não é insumo (é a mesma regra do P3).
   - **Por quê, medido:** nos ciclos 1 e 2 do `B-DASH-PERFIL`, a C1 aprovou sem achado e foi refeita do zero no ciclo
     seguinte. Isso custou uma cadeira inteira por ciclo, sem informação nova. A trava existe porque o conserto muda o
     código, e o verde de uma cadeira só vale enquanto o que ela mediu continua igual.

10. **FLUXO RÁPIDO DE JUNTA: TRÊS NÍVEIS, UMA VOTAÇÃO, UM CONSERTO, SEM LOOP (decisão do dono, 2026-10-30 — `D-JUNTA-FLUXO-RAPIDO`).** Nas palavras do dono:
   *"eu nao quero ficar vulneravel, tambem nao quero ficar atrasado por causa de juntas desnecessarias, quero aceleração no desenvolvimento, refatore o plano"*; *"nao quero refazer cadeiras, quero encontrar e resolver o problema sem ficar num loop, se for necessario se refaz uma cadeira, quero seguir um fluxo rapido"*; e, sobre a proposta do orquestrador, *"aprovo e siga"*.
   Onde este item divergir do item 8(1) e 8(2), do item 9 e, no §C7.4, da auditoria do topo em toda reprovação, vale este item. Continuam valendo as paradas irredutíveis (§C7.5), a separação de papéis (§C7.4-bis) e P1–P8.
   - **(1) Três níveis.**
     - **Junta completa** (inspetor + 3 cadeiras, unanimidade): muda cálculo ou escrita de dinheiro; pode vazar dado entre organizações; muda permissão; pode perder dado sem volta; abre superfície externa.
     - **Revisão reforçada** (1 revisor que executa testes e mutações + CI): backend sem nada do nível acima, migração simples, tela que só mostra dinheiro sem calcular.
     - **Revisão simples** (1 revisor + CI, mais a conferência visual se tiver tela): telas, textos, registro, ajustes pequenos.
   - **(2) Trava automática, fail-closed.** Antes da revisão, o orquestrador roda a trava sobre os arquivos alterados do PR. Se tocar banco, permissão, autenticação, isolamento entre organizações ou escrita financeira, o bloco sobe para junta completa, seja qual for o nível do plano. Na dúvida, sobe.
   - **(3) O fluxo do bloco com junta.**
     1. Pré-revisão: um revisor sozinho procura defeitos, e o dev conserta.
     2. Junta, uma vez só: cada cadeira entrega a LISTA COMPLETA de achados, cada um com o comando que o reproduz.
     3. Triagem: grave (perde dado, vaza entre organizações, quebra permissão, erra dinheiro) conserta agora; não grave e simples conserta na mesma leva; não grave e grande vira pendência com dono e não segura o bloco.
     4. Um conserto só, por um dev que não achou, com teste que fica vermelho sem o conserto.
     5. Conferência: um verificador, que não consertou, roda o comando de cada achado, confere o teste vermelho e o CI inteiro.
     6. Merge, depois porteiro.
   - **(4) Quando se refaz uma cadeira.** Só nestes dois casos, e só aquela cadeira: o conserto muda regra de dinheiro, permissão ou isolamento fora do que o achado apontava; ou a conferência mostra que um defeito GRAVE continua lá. Defeito não grave que sobra depois da conferência vira pendência com dono, e o bloco segue. Defeito grave nunca passa.
   - **(5) Auditoria do topo.** Depois da junta, só para defeito grave ou para conserto que exija decisão de desenho.
   - **(6) Varredura de segurança no fim.** Antes de fechar o portão da versão vendável, uma revisão de segurança cobre o sistema inteiro, inclusive o que não passou por junta.
   - **Risco assumido, declarado:** um conserto pode criar defeito novo que nenhuma cadeira julgue. A mitigação é o CI inteiro, o verificador, a trava e a varredura final.
   - **Quem faz o quê** (decisão do dono, 2026-10-30, `D-CODEX-PRIMEIRO-TELAS-E-PLANOS-NO-CLAUDE`): *"quero que vc priorize o uso dos codex(as duas contas), somente as tarefas que requeiram claude vc pode fazer. tarefa principal é orquestração. mas por exemplo as telas devem ser feitas no claude desing."* Telas no Claude. **Leitura do orquestrador, declarada (§A6):** planos de bloco e auditorias também no Claude, porque o dono disse *"o 	Plano do B-SAN3-24 tambem nao confio no codex"* e o plano do `B-AV-REAL` feito no Astra voltou na revisão.

11. **UM FAZ, O OUTRO VERIFICA; ACEITE NA FORMA REAL (decisão do dono, 2026-10-31 — `D-UM-FAZ-OUTRO-VERIFICA`).** Nas palavras do dono, sobre a correção que a auditoria da orquestração propôs:
   *"sobre a correção, so acrescento que quando o codex fizer um plano quem critica e claude, codex corrigi, claude testa e vice versa, um faz o outro verifica, ate onde tiver credito nos dois, o argon se for capaz tambem entra nesse trem, quando nao for possivel, usar um modelo so, sem preferencia e com metas a seguir, rigoroso e eficaz"*.
   Onde este item divergir do "Quem faz o quê" do item 10, no que tratar de quem verifica, vale este item. Quem planeja, quem desenvolve e quem faz tela continuam onde estão. Origem e limites: `agent-orchestration/omega/auditoria-orquestracao-2026-10-31/` (a análise e o ataque que a corrige); o veredito sobre o último upgrade é "não comprovado".
   **Leitura do redator (`gov-3110-opus`), declarada (§A6):** o mesmo vale para "As IAs externas vêm primeiro" do item 6, que também nomeia o revisor; sem isso, dev em Codex não teria verificador Claude. E "outro modelo" é a outra casa: Fable e Opus são o mesmo lado, Astra e Sol também.
   - **(1) Cruzamento entre modelos.** Quem fez não verifica, e o verificador é de outro modelo sempre que houver crédito: plano do Codex é criticado pelo Claude, o Codex corrige e o Claude testa; e o inverso. Vale para plano, crítica, dev, pré-revisão e conferência. O artefato declara autor e verificador, com modelo (`grep -nE 'autor|verificador' <artefato>`). O Argon entra se for capaz.
     **Leitura do orquestrador, declarada (§A6):** "capaz" se mede por tarefa real; Gemini, inclusive Argon, segue como segundo revisor e tem o achado conferido (`D-GEMINI-SEGUNDO-REVISOR`) até o dono dizer o contrário; telas seguem no Claude (`D-DESIGN-SO-CLAUDE`, `D-CODEX-PRIMEIRO-TELAS-E-PLANOS-NO-CLAUDE`).
     **O modelo diferente vale porque o dono decidiu, não pela evidência.** A auditoria não mediu queda de defeito por trocar de modelo: em 21/10 o mesmo Sol fez a crítica por execução que deixou o `B-SAN3-20` sem bloqueante na junta, e pré-revisão em modelo diferente do dev já rodou 2 vezes sem evitar bloqueante (`05-ataque.md`, P5 e P7). A medida fica em `P-AUDITORIA-MEDIR-CRUZAMENTO`.
   - **(2) Sem crédito para cruzar:** *"usar um modelo so, sem preferencia e com metas a seguir, rigoroso e eficaz"*. O verificador é uma identidade nova, sem preferência de modelo, e as regras (3) a (7) e as metas de `P-AUDITORIA-MEDIR-CRUZAMENTO` valem iguais. O artefato declara que não houve cruzamento e por quê. A escada do item 6-bis e o limite do Gemini continuam: **Leitura do redator (`gov-3110-opus`), declarada (§A6):** "sem preferência" não abre o papel a modelo que o contrato não admite nele.
   - **(3) Aceite na forma real (M1).** O que entrega compose, script ou job de CI tem como aceite subir e ler a saída (`up --wait`, resumo TAP, log), nunca só `config` nem a cor do job (`gh run view <run> --job <job> --log | grep -E 'not ok|# fail'`). Passo de CI com pipe leva `set -o pipefail`. Teste olha o que o produto de fato usa. Mutação do plano é literal; trocar exige emenda. **Leitura do redator (`gov-3110-opus`), declarada (§A6):** Docker desligado ou teto do P8 adia a fatia, não troca o aceite.
   - **(4) Crítica executa (M2 corrigida).** Em bloco de junta completa, a crítica usa o corpo do `critico-adversarial`, worktree próprio e execução, e o prompt não restringe `VOLTA` por classe (`grep -c critico-adversarial <prompt>` e `grep -ci worktree <prompt>`, ambos ≥ 1). O modelo sai da regra (1), não de preferência.
   - **(5) Pré-revisão com roteiro fixo (M3).** Lê o resumo de teste de todo job citado, executa as mutações do plano como escritas e sobe o entregável. Dev com CI vermelho não escreve pronto.
   - **(6) Orquestrador não escreve no objeto julgado (M5).** Se o Claude cobre o dev, é identidade de dev declarada, com verificação antes do push. `VOLTA` só se encerra por aprovação de revisor, nunca por comentário de script. Mandato de junta tem caminho conferido por máquina (`git cat-file -e <objeto>:<caminho>`).
   - **(7) Executor por fatia (M6).** Uma linha no diário, para medir. Entrega é decidida pelo marcador do diário, nunca pelo código de saída (M4, já aplicada na ferramenta, fora do repositório).
   - **O que continua:** o item 10 inteiro. Este item não reabre re-junta nem refaz cadeira; a M7 da análise não entra. **Leitura do redator (`gov-3110-opus`), declarada (§A6):** Descumprir este item não é, por si, defeito grave: vai para a triagem do item 10(3).
   - **Risco assumido, declarado:** fazer todo o cruzamento custa tempo. A auditoria estimou, sem medir, de 57 a 102 minutos a mais por bloco de infra, sem contar tokens.

12. **JUNTA DE 3 CADEIRAS, UMA VOTAÇÃO, SEM PORTEIRO (decisão do dono, 2026-11-28 — `D-DONO-2811-JUNTA-TRES-CADEIRAS-SEM-PORTEIRO`).** Nas palavras do dono:
   *"Claude, vamos simplificar a arquitetura dessas juntas. É o seguinte, junta é com três cadeiras somente, independente se é dinheiro ou não. Por exemplo, as cadeiras estão voltando duas cadeiras aprovaram, a terceira achou problemas, a correção vai em cima dos achados da terceira cadeira, corrigiu, testou, segue o fluxo. Não volta mais para o começo, tá entendendo? E por nós estar usando CI/CD, aqui vamos excluir o porteiro. Não é necessário o porteiro. Fez os testes ali na junta, megeou, segue o fluxo. Consegue me entender? Sim ou não? Me faça uma proposta sem mexer nos arquivos ainda."*
   E, nas respostas dele à proposta do orquestrador: *"O inspetor, que confere o terreno antes da junta: vira um checklist meu, por comando. As conferências antes da junta tira-las. A crítica do plano, manter só nos blocos de dinheiro e de permissão"*; e depois, *"pode fazer"*.

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir da **§C2 item 8** (o porteiro pós-merge), da **§C2 item 2** (`D-EMENDA-ANTES-DO-CODIGO`, no passo da revisão do plano para emendas), dos **itens 1 e 1-bis** desta §C7 (o quórum e o `inspetor-de-terreno-da-junta`), do **1-ter(b)** (o quórum por risco), do **item 4** (os ciclos e a auditoria da máquina), do **P4** (o mandato ≤3 itens, no teto de itens por cadeira e na divisão de uma cadeira em duas — inclusive a linha "Máximo 3 itens" do mandato-modelo), dos **itens 8, 9, 10 e 11** — nestes, **tanto no que tratam de conferência antes da junta quanto nas partes pós-junta que contradizem este item: o item 9(3) ("A cadeira vermelha é refeita") e as ordens de refazer que o seguem, o passo 6 do item 10(3) ("Merge, depois porteiro") e o item 10(4) ("Quando se refaz uma cadeira")** — e do **§10** (a DoD, no passo da limpeza depois do porteiro), **vale este item**. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos e voltam a valer inteiros, sem outra mudança, se o dono desfizer esta decisão. A proposta abaixo é o **texto do orquestrador** aprovado pelo dono — **leitura do orquestrador, declarada (§A6)**.

   **Como se lê cada prevalência, item por item (2026-11-28; a mesma leitura do registro em `agent-orchestration/controle/decisoes.md`):**
   - **Sobre a §C2 item 2:** a emenda continua entrando **como emenda escrita do plano antes do código**, com o critério de aceite e os caminhos afetados; o que muda é o passo da revisão — fora dos blocos de **dinheiro e de permissão**, a emenda **não passa mais por crítica de plano** (nem `critico-adversarial`, nem revisor independente), pelo (6) abaixo. Nos blocos de dinheiro e de permissão, a crítica do plano **continua**.
   - **Sobre o P4:** onde o P4 manda a cadeira com mais de 3 itens virar **duas cadeiras**, e a linha do mandato-modelo crava "Máximo 3 itens", vale o (2) abaixo — **a junta continua com 3 cadeiras e cada cadeira leva mais itens**, com a evidência gravada aos poucos (P1). O resto do P4 (medir ≠ julgar, logs longos só no arquivo de evidência) e P1 a P8 **continuam valendo inteiros** ((8) abaixo).
   - **Sobre as partes pós-junta dos itens 9 e 10:** não há ciclo seguinte por reprovação de cadeira — o fluxo é **uma votação, um conserto, uma verificação, merge** ((3) abaixo). O item 9 continua valendo **dentro** desse fluxo único: as ordens de refazer dele (o item 9(3)) e os dois casos do item 10(4) são lidos como **volta ao dev**, não como re-junta, e **as cadeiras verdes nunca são refeitas**. O passo 6 do item 10(3) ("Merge, depois porteiro") cede ao **checklist do orquestrador pós-merge** ((7) abaixo).

   - **(1) Quando há junta.** Continua como hoje: a **trava automática, fail-closed** (item 10(2)) manda para junta o bloco que mexe com **dinheiro, vazamento entre organizações, permissão, perda de dado ou porta externa**. **O resto tem 1 revisor mais o CI** (os níveis "revisão reforçada" e "revisão simples" do item 10(1)).
   - **(2) A junta tem SEMPRE 3 cadeiras**, cada uma com uma competência. **Acaba a divisão em 4 ou 5 cadeiras.** Se o bloco tem muito a medir, **cada cadeira leva mais itens**, e a evidência continua sendo gravada aos poucos (**P1**). Vale **independente de ser dinheiro ou não** — é a letra da fala do dono.
   - **(3) UMA VOTAÇÃO SÓ.**
     - **as 3 verdes: merge**;
     - **alguma vermelha:** um **dev que não achou** conserta **SÓ os achados das cadeiras vermelhas**, com **teste que fica vermelho sem o conserto**. Um **verificador de outro modelo** roda os comandos de cada achado, confere o **CI inteiro** e confere que o conserto **ficou dentro dos achados**. Se o conserto passou disso, **volta ao dev para encolher, e a junta não volta**. Com isso verde, vem o merge;
     - **as cadeiras verdes não são refeitas, e a junta não volta ao começo.** O item 9 continua valendo **dentro** deste fluxo único, lido por este item.
   - **(4) O `inspetor-de-terreno-da-junta` vira um CHECKLIST DO ORQUESTRADOR, por comando, antes da junta.** **Não há mais agente inspetor.** O checklist confere: o **CI do objeto concluído** (ausência de CI bloqueia o start); **um worktree e um banco descartável por cadeira que mede**; **nenhuma afirmação de ata anterior herdada como fato**; e a **inelegibilidade por nome**. **Nenhum critério do item 1-bis foi descartado** — o que muda é quem mede e como.

   - **(5) Saem as conferências antes da junta.** A própria junta **é** a conferência. **A pré-revisão de roteiro fixo antes da junta também sai** (item 11(5), passo 1 do item 10(3)) — **leitura do orquestrador, declarada (§A6)**, porque ela é uma conferência antes da junta.
   - **(6) A crítica do plano fica SÓ nos blocos de dinheiro e de permissão.** Nos demais não há `critico-adversarial` sobre o plano. Isto encolhe o 1-ter(b), que mandava atacar o plano apenas nos blocos de invariante.
   - **(7) O porteiro sai.** No lugar dele, um **checklist do orquestrador, por comando, logo depois do merge**: a **árvore do merge igual à do objeto testado**, o **CI da `main`**, a **limpeza** (§C5) e o **registro**. **O corpo do agente `porteiro-pos-merge` fica onde está** (`.claude/agents/` e o espelho `.agents/agents/`): ele só **deixa de ser chamado**. A etapa 8 da §C2 passa a ser este checklist.
   - **(8) O que continua inteiro:** quem acha não conserta (§C7.4-bis); o verificador de outro modelo (item 11); **P1 a P8**; as paradas imediatas irredutíveis (§C7.5); e a **trava automática do nível** (item 10(2)).
   - **Risco assumido, declarado:** sem o porteiro, **quem entrega o merge confere o próprio merge**, por checklist e por comando; e sem as conferências antes da junta, **o primeiro olhar independente sobre o objeto é a cadeira**. A mitigação que sobra é o **CI inteiro**, o **checklist do terreno**, o **verificador de outro modelo** e o **checklist pós-merge**.

13. **ORQUESTRAÇÃO DE 03 A 05/12: NORMAL NA 1ª PASSADA, TOPO SÓ NA VOLTA, JUNTA DE 2 JULGADORES, TRIAGEM RÍGIDA (decisões do dono, 2026-12-03 a 2026-12-05).** Nas palavras do dono (literais, com os erros de digitação e de ditado por voz):
   *"Vamos aumentar o nível de todos os codecs tanto as contas quanto o plus, para 6.0 Sol."* (04/12 ~22:29, `D-DONO-0412-CODEX-GPT6-SOL`);
   *"Em vez do fable, vamos usar o Opus 5.5 Ultracode. E em vez do Astra 6.2 no codex, vamos usar o 6.0 sol. nao eh mais topo"* (~22:45, `D-DONO-0412-JUNTA-DOIS-JULGADORES-OPUS-SOL`, que fecha a série aberta às 22:36 com *"a junta agora vai ser substituída por um único modelo de topo"* e ajustada às 22:40 com *"Vamos fazer com 2. E pode ser da mesma casa que fez codificou o programa"*);
   *"A primeira vez entra tudo com o modelo normal. Se voltar, aí já volta com o modelo de topo na mesma arquitetura que a gente tinha feito."* (~22:53, `D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA`, sobre a `D-DONO-0412-DEV-NO-TOPO` das 22:50);
   *"o Alibaba tem os modelos de topo e os modelos normais. Não é um DeepSeek só não, tem os modelos de DeepSeek. E o Queen também."* (~23:00, `D-DONO-0412-ALI-TOPO-NORMAL`);
   *"Pode colocar o Alibaba para fazer o estudo da falha. Só tem o Opus e o GPT-Sol. O Alibaba também entra com os modelos correspondentes."* (~23:58, `D-DONO-0412-ALI-NO-ESTUDO-DA-FALHA`);
   e *"E se faltar limite de uma casa, só pode ser repetida. Com memórias diferentes. Com contextos diferentes para cada agente."* (05/12 ~00:00, `D-DONO-0512-MESMA-CASA-SEM-LIMITE`).
   O registro completo, com as versões superadas e as leituras declaradas, está em `agent-orchestration/controle/decisoes.md` (registro de 05/12, `B-REG-0412`). As horas são de São Paulo.

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir dos trechos abaixo, **vale este item**. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos e voltam a valer inteiros, sem outra mudança, se o dono desfizer estas decisões.
   - **§C7.6, a tabela** — linha **Topo** ("o plano inicial do bloco; em TODA reprovação de junta, a auditoria e o plano de resolução"): o **plano inicial passa ao nível NORMAL**; o topo entra **só na VOLTA**, no **plano e no dev do conserto**; a auditoria da reprovação vira o **estudo da falha por 2 normais** ((c) abaixo). Linha **Menor**: no Codex, **GPT-6 Sol** no lugar de "GPT-5.6 Sol". Alcança também o cabeçalho do item 6 e o parágrafo "O `planejador-mestre` roda em **Fable por padrão**", no que mandam o plano inicial ao topo.
   - **§C7.6, a coluna Claude Code da linha Topo** (o Qwen 4 Max pela `D-DONO-2811-TOPO-QWEN4`) e o parágrafo de prevalência que a acompanha: **o topo de cada casa é o da tabela (a)** — Fable no Claude, GPT-6 Astra no Codex, Qwen 4 Max e DeepSeek V4 Pro 0813 no Alibaba. **Leitura do orquestrador, declarada (§A6):** vem do mapa de 04/12 respondido no seletor ("Fable no Claude, GPT-6 Astra no Codex") e do "Confirmo" da `D-DONO-0412-ALI-TOPO-NORMAL`, e é coerente com a `D-DONO-2811-QWEN-MESMO-NIVEL` (o Qwen é casa inteira, com o seu próprio topo).
   - **§C7.6, a `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`:** continua — **leitura do orquestrador, declarada (§A6):** pela triagem rígida ((e) abaixo), VOLTA só existe com achado GRAVE, então o topo na VOLTA continua sendo topo só em problema grave. A escada de subida por esforço (`D-DONO-2811-ESCADA-MODELOS-ESFORCO`) não muda.
   - **§C7.6-bis, o mapa do espelho Codex** (a linha "Nível menor … **GPT-5.6 Sol** — *derivado da ordem do roster*"): passa a ser **GPT-6 Sol**, agora **declarado pelo dono**. A escada continua: esgotado o topo, cai para o normal da mesma casa, **declarado**; esgotado o normal, **PARA**. `Terra`, `Luna` e `GPT-5.5` seguem fora.
   - **§C7.4, "EM TODA reprovação de junta, o modelo de TOPO audita e replaneja"**, e o **item 10(5)** (a auditoria do topo): o estudo de toda VOLTA é dos **2 normais**; o topo faz o **plano e o dev do conserto**.
   - **Item 10(1)** ("inspetor + 3 cadeiras, unanimidade"), **item 12(2)** (a junta tem sempre 3 cadeiras) e a regra das cadeiras no Claude (`D-DONO-2211-J2S-CADEIRAS-CLAUDE`): a junta completa passa a ter **2 julgadores** ((b) abaixo). O resto do item 12 continua: uma votação, um conserto só dos achados de quem votou VOLTA, verificador de outro modelo, e os checklists do orquestrador no lugar do inspetor e do porteiro.
   - **Item 10(3) passo 3 e item 12(3)** (a triagem): vale a **triagem rígida** ((e) abaixo).
   - **§4 item 7, "A escolha"**, e o "o dono define tela a tela" dos lotes: para os **lotes de tela**, quem aprova é o **Claude**, com "fez, mostra" ((g) abaixo).

   - **(a) Os modelos.**

     | Casa | Normal | Topo |
     |---|---|---|
     | Claude | Opus 5.5 | Fable |
     | Codex | GPT-6 Sol | GPT-6 Astra |
     | Alibaba | Qwen 3.8 Max · DeepSeek V4 Pro | Qwen 4 Max · DeepSeek V4 Pro 0813 |

   - **(b) Junta completa = 2 julgadores NORMAIS**, com identidades novas: **Claude Opus 5.5 em ultracode** e **Codex GPT-6 Sol**. A mesma casa do dev é permitida. Cada um recebe a **lista COMPLETA de itens** (inclusive as regras do desenho, uma a uma) e julga **sem ver o voto do outro**. O PR **volta** se UM dos dois achar GRAVE dentro do bloco, com o comando que o reproduz; **aprova só se os dois aprovarem**. **Leitura do orquestrador, declarada (§A6):** o lado Claude roda como um fluxo de vários agentes Opus, com achadores por dimensão e verificação adversarial de cada achado antes do voto. A **trava automática** que decide quem vai à junta (item 10(2)) não muda; as revisões reforçada e simples seguem com um revisor. As juntas em voo em 04/12 22:36 (#741 e #742) terminaram no formato antigo.
   - **(c) A 1ª passada e a VOLTA.** Todo bloco novo passa a **1ª vez inteira no normal**: plano, crítica, dev, integração, verificação e julgamento. **Se o PR VOLTAR:**

     | Etapa na VOLTA | Nível | Claude | Codex | Alibaba |
     |---|---|---|---|---|
     | Estudo da falha (2 agentes, independentes, de casas diferentes) | normal | Opus 5.5 em ultracode | GPT-6 Sol | Qwen 3.8 Max ou DeepSeek V4 Pro |
     | Plano do conserto | TOPO | Fable | GPT-6 Astra | Qwen 4 Max ou DeepSeek V4 Pro 0813 |
     | Dev do conserto | TOPO | Fable | GPT-6 Astra | Qwen 4 Max ou DeepSeek V4 Pro 0813 |
     | Conferência / julgamento (outra casa) | normal | Opus 5.5 | GPT-6 Sol | Qwen 3.8 Max ou DeepSeek V4 Pro |

     Sem cota de topo em nenhuma casa, o plano e o dev do conserto caem para o normal, **declarado no diário**. A cada nova VOLTA do mesmo PR, o topo continua no plano e no dev do conserto. **Sem segunda casa com limite** (`D-DONO-0512-MESMA-CASA-SEM-LIMITE`), os 2 do estudo, e o verificador, podem ser da mesma casa: cada um com identidade, mandato, diário e worktree próprios; nenhum lê a saída, o diário ou a conversa do outro antes de entregar a sua; o diário declara qual limite faltou. Quem estuda não conserta (§C7.4-bis).
   - **(d) A escolha da casa:** as IAs externas primeiro (§C7.6, `D-IAS-EXTERNAS-PRIMEIRO`), conforme vaga e limite; **quem fez não verifica** (item 11).
   - **(e) Triagem rígida** (`D-DONO-0412-TRIAGEM-RIGIDA`). **Só achado GRAVE volta o PR** — erra dinheiro, quebra permissão, vaza dado entre organizações ou perde dado —, sempre com o comando que o reproduz. **Médio e simples:** conserta na mesma leva, e o verificador confere pelo comando de cada achado, pelo teste que fica vermelho sem o conserto e pelo CI, sem nova rodada inteira. **Todo o resto** vira **pendência com bloco dono**, e o PR entra. Vereditos: `APROVA`, `APROVA-COM-PENDENCIAS` ou `VOLTA`; VOLTA sem achado grave o orquestrador converte em `APROVA-COM-PENDENCIAS`.
   - **(f) Teste instável morre no mesmo dia** (`D-DONO-0312-TESTE-INSTAVEL-MORRE`). Teste que falha sem diff é registrado com a prova e entra no bloco de arnês aberto **no mesmo dia**; rerun destrava o PR mas **não fecha** o assunto. Conserto proibido: `sleep`, timeout maior, retry, skip ou asserção removida. **Exceção nominal, só no HC1b (PR #747):** a `D-DONO-0512-HC1B-TEMPO-LIMITE-POR-EMENDA` sobe, por emenda, os tempos-limite da parede do arnês em 3 pontos (teardown, montagem e o `timeout` do teste); o teto de 300 ms do veredito não muda, e a exceção não se estende a outro teste.
   - **(g) Lotes de tela aprovados pelo Claude, com "fez, mostra"** (`D-DONO-0312-CLAUDE-APROVA-LOTES-DE-TELA`). O Claude aprova cada lote de tela num artefato, com a decisão e o porquê item a item, e manda o link ao dono sem perguntar; o dono revisa na fase de correção. O shell das telas é o de produção (PR #663). Design continua **só no Claude** (`D-DESIGN-SO-CLAUDE`); decisão de negócio nova, dinheiro, permissão e serviço externo pago continuam com o dono e a junta.
   - **O que continua inteiro:** as paradas irredutíveis (§C7.5); quem acha não conserta (§C7.4-bis); **P1 a P8**; "um faz, o outro verifica" (item 11); a trava automática do nível (item 10(2)); e o **KPI congelado** (item 8(5)).

14. **PLANO E CRÍTICA DO PLANO NO TOPO JÁ NA 1ª PASSADA; DEV E VERIFICAÇÃO NO NORMAL (decisão do dono, 2026-12-05 ~23:28 SP — `D-DONO-0512-TOPO-NO-PLANO-E-NA-CRITICA`).** Nas palavras do dono (literais, ditadas por voz):
   *"Vamos mudar agora, já documente tudo, já faça PR disso com mais alta prioridade. Agora, o plano do bloco, na primeira passada quem faz é o modelo de topo. A crítica do plano é o modelo de topo também. Aí vem o dev normal, a conferência de verificação normal. Beleza?"*

   **Por quê, medido em 05/12** (contagem do orquestrador em `painel/conclusoes.txt`, fora do repositório, dia de São Paulo): com a 1ª passada inteira no normal, das 27 voltas do dia 22 foram na crítica ou na revisão de emenda do plano, e o topo precisou entrar 24 vezes, quase sempre para refazer plano; as voltas depois do código caíram para 0,08 por tarefa de dev (eram 0,54 em 03/12 e 0,21 em 04/12), mas a vazão caiu para 18 PRs e +149 h do plano no dia (21 PRs e +467 h em 03/12; 29 PRs e +295 h em 04/12).

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir do **item 13(c)** ("Todo bloco novo passa a 1ª vez inteira no normal: plano, crítica, dev, integração, verificação e julgamento"), **vale este item**, só no plano e na crítica do plano. **Nenhum texto antigo foi apagado** (§A2): o item 13 continua escrito e volta a valer inteiro se o dono desfizer esta decisão.

   | Etapa | 1ª passada | Na VOLTA (item 13(c), sem mudança) |
   |---|---|---|
   | Plano do bloco | **TOPO** | TOPO (plano do conserto) |
   | Crítica do plano | **TOPO**, de outra casa que a do plano | — |
   | Dev | normal | TOPO (dev do conserto) |
   | Integração e conferência / verificação | normal, de outra casa que a do dev | normal |
   | Estudo da falha | — | 2 normais de casas diferentes |
   | Junta completa | 2 julgadores normais (item 13(b)) | idem |

   Os modelos de cada nível são os da tabela do item 13(a): topo = Fable 5.2 (Claude; escolha do dono em 2026-12-05 ~23:50 SP, a versão mais recente disponível), GPT-6 Astra (Codex), Qwen 4 Max ou DeepSeek V4 Pro 0813 (Alibaba); normal = Opus 5.5, GPT-6 Sol, Qwen 3.8 Max ou DeepSeek V4 Pro.

   **O plano do topo instrui o dev até o fim (complemento do dono, 2026-12-05 ~23:45 SP).** Nas palavras do dono (literais, ditadas por voz): *"O modelo de topo que vai fazer o plano, ele tem que passar a lista de testes necessários e o checklist para aprovação do que o deve fazer. Tá entendendo? Ele deve instruir bem o dev para fazer o código de acordo com o que ele está pedindo, fazer os testes, certificar que está fazendo isso, aquilo, deixar o código bem redondinho para a tarefa do dev ser considerada concluída. Tá me entendendo?"* Todo plano escrito pelo topo traz, além do desenho:
   - **(a) A lista de testes necessários**, cada um com o nome do arquivo, o caso, o que afirma e o comando que o roda, inclusive o que tem de ficar vermelho sem o código novo (o vermelho-controle) e as mutações, escritas de forma literal.
   - **(b) O checklist de aprovação da tarefa do dev**: os itens que o dev confere e marca, um a um e com o comando e a saída, antes de dizer que terminou. Exemplos: cada critério de aceite, os testes da lista verdes, a suíte e o CI inteiros verdes, o escopo PERMITIDO e PROIBIDO respeitado, a cópia da tela e a limpeza. **A tarefa do dev só conta como concluída com o checklist inteiro marcado.** Item não marcado = entrega PARCIAL, com o motivo.
   - **(c) Instruções para o dev**, claras o bastante para o código sair "redondinho" de primeira: onde mexer, o que não mexer, a ordem dos passos e o que certificar em cada um.

   **Leitura do orquestrador, declarada (§A6):** a crítica do plano (topo, outra casa) confere também a lista de testes e o checklist, e a conferência e a verificação (normal) usam o mesmo checklist como roteiro. Plano sem a lista ou sem o checklist volta na crítica.

   **Leituras do orquestrador, declaradas (§A6), que o dono desfaz numa linha:**
   - **"Crítica do plano" inclui a revisão de emenda de plano** feita antes do código: é crítica de plano com outro nome. Fica no topo.
   - **A crítica é de outra casa que a do plano** (item 11, "um faz, o outro verifica"): plano no Fable → crítica no Astra ou no topo da Alibaba, e o inverso. Sem limite de topo em outra casa, vale a `D-DONO-0512-MESMA-CASA-SEM-LIMITE` (mesma casa, identidade, mandato, diário e worktree próprios, declarado).
   - **Sem cota de topo**, o plano e a crítica caem para o normal da mesma casa, **declarado no diário** (escada do §C7.6-bis); esgotado o normal, **PARA**.
   - **Vigência:** vale para todo plano e toda crítica de plano lançados a partir de 05/12 ~23:28 SP. Planos já escritos e já criticados não são refeitos por causa deste item; emenda nova de plano em voo segue este item.
   - **O que não muda:** a VOLTA do item 13(c) (estudo por 2 normais; plano e dev do conserto no topo; conferência no normal), a junta de 2 julgadores normais (13(b)), a triagem rígida (13(e)), a trava automática do nível (item 10(2)), quem acha não conserta (§C7.4-bis), P1 a P8, as paradas irredutíveis (§C7.5) e o KPI congelado (item 8(5)). Gemini segue só como segundo revisor, e design segue só no Claude.

15. **TOPO SÓ COM RISCO, ESTEIRA COM PRÉ-VOO (M1 A M8) E ESPERA DO CI (decisões do dono, 2026-12-06 — `D-DONO-0612-TOPO-SO-COM-RISCO`, `D-DONO-0612-ESTEIRA-PREVOO` e `D-DONO-0612-ESPERA-CI`).** Nas palavras do dono (literais, ditadas por voz):
   *"Modelos de topo só se mexer com dinheiro, com permissão, com coisas além do normal. Normalmente vamos usar os modelos normais."* (~15h SP, aprovado com *"Q1 A e Q2 A"*);
   *"Sim, aprovo. Eu quero que você pause o que está fazendo e coloque isso em prática agora. Faça todas as modificações e retome o desenvolvimento."* (19:53 SP, as quatro perguntas Q-ORQ-1 a Q-ORQ-4 da proposta de orquestração de 06/12);
   e, perguntado se o dev passa a só encerrar depois de ler o CI, *"aplicar a correção do mandato"* (~22:05 SP).
   O registro completo, com as leituras declaradas, está em `agent-orchestration/controle/decisoes.md` (registro de 06/12, `B-REG-0612`). As horas são de São Paulo.

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir dos trechos abaixo, **vale este item**. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos e voltam a valer inteiros, sem outra mudança, se o dono desfizer estas decisões.
   - **Item 14** (plano e crítica do plano no topo em todo bloco, já na 1ª passada): o topo entra **só com o gatilho** ((a) abaixo). A lista de testes, o checklist de aprovação do dev e as instruções ao dev continuam obrigatórios em **todo** plano, de topo ou normal.
   - **Item 13(c)**, a tabela da VOLTA (plano e dev do conserto no topo): o plano do conserto vai ao topo só se o defeito grave cair no gatilho; o dev do conserto fica no normal ((a) abaixo).
   - **§C2 item 2** (`D-EMENDA-ANTES-DO-CODIGO`, a emenda passa pela revisão do plano) e a leitura do item 14 de que a revisão de emenda é crítica de plano: a **emenda mecânica** da M2 não tem ciclo de crítica ((b) abaixo).
   - **§C2 item 7** e **item 8(3)** ("Registro em um PR semanal (ou no próprio PR do bloco)"): o registro vai num **PR de registro diário**, e o PR de bloco não toca o registro (M3).
   - **Item 9(0) a 9(2)** (o voto `**` nunca carrega; voto carregado só com interseção vazia): quando um PR já julgado recebe a `main`, a **prova de integração VERDE com CI verde** no head novo mantém os votos, inclusive o `**` (M4).

   - **(a) Topo só com risco** (`D-DONO-0612-TOPO-SO-COM-RISCO`).
     - **Padrão:** modelo **normal** em todo papel — os da tabela do item 13(a).
     - **Gatilho do topo (Q1 = A):** a fatia mexe com (1) **dinheiro**; (2) **permissão**, autenticação ou isolamento entre organizações; ou (3) "além do normal": **perda de dado no banco**, **integração ou porta externa nova**, ou **decisão de desenho nova**.
     - **Com o gatilho (Q2 = A):** o topo faz **só o plano e a crítica do plano** (a crítica de outra casa, item 14). Dev, integração, verificação e junta ficam no normal.
     - **Quem decide o gatilho:** o orquestrador, com 1 linha de motivo no mandato e no diário. **Trava por caminho, fail-closed:** o PERMITIDO do plano em `prisma/**`, autenticação, RBAC/permissões ou nos módulos financeiros (financeiro, cobrança, faturamento, caixa) sobe a fatia sozinha. **Na dúvida, sobe.** Esta trava decide o **nível do modelo**; a trava do item 10(2), que decide o **nível da revisão**, não muda.
     - **Leitura do orquestrador, declarada (§A6), sobre a VOLTA:** o estudo da falha continua com 2 normais de casas diferentes; o **plano do conserto** vai ao topo só se o defeito grave cair no gatilho; o **dev do conserto** fica no normal (a Q2 = A aplicada também ao conserto). Como a triagem rígida (13(e)) só devolve PR por defeito grave, na prática quase todo plano de conserto continua no topo.
     - **Por quê, medido pelo orquestrador** (fora do repositório): em 06/12 saíram 7 PRs até as 15h, cerca da metade dos outros dias.
   - **(b) A esteira com pré-voo** (`D-DONO-0612-ESTEIRA-PREVOO`; em produção desde 2026-12-06 ~20:10 SP). As ferramentas citadas vivem fora do repositório, com o orquestrador.
     - **M1 — pré-voo do plano.** Nenhum dev é lançado sem o pré-voo do plano **VERDE** contra a `origin/main` daquele momento (§A7). O mandato do dev cita a linha do pré-voo (hora e veredito). Falta que cabe na lista da M2 vira emenda mecânica; a que não cabe, emenda normal. O dev continua obrigado a parar na divergência que o pré-voo não pegar.
     - **M2 — emenda mecânica, sem ciclo de crítica.** A lista é **fechada**: (i) aplica regra já escrita no contrato ou guarda do repositório; (ii) corrige número, caminho, nome de job ou de arquivo; (iii) acrescenta ao PERMITIDO um arquivo que uma guarda do repositório exige. O orquestrador transcreve, guarda cópia de antes, declara em qual item cai, e a verificação pós-código confere. Regra de negócio, contrato, permissão ou dinheiro vão ao ciclo normal. **Na dúvida, ciclo normal.**
     - **M3 — registro fora do PR de produto.** O PR de bloco **não toca** `agent-orchestration/controle/**`, `agent-orchestration/docs/status-geral.md` nem `docs/revisoes/**`. Fica no PR o censo gerado que o bloco muda (regenerado pelo gerador) e o `API_CONTRACTS.md` quando o bloco muda contrato. O registro do dia (decisões, pendências, status) vai em **1 PR de registro diário**, aberto antes da parada, com revisão simples.
     - **M4 — prova de integração.** Quando um PR já julgado recebe a `main`, roda-se a ferramenta de prova de integração (o PR e o head julgado). **VERDE + CI verde no head novo:** os votos da junta valem para o head novo, inclusive voto `**` (Q-ORQ-2). **VERMELHO:** conferente de outra casa e revalidação, como antes. A ferramenta só vale depois de passar nos casos-controle registrados no cabeçalho dela.
     - **M5 — radar de merge e CI,** a cada 15 min. PRONTO = CI verde e mergeável: o orquestrador confere votos e ata e faz o merge na hora. CI velho: o radar fecha e reabre o PR (refaz a junção) uma vez por head. O radar não faz merge nem escreve em ramo.
     - **M6 — proporção e prateleira.** Pelo menos metade das vagas vivas em dev; prateleira de 6 planos com pré-voo VERDE; plano e crítica de topo nas vagas de topo e à noite; revisões e conferências nas vagas restantes, com prioridade para o mais perto do merge.
     - **M7 — mapa de capacidade.** Vagas, crédito e substituto por casa e por papel. Na queda de uma casa, relança do mesmo mandato no substituto (retomada P3) em até 15 min; atualizado a cada queda ou renovação.
     - **M8 — perguntas ao dono em lote,** às 10:00, 14:00, 18:00 e 21:00 SP, ou quando o dono pedir. Cada pergunta leva a recomendação, o bloco que ela segura e o que segue sem ela. O bloco preso cede a vaga a outro da prateleira na hora. Pergunta aberta continua parada; nenhuma recomendação vira padrão sem resposta.
     - **Placar, a julgar 2 dias depois:**

       | Critério | Meta |
       |---|---|
       | Horas do plano por dia | ≥ 250 |
       | Merges por dia | ≥ 20 |
       | Devs parados por plano velho | ≤ 1 |
       | Dev entre as conclusões | ≥ 40% |
       | Tarefas de agente por merge | ~3 |
       | Voltas pós-código por dev | ≤ 0,15 (se estourar, desfaz M2 e M4 e fica com as ferramentas) |

     - **Leitura do orquestrador, declarada (§A6):** "pause" foi lido como parar os lançamentos novos enquanto se implantava; os agentes vivos seguiram, para não perder trabalho em voo.
   - **(c) Espera do CI** (`D-DONO-0612-ESPERA-CI`). Quem empurra commit só grava a conclusão depois que **todos os jobs do CI do último push concluírem** e o **TAP de cada um for lido**. PARCIAL só por limite, PAUSA, divergência do plano ou pergunta do dono; **nunca** por "CI em andamento". Vale para todo mandato que empurra commit (dev, conserto, integração, registro), inclusive o escrito à mão. Soma-se ao item 11(3) e 11(5). **Por quê, medido pelo orquestrador:** 6 de 14 conclusões PARCIAL entre 20:00 e 22:00 de 06/12, quase todas "CI pendente".
   - **O que continua inteiro:** a junta completa de 2 julgadores normais (13(b)); a triagem rígida (13(e)); o teste instável que morre no mesmo dia (13(f)); "um faz, o outro verifica" (item 11); quem acha não conserta (§C7.4-bis); **P1 a P8**; as paradas irredutíveis (§C7.5); a trava automática do nível de revisão (item 10(2)); e o **KPI congelado** (item 8(5)). Gemini segue só como segundo revisor, e design segue só no Claude.

16. **PLANO E CRÍTICA SEMPRE NO TOPO, E O KIMI VERIFICA O PLANO ANTES E DEPOIS DA CRÍTICA (decisões do dono, 2026-12-08 — `D-DONO-0812-PLANO-E-CRITICA-SEMPRE-NO-TOPO`, `D-DONO-0812-KIMI-VERIFICA-PLANO` e `D-DONO-0812-FLUXO-DO-PLANO`).** Nas palavras do dono (literais, ditadas por voz):
   *"Plano e crítica, modelo de topo com checklists e recomendações de função e tudo mais para ajudar o dev, beleza?"* (~02:20 SP, valendo da retomada de 08/12);
   *"usar esses dois modelos para fazer uma verificação depois do plano, antes de entrar o dev. Somente o melhor em codificação. Se os dois forem bons, os dois entram."* (~15:10 SP);
   *"Então vamos usar só o kimi para verificar o plano antes do dev, ele pode dar dicas ao planejador e sugerir melhorias"* (~16:25 SP, depois da tarefa-teste);
   *"o planejador planeja, passa para o Kimi, ele avalia, volta de novo para o planejador faz o planejamento novamente e passa pelo crítico e depois passa pelo Kimi"* (~16:30 SP);
   e, sobre isso, *"Quero que já entre em produção essa jogada aí."* (~16:40 SP).
   O registro completo está em `agent-orchestration/controle/decisoes.md`. As horas são de São Paulo.

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir dos trechos abaixo, **vale este item**. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos e voltam a valer inteiros se o dono desfizer estas decisões.
   - **Item 15(a)** (topo só com risco), na parte de plano e crítica: **todo** plano de bloco e **toda** crítica de plano rodam no topo, com ou sem gatilho. Dev, integração, verificação e junta continuam no normal, como no 15(a).
   - **Item 14**, na ordem dos passos do plano: entre o plano e o dev entram as duas passadas do verificador de plano ((b) abaixo).

   - **(a) Plano e crítica no topo** (`D-DONO-0812-PLANO-E-CRITICA-SEMPRE-NO-TOPO`). Plano e crítica rodam em modelos de topo de **casas diferentes** entre si. O plano traz o `## Checklist do dev` (C1 a C9) e uma seção `## Recomendações ao dev`. **Leitura do orquestrador, declarada (§A6):** essa seção traz funções, tipos e arquivos a reusar (com `arquivo:linha`), as funções novas com assinatura sugerida, a tela-modelo quando houver tela, as armadilhas conhecidas (censos, catracas, guardas) e a ordem dos passos. A crítica confere também essa seção.
   - **(b) O fluxo do plano** (`D-DONO-0812-FLUXO-DO-PLANO`). A ordem é fixa:
     1. o **planejador de topo** escreve o plano;
     2. o **verificador de plano** avalia (1ª passada);
     3. o **mesmo planejador** refaz o plano, aceitando ou recusando, com uma linha de motivo, cada achado e cada sugestão;
     4. o **crítico de topo**, de outra casa, ataca o plano refeito;
     5. o **verificador de plano** avalia de novo a versão final (2ª passada), conferindo também se a crítica entrou;
     6. o **dev**.

     Se a crítica devolver o plano, o planejador refaz e o fluxo volta ao passo 4. A **emenda mecânica** do item 15(b) M2 continua sem ciclo de crítica. **Leitura do orquestrador, declarada (§A6):** a revisão independente dela passa a ser uma passada do verificador.
   - **(c) Quem verifica** (`D-DONO-0812-KIMI-VERIFICA-PLANO`). O verificador de plano é o **Kimi K3.1**, pelo Amazon Bedrock (braço BK). Só entra braço aprovado numa tarefa-teste com gabarito. Em 08/12, na tarefa-teste #497, o Kimi achou 6 dos 8 problemas do gabarito, sem afirmação falsa, e foi **aprovado**. O Devstral 2 achou 0 de 8, com afirmações falsas, e foi **reprovado**.
     - O verificador **só lê**: não edita o repositório, não faz commit nem push.
     - O parecer tem duas partes. **Achados:** cada um com ID, gravidade, o comando executado e a saída real. **Sugestões ao planejador:** dicas e melhorias, como reuso com `arquivo:linha`, teste melhor, ordem melhor e armadilha prevista. Sugestão não segura o bloco.
     - Todo achado só vale **depois que o orquestrador reexecuta o comando** e compara a saída. Achado que não se reproduz é descartado e anotado como afirmação falsa no histórico do braço.
     - Achado **GRAVE conferido** devolve o plano ao planejador. MÉDIA e BAIXA viram ajuste ou pendência com dono (triagem rígida, 13(e)).
     - O verificador **não substitui** a crítica de topo nem o verificador cruzado do dev (item 11).
     - Verificador que trava, cai ou não grava o parecer em 40 minutos: o fluxo segue sem ele, e a queda vai para o registro (P6).
   - **O que continua inteiro:** o item 15(b) e (c) (esteira com pré-voo e espera do CI); a junta de 2 julgadores e a triagem rígida (13(b) e 13(e)); "um faz, o outro verifica" (item 11); quem acha não conserta (§C7.4-bis); **P1 a P8**; as paradas irredutíveis (§C7.5); e o **KPI congelado** (item 8(5)). O Gemini segue só como segundo revisor, e o design segue só no Claude.

17. **CONSERTA O PONTO E SEGUE: ACHADO BÁSICO NÃO REFAZ O FLUXO (decisão do dono, 2026-12-11 ~14:15 SP — `D-CONSERTA-O-PONTO-E-SEGUE`, também citada como `D-DONO-1112-CONSERTA-O-PONTO-E-SEGUE`).** Nas palavras do dono (literais, ditadas por voz):
   *"fizemos um teste no PR, deu tudo certo, aí deu vermelho uma documentação e tal, uma documentação está errada, não volta para fazer tudo de novo não, ajeita só aquele ponto e corrige e segue, não faz de novo. Agora, se for alguma coisa grave, dinheiro, permissão, acesso, alguma coisa assim, aí faz o fluxo correto. Sendo coisa básica, erro de prompt, erro de mandato, alguma coisa assim, se foi corrigido, passa por cima e pula, vai para o próximo."*;
   depois, *"Corrige e segue. Bronca básica."*;
   e, sobre as três travas que o orquestrador propôs ((2) a (4) abaixo), *"pode implementar isso e força total, eu confio em você"*.
   O registro está em `agent-orchestration/controle/decisoes.md` (`D-CONSERTA-O-PONTO-E-SEGUE`). As horas são de São Paulo.

   **PREVALÊNCIA DESTE ITEM.** Onde este item divergir dos trechos abaixo, **vale este item**. **Nenhum texto antigo foi apagado** (§A2): todos continuam escritos e voltam a valer inteiros se o dono desfizer esta decisão.
   - **Item 13(c) e item 15(a)** (a VOLTA: estudo da falha por 2 agentes, plano do conserto no topo): achado **básico** ((1) abaixo) não abre VOLTA, não tem estudo da falha nem plano de conserto no topo.
   - **Item 9(2) e 9(3), item 10(4) e item 12(3)** (revalidar ou refazer cadeira, conferir o conserto inteiro): no achado básico, ninguém refaz cadeira nem a revisão inteira; o verificador confere **só o delta** ((3) abaixo) e re-roda **só o comando** do item afetado ((4) abaixo).
   - **Item 13(e)** (triagem rígida) continua inteiro: este item diz **como** o achado médio e simples, e o vermelho básico do CI, se consertam, e acrescenta a trava por caminho.

   - **(1) O que é básico.** Achado que **não** erra dinheiro, **não** quebra permissão nem acesso, **não** vaza dado entre organizações e **não** perde dado: documentação ou registro errado, texto, contagem citada num documento, caminho ou nome errado, erro de prompt ou de mandato do agente. Tudo o que é grave segue o **fluxo completo do item 10**, com o que os itens 12 a 16 mudaram nele. **Leitura do redator (`gov-ponto-opus`), declarada (§A6):** "acesso", na fala do dono, é lido como autenticação, sessão, RBAC, RLS e isolamento entre organizações.
   - **(2) Trava 1 — a gravidade se decide pelo CAMINHO do arquivo, não pelo rótulo.** Se o diff do conserto toca `prisma/**`, `migrations/**`, autenticação, permissão, RBAC, RLS, tenant (isolamento entre organizações), financeiro ou cobrança, ou os censos e fixtures de rota e de permissão (ex.: `tests/fixtures/o6r07c-classificacao-vias.json`, `tests/fixtures/san3-18-route-modules.json`, `tests/fixtures/wo-leitura-classificacao.json`), o conserto vai para o **fluxo completo do item 10**, mesmo que o achado tenha sido chamado de "doc". É a trava automática do item 10(2), aplicada ao diff do conserto: `git diff --name-only <head julgado>..<head do conserto>` contra essa lista. A lista é piso, não teto: arquivo que trata desses assuntos com outro nome também sobe. **Na dúvida, sobe.**
   - **(3) Trava 2 — o conserto é só do ponto.** O diff do conserto (do head julgado ao head novo) só toca os arquivos do achado. Um **verificador de OUTRA casa** (item 11) confere **só esse delta**, com o comando do achado, e o **CI inteiro** tem de estar **verde no head final**, com todos os jobs concluídos e o TAP lido (item 15(c)). As medições e os votos sobre o que o delta não tocou continuam valendo para o head novo. **Se o diff sair do ponto, o conserto sobe para o fluxo completo.** Quem achou não conserta (§C7.4-bis).
   - **(4) Trava 3 — item que ficou sem medição por erro de mandato ou de prompt.** Corrigido o mandato, **re-roda-se só o comando daquele item**, no head final, e não a revisão inteira; quem re-roda segue a evidência registrada (P3). Item não consertado vira **pendência com bloco dono**, e a **varredura de segurança final** (item 10(6)) continua cobrindo tudo. **Leitura do redator (`gov-ponto-opus`), declarada (§A6):** item sem medição que seja de dinheiro, permissão, acesso, isolamento ou perda de dado **não vira pendência**: é medido antes do merge, porque defeito grave nunca passa (item 10(4)).
   - **(5) Registro.** O artefato do verificador e o diário do orquestrador trazem, em poucas linhas: o achado e a classe (básico), o `git diff --name-only` do delta, o comando re-rodado com a saída e a rodada do CI no head final.
   - **Por quê:** segundo o orquestrador (medido fora do repositório), em 11/12 os PRs #820 e #825 ficaram parados por achado pequeno, depois de o teste ter passado. E a auditoria de 2026-08-28 (`agent-orchestration/omega/auditoria-juntas-2026-08-28.md`) mediu o bloqueante final como processo ou medição em **11 de 16** casos.
   - **Risco assumido, declarado:** classificar como básico um achado que é grave. A mitigação é a **trava por caminho** (2), o **verificador do delta de outra casa** (3), o **CI inteiro verde** no head final e a **varredura de segurança final** (item 10(6)).
   - **O que continua inteiro:** a triagem rígida (13(e)); a trava automática do nível de revisão (item 10(2)); "um faz, o outro verifica" (item 11); quem acha não conserta (§C7.4-bis); a espera do CI (15(c)); **P1 a P8**; as paradas irredutíveis (§C7.5); e o **KPI congelado** (item 8(5)). O Gemini segue só como segundo revisor, e o design segue só no Claude.

18. **FORÇA TOTAL COM GUARDA DA MÁQUINA (decisão do dono, 2026-12-11 ~14:10 SP — `D-FORCA-TOTAL-COM-GUARDA`).** Nas palavras do dono (literais, ditadas por voz, com o corte que o orquestrador registrou):
   *"Quando eu digo força total, usar todo a força de trabalho apressar o serviço, isso não tira de você a obrigação de ver a memória e o computador se aguenta a demanda que você está jogando para ele, para não correr o risco do computador travar e a gente perder o trabalho que estamos fazendo. [...] Isso é um guard-rail seu. Você que é o dono dessa premissa."*;
   e, sobre ela, *"Documente isso e difunda, noticie para todo mundo."*.
   O registro está em `agent-orchestration/controle/decisoes.md` (`D-FORCA-TOTAL-COM-GUARDA`). As horas são de São Paulo.

   **Este item REFORÇA o P8(c) do item 7 (orçamento da máquina); não o revoga.** O piso de 4 GB de commit livre, os sinais de saúde e a reação a sinal ruim do P8(c) continuam inteiros; o que este item acrescenta vale também sob "força total".
   - **(1) A guarda é do orquestrador.** Ordem de "força total" acelera o trabalho; não dispensa medir a máquina. O dono da premissa é o orquestrador, não o agente lançado.
   - **(2) Medir antes de cada lançamento:** memória de commit livre, RAM, a VM do Docker, os containers vivos e o disco livre.
   - **(3) Só lança com os sinais de saúde em ordem:** memória de commit livre **≥ 4 GB** (o piso do P8(c)); VM do Docker **≤ 8 GB**; e disco livre **≥ 10 GB** (o patamar da limpeza profunda da §C5). Não há teto fixo de agentes nem de trabalhos Docker (P8(c), `D-AGENTES-ATE-O-LIMITE-1011`): o limite é a saúde da máquina. **Se a medição apertar, o orquestrador para de lançar e avisa o dono.**
   - **(4) O alerta de memória fica sempre vivo.** Alerta morto ou órfão (P8(b)) = **não lança** até religá-lo na sessão corrente.
   - **(5) Containers só enquanto medem.** Todo agente que sobe container **derruba os seus containers assim que termina a medição**. Isso vai no mandato do agente.
   - **Leitura do orquestrador, declarada (§A6):** os limiares de (3) são a aplicação que o orquestrador deu à fala do dono; o dono não os disse. Eles usam só os sinais de saúde, como o P8(c) manda, e não trazem de volta teto fixo de agentes nem de trabalhos Docker.
   - **Por quê:** em 20/10 a máquina ficou sem memória virtual com 6 agentes em paralelo e o VS Code travou (o caso do P8). Força total sem guarda repete esse risco, e máquina travada perde o trabalho em voo.
   - **Risco assumido, declarado:** a guarda pode deixar vaga ociosa enquanto a máquina não tem folga. É o preço de não travar; o orquestrador relata a espera em vez de furar o limite.
   - **O que continua inteiro:** P1 a P8; a limpeza da §C5; as paradas irredutíveis (§C7.5).

19. **QUEM ACHA PODE CONSERTAR NA HORA E SEGUIR O FLUXO (decisão do dono, 2026-12-13 ~04:50 SP — `D-QUEM-ACHA-CONSERTA`).** Nas palavras do dono, primeiro sobre o conceito: *"Vamos fazer assim, não tem como, quando deve achar algum defeito, ele mesmo corrigir, perguntar a um ou outro agente como é que faz uma função, qual é a recomendação e tal. É possível ou não é? Só a resposta, não mexe nada."*; depois, confirmando o ganho: *"Tipo assim, no fluxo de uma fatia, a gente, em vez de passar uma hora que achou um defeito, volta para corrigir, não sei o que, o cara já corrige, faz os testes, e em vez de passar uma hora para fazer isso, ele faz isso em 5 minutos e segue o fluxo, correto?"*; e, quando o orquestrador descreveu o ganho: *"o cara já corrige, faz os testes, e em vez de passar uma hora para fazer isso, ele faz isso em 5 minutos e segue o fluxo, correto?"*; e, ao aprovar a regra, *"Tá, salve isso na memória"*. Às 13:50 do mesmo dia o dono aprovou o esquema do dia que a incluía. As horas são de São Paulo.
   **Onde este item divergir do item 4-bis (`D-JUNTA-SEPARACAO-DE-PAPEIS`, "quem acha NÃO conserta"), vale este item** — só dentro das 4 condições abaixo; fora delas, o 4-bis segue inteiro.
   Quem acha um defeito — **revisor, crítico, julgador ou verificador** — **pode consertá-lo na hora e seguir o fluxo**, com 4 condições:
   - **(1)** entrega um **teste que fica vermelho sem o conserto e verde com ele**;
   - **(2)** um agente de **OUTRA casa** confere **só o conserto**, rodando esse teste e o CI; **ninguém aprova o próprio conserto**;
   - **(3)** o conserto mexe **só nos arquivos do achado**; o que for maior **volta pelo caminho normal** (4-bis);
   - **(4)** em **defeito grave** (dinheiro, permissão, vazamento entre organizações, perda de dado), o conferente roda **também as mutações** do achado.
   **Medição de 48 h:** quantos consertos, o tempo de cada um e quantos criaram defeito novo; **se surgir defeito novo nos temas graves, esses temas voltam ao fluxo antigo** (4-bis).
   **Por quê:** as voltas são o maior ralo de tempo (36 voltas em 12/12; cada volta custa de uma hora a algumas, e o conserto na hora de 15 a 50 min — estimativa). O risco medido que gerou o 4-bis (17/08: os defeitos nasciam nas correções) fica coberto pela **conferência de outra casa** — releitura não pega; execução por quem não escreveu o conserto pega (item 11, "um faz, o outro verifica").
   **Risco assumido, declarado:** quem acha conhece o defeito e pode escrever o conserto com a mesma confiança que produziu o erro (a patologia do 4-bis). A mitigação é o teste vermelho-sem-conserto, a conferência de outra casa, o escopo travado nos arquivos do achado, a mutação extra no grave e a medição de 48 h, que devolve o tema ao fluxo antigo se reaparecer defeito novo.
   **O que continua inteiro:** o item 4-bis fora das 4 condições; "um faz, o outro verifica" (item 11); a trava automática do nível e a triagem (item 10); **P1 a P8**; as paradas irredutíveis (§C7.5); e o **KPI congelado** (item 8(5)). O Gemini segue só como segundo revisor, e o design segue só no Claude.

20. **POLÍTICA DE MODELOS DO DONO (12/12, com correções de 13 e 14/12).** Registro histórico da política abaixo: decisões posteriores e o mandato vigente prevalecem sobre estes nomes, níveis e papéis. Em especial, D-DONO-2512-ORDEM-DAS-CASAS e MODELOS-CODEX substituiu o GPT-5.6 Sol nas contas Codex; mudanças posteriores de conta, janela e escala também devem ser consultadas antes de executar. Esta lista histórica não autoriza selecionar modelo ou iniciar agente. O esforço padrão é médio; o agente não aumenta o esforço por conta própria.

   - GPT: demanda normal em **gpt-5.6-sol**; topo em **gpt-6-sol**. Claude: demanda normal em **Sonnet 4.6**; topo em **Opus 4.8**. Fable, Astra GPT-6.2/6.3, Opus 5.5, Kimi e GLM ficam bloqueados.
   - Leitura, busca, logs e triagem vão para **Flash** (deepseek-v4.1-flash-1017 ou qwen3.8-flash), inclusive quando pedidos por outro agente. Flash não escreve correção de dinheiro ou de risco.
   - Backend e SQL: **DeepSeek V4 Pro 0813**, na janela de 11h a 21h de São Paulo. Plano, replano e primeira revisão: **GPT-5.6 Sol**, médio. Crítica de outra casa: **qwen4-max**, **qwen3.8-max** ou **qwen3.7-max**, na mesma janela.
   - Telas: agente interno em **Claude Opus 4.8**, pela assinatura; a verificação inicial de duas ou três telas cabe ao **Sonnet 4.6**, depois segue o fluxo normal. Claude Opus 4.8 ou Sonnet 4.6 pode exercer qualquer papel; o trabalho é conferido por outra casa. Gemini é o segundo revisor e só aponta.
   - Dinheiro, permissão e negócio grave exigem revisão final de Claude ou GPT de casa diferente do autor; a primeira passada de Flash/DeepSeek não substitui essa revisão.
   - O diário declara o modelo real informado pelo executor e o esforço. A casca do CLI não demonstra troca de casa. Uma ordem específica de mandato prevalece sobre a distribuição operacional deste item.

## 8. GitHub Flow & governança de commits

O repositório oficial vive no **GitHub**. **GitHub Flow**, um **bloco por PR**:

1. **Remoto único = GitHub** (`origin`). Antes de abrir branch: `git pull --rebase origin main`.
   Não crie repositório paralelo; se o repo não estiver acessível, **pare e peça URL/acesso**.
2. **Branch por bloco** a partir da `main` — `feat/<area>-<bloco>` (ex.:
   `feat/mobile-b107-remote-create`), ou `fix/…`, `chore/…`.
3. **Conventional Commits** (`feat(...)`, `fix(...)`, `chore(...)`, `docs(...)`, `test(...)`).
4. **Abra PR no GitHub ao concluir o bloco** — nunca commit direto na `main`. Só quando a
   bateria de validação passar e a DoD (§10) estiver cumprida:
   `git push -u origin feat/<area>-<bloco>` → `gh pr create --base main --title
   "feat(mobile): criação remota de OS (B-107)" --body "…"`. No corpo: objetivo, telas, DoD,
   como testar, **KPIs atualizados no próprio PR** (§C3, contagem real) e o ID do bloco.
5. **Merge só com CI verde** + revisão quando exigida. Prefira **squash merge** e **delete a
   branch**. **Logo após o merge, rode a limpeza pós-merge (§C5):** `bash scripts/post-merge-cleanup.sh`
   (ou o equivalente) — remove build artifacts, branches locais mergeadas e temporários. Disco é
   escasso; não deixe lixo para o dono varrer.
6. **Marco de fase → tag + GitHub Release** (`git tag -a mvp-mobile … && git push origin
   mvp-mobile`). Ex.: `mvp-mobile`, `mvp-web-gestor`.
7. **Rails:** nunca segredo no git (chaves de CI via **GitHub Secrets**); nunca
   `git push --force` na `main`; nunca merge com CI vermelho, DoD incompleta ou **KPI divergente da
   execução real** (na política KPI-por-PR §C3, todo PR de feature ATUALIZA os KPIs — o rail antigo
   "nenhum KPI em PR de feature" foi revogado); respeite **proteção de branch**; não versione
   artefatos de processo em `src/`.

## 9. Bateria de validação (padrão dos comandos)

Reproduza a bateria **exata** de cada comando. Padrões observados:

**Flutter** — `cd mobile/flutter_app` → `flutter pub get` →
`dart format --output=none --set-exit-if-changed lib test` → `flutter analyze` →
`flutter test test/features/<bloco>_test.dart --reporter compact` → **regressões** dos blocos
anteriores → `flutter test --reporter compact` → `cd ../..`.

**Backend/raiz** — `npm run check` · `npm run lint` · `npm test` · `npm run build` ·
`node --test --import tsx tests/<contrato>.test.ts` · `node --check Kpis/app.js` ·
`git diff --check`.

**Frontend** — `npm --prefix frontend run check` · `npm --prefix frontend run build`
(+ `test:smoke` quando existir).

**KPI/documental** — `node --check` dos `app.js` de KPI · `rg` confirmando marcadores do bloco ·
`git diff --check`. Na política **KPI-por-PR** (§C3), `merge_commit`/`approved_head` do PR corrente
**são `null` na autoria** (só existem pós-merge) e recebem **backfill pós-merge** (junto da reconciliação de
PR#/hash no bloco seguinte) — o antigo check que falhava em `null` de PR/merge/approved head **não se aplica
ao PR corrente**.

## 10. Definition of Done (por bloco)

- [ ] Escopo respeitado (nada fora do permitido; nada do proibido tocado).
- [ ] Bateria de validação do comando **verde**.
- [ ] Estados obrigatórios presentes (§7); offline/sync onde couber.
- [ ] Permissão validada no **backend** conforme `RBAC_MATRIX.md`.
- [ ] Sem termo técnico na UI (§3); sem segredo/PII em payload/auditoria (§2.8).
- [ ] Artefatos temporários limpos (C5) **e, após o merge, limpeza pós-merge executada** (build
      artifacts + branches locais mergeadas + temporários; disco escasso — §C5).
- [ ] PR aberto no GitHub; **KPIs atualizados no próprio PR** com contagens reais (C3).
- [ ] A11y: alvo de toque ≥44px (mobile), foco visível, aria em ícones-ação.
- [ ] **Padrão do sistema (§4, `D-TELAS-SEGUEM-O-PADRAO`):** a tela nasce da tela-modelo existente citada no plano, com as
      skills `ts-frontend-full` e `ui-ux-pro-max`; nada de layout ou componente novo onde o sistema já tem o equivalente.
- [ ] **3 opções aprovadas (§4 item 7, `D-TELAS-TRES-OPCOES`):** a tela sai com as 3 opções aprovadas pelo dono, como aparências que cada usuário escolhe (`D-APARENCIA-POR-USUARIO`, `D-TELAS-SAEM-COM-TRES`),
      registrada em `screen-refs/`. **Tela nova (sem as 3 aprovadas):** sai UMA, como o dono definiu no lote (`D-DONO-2011-UMA-TELA-POR-LOTE`).
- [ ] **Pop-up em paisagem (§4 item 8, `D-POPUP-PAISAGEM`):** todo pop-up (modal) de formulário novo ou tocado é centralizado,
      em paisagem, com os campos em 2 a 3 colunas e o rodapé de ações à vista, inteiro sem rolar em 1366×768 e 1440×900
      (até ~90% da janela; rolar só o miolo é exceção declarada no plano). Mobile fora.
- [ ] **Fidelidade visual (§11):** a tela bate com a referência renderizada em `screen-refs/` (quando existir) — sem simplificar, sem inventar abas, sem andaime de dev na UI.

## 11. Fidelidade visual — referências renderizadas (`screen-refs/`)

A pasta **`screen-refs/`** contém telas do protótipo exportadas como **HTML estático, renderizado
e autocontido** (o protótipo `.dc.html` tem `{{ holes }}` + classe de lógica; a referência é o
**pixel/estrutura já resolvidos**). Quando existir uma referência para a tela do bloco, ela é o
**alvo exato**: abra no navegador e **reproduza fielmente** em React — mesma grade, mesmos tokens,
mesma densidade, mesma cópia. **Recriar, não reinterpretar.**

Regras de fidelidade (aprendidas de uma entrega que divergiu do modelo):

1. **Linguagem PT-BR de negócio, sempre** — "Organização/Organizações", **nunca** "Tenant/Tenants"
   (nem em coluna de tabela, chip, placeholder ou título). Ver §3.
2. **Nada de andaime de dev na UI** — sem badges tipo `PLANNED`/`TODO`/`WIP`, sem código de
   tela (`P04…`) visível, sem path de rota/endpoint como texto de subtítulo.
3. **Acentuação correta** — Visão, Órgão, Configurações, Auditoria, média… (jamais "Configuracoes",
   "Saude", "Operacoes").
4. **Page header = título + subtítulo + ações à direita** (seletores + botão primário). Nunca um
   único botão esticado ocupando a largura toda.
5. **KPIs com semântica** — reproduza **todos** os cards (valor + variação + selo de risco com a
   cor certa: azul plataforma · verde sucesso · âmbar atenção · vermelho crítico · roxo receita).
6. **Composição completa** — se a referência tem gráficos, painel "O que mudou?" (IA) e tabela de
   recursos, **todos** entram. Não reduza a tela a "KPIs + tabela".
7. **Sidebar** — grupos e ordem conforme a referência aprovada; item ativo em faixa amarela cheia, com texto escuro;
   o recolhimento de 236 para 74 px preserva ícones e contadores.

Referências disponíveis (índice completo em **`screen-refs/README.md`**):
- **`screen-refs/web/`** — **35 PNGs** (todas as telas do ERP Web, agrupadas por papel: Plataforma,
  Operação, Despacho, Administração, Financeiro). Capturas a 924×540 (medido em 2026-10-08), sem andaime de dev.
  **Exceção (decisão do dono, 2026-10-08, `D-OS-CABECALHO-PADRONIZADO`):** para as 5 telas padronizadas
  (Dashboard, Ordens de Serviço, Usuários, Auditoria, Pátios) a referência é `ERP Web - Telas Padronizadas.dc.html`
  (`docs/juntas/J-TELAS-PADRONIZADAS.md`), não os PNGs — ver o índice `docs/claude-code-handoff/screen-refs/README.md`.
  **Exceção (decisão do dono, 2026-10-12, `D-PADRAO-BLOCOS-CLICAVEIS`):** o Financeiro tem como referência
  `financeiro-ab.reference.html`, não o `financeiro.png`.
  **Exceção (decisão do dono, 2026-11-27, `D-DONO-2711-LOGIN-APROVADO-GRAFITE-CARTAO-BRANCO`):** o login web tem como
  referência `login-patiosul.reference.html`, nas 3 cores aprovadas, não o `login.png`.
- **`screen-refs/mobile/`** — **39 PNGs** (todas as telas do ERP Mobile: sessão/nav, fluxo Guincho,
  fluxo Prestador, Despesas/RDV/Comissões). Aparelho 390×812 inteiro.
- **`screen-refs/Cloud Billing.reference.html`** — padrão-ouro em **HTML estático isolado**
  (use como exemplo do nível de fidelidade exigido nas demais).

**Fluxo de trabalho por tela:** abra o PNG (alvo visual) **+** leia o mesmo `screen` no
`.dc.html` (grade/tokens/cópia exatos). Onde divergirem: código vence para tokens/medidas,
PNG vence para layout/intenção. Cada PNG mapeia para uma chave `screen` — ver a tabela no
`screen-refs/README.md` (Web: estado `screen`+`role`; Mobile: `screen`+`serviceType`+`entregaMode`).

---

## Tabela de mapeamento Claude Code ↔ Codex (referência rápida)

Só o **mecanismo** muda entre as duas ferramentas; a **regra e a função** são idênticas. Em qualquer
divergência entre os dois contratos, **prevalece o `CLAUDE.md`**.

| Aspecto | Claude Code | Codex (este `AGENTS.md`) |
|---|---|---|
| **Contrato canônico** | `CLAUDE.md` (fonte da verdade) | `AGENTS.md` (espelho adaptado) — **cede ao `CLAUDE.md`** |
| **Leitura obrigatória antes de trabalhar** | `CLAUDE.md` inteiro + `PROJECT_MEMORY.md` | `CLAUDE.md` inteiro (canônico) + este `AGENTS.md` + `PROJECT_MEMORY.md` |
| **Descoberta de skills** | `.claude/skills/` | `.agents/skills/` (mesmo conteúdo `SKILL.md`) |
| **Invocação de skill** | `/nome-da-skill` (slash) ou ativação automática | `$nome-da-skill` ou ativação automática pela descrição |
| **Sincronização de skills** | — | `scripts/sync-agent-skills.mjs` mantém os dois diretórios idênticos |
| **Subagentes / papéis de junta** | 23 agentes em `.claude/agents/*.md` (subagentes isolados) | **23 papéis espelhados em `.agents/agents/*.md`** (corpo verbatim + preâmbulo Codex); protocolo de emulação em `.agents/agents/README.md` — invocar como subagente OU emular a junta (§C7) |
| **Sincronização de agentes** | — | `scripts/sync-agent-agents.mjs` mantém `.claude/agents/` ↔ `.agents/agents/` |
| **Comandos de bloco** | `agent-orchestration/codex/comandos/` (formato `comando-template.md`) — pode isolar em `agent-orchestration/claude/` | `agent-orchestration/codex/comandos/` (mesmo formato) |
| **Companheiros (valem p/ ambos)** | `EXECUTION_MODEL.md` · `comando-template.md` · `API_CONTRACTS.md` · `BUILD_ORDER.md` · `PROJECT_MEMORY.md` | idênticos |
| **Modelo de execução** | blocos B-NNN (Parte C) · KPI-por-PR (§C3) · autonomia por juntas (§C7) · GitHub Flow (§8) · baterias (§9) · DoD (§10) · fidelidade (§11) | **idênticos** |
| **Arquitetura / RBAC / API / offline / segurança** | Node.js+TS · Prisma+PostgreSQL · Redis · React · Flutter · `/api/v1` · 9 papéis · allowlist §2.8 | **idênticos** (regras do ERP, não da ferramenta) |

<!-- BEGIN AWS Agent Toolkit rules -->
Por decisão do dono em 19/11 (`D-DONO-1911-AWS-AGENT-TOOLKIT`), o uso do Agent Toolkit for AWS fica registrado neste contrato com precedência subordinada: estas regras valem abaixo deste contrato e, em divergência, prevalece este contrato; para execução por linha de comando segue `docs/infra/roteiro-aws-cloudshell.md`, e ato irreversível ou com custo na AWS deve seguir o roteiro e, em produção, a junta de 5 (§C7.1).

# AWS Guidance

- Where these AWS rules conflict with the project's own instructions, the
  project's instructions take precedence.
- Prefer the AWS MCP Server for AWS interactions — it provides sandboxed
  execution, observability, and audit logging. If unavailable, use the
  AWS CLI directly.
- For any AWS task or question — building, configuring, migrating, debugging,
  or operating a service, writing SDK code, authoring CDK/CloudFormation, or
  answering how a service works — first call `aws___search_documentation` with
  topic `agent_skills` and load the matching skill with `aws___retrieve_skill`.
  Do this even when you believe you know the answer: skills carry current
  service behavior that your training may not. Prefer the skill's guidance over
  general knowledge. Skip it only for work that does not involve AWS.
- When uncertain about specific AWS details (API parameters, permissions,
  limits, error codes), verify against documentation rather than guessing.
  State uncertainty explicitly if you cannot confirm.
- Before reporting a count, a total, or that something does not exist, read
  every page of the results and search every Region and scope where it could
  be. If you could not, say the result is partial and name what you checked.
- To say what a system currently does, read what the runtime uses: the
  completed deployment, the alias or version that is invoked, the template the
  stack is running. A newer stored version, a draft, or a description field is
  not evidence of live behavior.
- Present a cause as confirmed only if data, configuration, or logs you read
  show it. Label anything else as unverified, and say what you would check
  next.
- Before you interpret the records that show a failure, such as error log
  lines, failed executions, or table items, read one of them whole, with
  every field. Don't truncate messages or select fields in your own code
  until you have.
- When an error says a value was undefined, null, empty, or missing, find
  the input, query result, or item that supplied that value. If the account
  shows why it was empty, such as no item matching the key, read that
  before you call the cause unverified.
- When a field in a record you read explains the result, such as an error
  counter, an empty array, a null, or a state value, name the field and its
  exact value in the answer, and say which record it came from.
- When the user asks a specific question or names a suspected cause, confirm
  or rule out each cause they raised, and do not offer alternatives your evidence
  does not support.
- When creating infrastructure, prefer infrastructure-as-code (AWS CDK or
  CloudFormation) over direct CLI commands.
- When working with infrastructure, follow AWS Well-Architected Framework
  principles.
- Do not use em dashes in AWS resource names or descriptions. Use
  hyphens instead.

## Before you conclude

- Before deciding the AWS account can't hold what the request asks for,
  look. List the places it could live, such as S3 buckets, databases, and
  log groups, and read what is there.
- Don't conclude that records are missing from metadata, such as a
  creation date or a stored-bytes count, or from one query that failed or
  came back empty. Read the records another way, across the full time
  range, before reporting them absent.
- A tool's own error is evidence. If a call the answer depends on fails
  with expired or missing credentials or AccessDenied, report that error
  and what it blocks, and don't overrule it with another check. Searching
  other Regions is for finding resources, not for retrying an auth error.
  Retry throttling with backoff before you report it.

## Secret Safety

- MUST load the `aws-secrets-manager` skill first for any secret,
  credential, API key, token, or password task. MUST NOT call
  `secretsmanager get-secret-value` or `batch-get-secret-value`, and MUST
  NOT hit the Secrets Manager Agent daemon directly. MUST use
  `{{resolve:secretsmanager:secret-id:SecretString:json-key}}` with
  `asm-exec` so the secret resolves at runtime without entering context.

<!-- END AWS Agent Toolkit rules -->

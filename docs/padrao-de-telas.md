# PADRÃO DE TELAS — Pátio Sul ERP

> **P1 — este arquivo mora em `docs/padrao-de-telas.md`.** Fonte: o rascunho `PADRAO-DE-TELAS-rascunho-0312` do
> `estudo-padrao-telas-0312` (Claude Opus 5.5, nível menor, declarado; medido em `origin/main` `e54ad80e`),
> **reconciliado com as 12 respostas do dono** de 04/12 (`EM-GLOBAL-padrao-telas-respostas-0412`, P1–P12 — a consolidação
> está na seção 15). Não inventa regra visual: cada linha cita a fonte já aprovada ou o código no ar. Publicado pelo bloco
> **B-PADRAO-00**. Citar este arquivo no `CLAUDE.md` §4/§10 exige o espelho `AGENTS.md` no mesmo PR (P1): a citação fica
> para bloco próprio de governança.
>
> **Componentes e telas aprovados na jornada SEGUEM valendo** (forma, conteúdo e comportamento). O que muda é a COR: os
> componentes aprovados ainda não estão nas cores do Pátio Sul e passam para ela pelos tokens (P5).

## 0. Como usar este arquivo

1. **Comece da tela-modelo, nunca do zero** (`CLAUDE.md` §4 item 1, `D-TELAS-SEGUEM-O-PADRAO`). Lista:
   `frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx`. Painel com lista: a mesma, e a referência
   `docs/claude-code-handoff/screen-refs/financeiro-ab.reference.html` (`D-PADRAO-BLOCOS-CLICAVEIS`). App: a feature mais
   próxima em `mobile/flutter_app/lib/features/` (§5). **Nunca** use como modelo `frontend/src/pages/WorkOrdersListPage.tsx`,
   `pages/WorkOrderDetailPage.tsx`, `pages/WorkOrderFormPage.tsx` (legado sem rota) nem `components/erp` (shell antigo).
2. **Use as skills** `ts-frontend-full` (fazer) e `ui-ux-pro-max` (revisar); no Codex ficam em `.agents/skills/` (§4 item 2).
3. **O plano e o prompt citam a tela-modelo (arquivo) e as skills** (§4 item 4).
4. **Ordem de autoridade** quando houver dúvida: decisão do dono › arquivos-base (`DESIGN_SYSTEM.md`,
   `COMPONENT_LIBRARY.md`, `CLAUDE.md`) › referência aprovada em `screen-refs/` › este arquivo › o código (`CLAUDE.md` §A1).
   **Exceção do dono (03/12 ~21:15 SP): a SIDEBAR que vale é a NOVA, a que está no ar** (seção 1.1); o que referências e
   PNGs antigos mostram de sidebar não vale. O resto já aprovado de tela continua valendo como está.
   **Onde só há PNG antigo (P4), vale o padrão do sistema**: o PNG diz apenas os campos e os gráficos; esqueleto,
   cabeçalho, linha, estados e cor vêm deste arquivo.
5. **Toda tela sai com as três aparências aprovadas**, conforme `D-TELAS-SAEM-COM-TRES` e `CLAUDE.md` §4 item 7. Maquete e tela seguem o processo de aprovação do módulo.
6. **Padronizar é "tela refeita" só se o conteúdo mudar (P10).** Ajuste mecânico — cor por token, componente trocado pelo
   da biblioteca, caminho de import — segue sem lote e sem maquete nova.
7. **Ordem dos blocos (P11):** `B-PADRAO-00` (este arquivo + a catraca) e `B-PADRAO-01` (sidebar nova no console da
   Plataforma) primeiro; depois os módulos; o app por último.

## 1. Esqueleto de página (web)

### 1.1 O shell — sidebar NOVA (a que vale)

Medido no código no ar (PR #663, `D-DONO-2711-SIDEBAR-MODELO-VIDEO`; referência `screen-refs/sidebar-patiosul.reference.html`):

- Montado por `frontend/src/layouts/AppShell.tsx`: `div.ps-palco > div.ps-shell > <Sidebar/> + div.ps-conteudo > div.scrl.ps-conteudo__rolagem > <Outlet/>`.
  **A tela NÃO desenha shell, barra de cima, busca, sino nem menu de aparência** — tudo isso já está na sidebar
  (`CLAUDE.md` §4 da `main`: "sem barra de cima; a busca e o sino ficam na sidebar").
- Componente: `frontend/src/components/shell/Sidebar.tsx` (só desenha; recebe grupos, contadores, quem entrou e ações).
  Painel de vidro grafite solto da borda; **236 px aberta, 74 px recolhida** (`styles/marca.css:442,451`, atributo
  `data-estado="recolhida"`); na recolhida os textos somem, ícones centralizam e o contador continua.
- Item ativo: fundo amarelo cheio `--ps-sb-ativo-fundo #FDC300`, texto `--ps-sb-ativo-texto #1A1A1A`, `aria-current="page"`
  (`DESIGN_SYSTEM.md`, tokens da sidebar; `CLAUDE.md` §11.7 da `main`). Foco amarelo. Alvos de 44 px.
- Cor só por token `--ps-sb-*` (`DESIGN_SYSTEM.md`, "Cor só por token" nas telas da marca).
- Contador: pílula `--ps-sb-contador`; zero não aparece; acima de 99 mostra "99+"; o número exato vai no nome acessível
  (`Sidebar.tsx`, `formatSidebarCount`). Hoje só Notificações e Aprovações têm contador real (`AppShell.tsx:125`).
- Grupos e ordem (do código, `frontend/src/layouts/appSidebarNav.ts:154–236`), por papel, em caixa alta:
  **VISÃO GERAL · OPERAÇÃO · FROTA · GESTÃO · PÁTIOS · TELEMETRIA · ADMINISTRAÇÃO** (admin e gestor veem os 7;
  `dispatcher`, `finance`, `inventory`, `support` recebem subconjuntos). Ícones `lucide-react`, um por item.
- **Tela nova que entra no menu:** acrescenta um `NavItem` em `appSidebarNav.ts` no grupo certo, o caminho em
  `MVP_NAV_PATHS`, e a rota com `PermissionGuard` em `App.tsx`. O kicker do cabeçalho da tela é o NOME DO GRUPO
  (`PageHeader.tsx`: "kicker = GRUPO do menu em caixa alta").
- **Nota:** o console da plataforma (`layouts/PlatformLayout.tsx`) ainda usa a sidebar ANTIGA (navy `#0D1B2A`, ativo azul
  `#2563EB`, cores cravadas). Pela regra do dono de 03/12 ela também deve passar para a nova (a "fatia S2" do
  `B-MARCA-LOGIN-SIDEBAR`, citada no registro do `Sidebar` em `COMPONENT_LIBRARY.md`). Não copie a de lá.

### 1.2 A página — molde tirado da tela-modelo

Container + view pura por aparência (`WorkOrdersPage.tsx`, linhas citadas):

```tsx
// Contêiner: lê a aparência PESSOAL, busca o dado UMA vez, guarda o estado navegável na URL, monta UM modelo.
export function XxxPage() {
  const { appearance } = useScreenAppearance("xxx");                 // l.36 — só se a tela tem as 3 aprovadas
  const { permissions } = usePermissions();
  const { items, status, loading, error, stale, lastUpdatedAt, refresh, context } = useXxx(filtros); // l.45 (service + hook do módulo)
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });   // l.47 — recarrega sozinho, sem botão "Atualizar"
  const state = { tab: readTab(searchParams.get("aba")), target: searchParams.get("alvo"), q: searchParams.get("q") ?? "" }; // l.49–54
  const canCreate = permissions.includes("xxx:create");              // l.116 — a UI só esconde; o backend decide
  const headerActions = (/* Filtrar · Exportar · primário */);       // l.130–167
  const model = { items, status, loading, error, stale, lastUpdatedAt, state, headerActions, /* … */ onRetry: () => void refresh() };
  return appearance === "B" ? <XxxViewB {...model} /> : appearance === "C" ? <XxxViewC {...model} /> : <XxxViewA {...model} />; // l.221
}

// View pura (WorkOrdersViewA.tsx:48–72): a ordem dos blocos é esta.
<div data-aparencia="A">
  <PageHeader kicker="OPERAÇÃO" title="Ordens de Serviço" subtitle="…" actions={model.headerActions} />
  {model.filterCard}                       {/* cartão de filtros, abre pelo botão Filtrar */}
  <XxxStatusStrip model={model} />         {/* faixa "dados desatualizados" ou selo de demonstração */}
  <XxxKpiGrid … pressed={state.target} onFilter={…} />   {/* indicadores que FILTRAM */}
  {falha ? <XxxLoadState status={…} onRetry={…} /> : (
    <div className="…card">
      <Toolbar /> <TargetChip />            {/* abas/busca e o chip do filtro ativo */}
      <XxxTable rows={…} renderSummary={(row) => <Resumo/>} />  {/* linha de 1 altura que abre embaixo */}
      {pager}
    </div>
  )}
</div>
```

Regras do molde: busca UMA vez e troca de aparência não refaz a chamada (comentário de `WorkOrdersPage.tsx:22–30`);
estado navegável na querystring (`?aba=`, `?alvo=`, `?q=`, `?os=`) para outras telas abrirem a lista já recortada;
nenhum número fabricado (D-007: contagem parcial diz o universo — `UniverseNote`).

## 2. Cabeçalho

- **Use `<PageHeader kicker title subtitle actions />`** de `frontend/src/components/patterns` (`D-OS-CABECALHO-PADRONIZADO`;
  `CLAUDE.md` §11.4: "título + subtítulo + ações à direita; nunca um único botão esticado").
- `kicker` = grupo do menu em caixa alta; `title` = o rótulo do item do menu; `subtitle` = uma frase de negócio, nunca rota
  nem endpoint (§11.2).
- `actions`, da esquerda para a direita: botões secundários `.pat-btn` (ex.: Filtrar, Exportar) e por último o primário
  `.pat-btn .pat-btn--primary` com ícone lucide de 15 px (`WorkOrdersPage.tsx:130–167`). Filtrar com filtros ativos ganha
  `.pat-btn--engaged` e o número (`.pat-btn__count`) e diz "N filtros ativos" ao leitor de tela.
- Ação sem permissão: na tela-modelo, **some** (`canCreate` decide se "Nova OS" é desenhado, `WorkOrdersPage.tsx:116,160`).
  Quando a ação existe mas está bloqueada por regra, o bloqueio se explica (`DESIGN_SYSTEM.md`, "blocked states should
  explain why the action is blocked and what resolves it"); ex.: Exportar desabilitado com `title` do motivo (l.150–152).
- Não use `.page-heading` nem copie a marcação `pat-page-header__*` à mão: as duas existem no código (45 e 4 arquivos) e são
  o que este padrão quer eliminar (ver o relatório, seção 2).

## 3. Indicadores (KPIs)

- Componente: `KpiStatCard` (`components/patterns`) em `.pat-kpi-row .pat-kpi-row--4|5|6` (`COMPONENT_LIBRARY.md`).
- **Todo indicador é clicável e FILTRA a lista** (`D-PADRAO-BLOCOS-CLICAVEIS`): `onClick` + `pressed` (publica
  `aria-pressed`), `ariaLabel` "<rótulo>: <n> — filtrar a lista" (`work-orders.shared.tsx:371–420`). Clicar de novo no
  mesmo indicador tira o filtro.
- **Não use `ClickableKpiCard` + `KpiDetailModal`** (pop-up): é o padrão anterior; a OS trocou o pop-up pelo filtro
  ("O pop-up de participação saiu com as aparências (o indicador filtra)", `work-orders.shared.tsx:383`).
- Falha: valor "—" e indicador neutro, não clicável (`degraded`); carregando: cartões-esqueleto (`WorkOrdersKpiGrid`).
- Semântica de cor (§11.5): azul plataforma · verde sucesso · âmbar atenção · vermelho crítico · roxo receita.
- Dinheiro: grade `--6` a 18 px, sem quebra (`COMPONENT_LIBRARY.md`, `.pat-kpi-row--6`).
- O dono gosta de BI nas telas (memória: KPIs clicáveis, gráficos que filtram, tendência): os gráficos da biblioteca
  (`components/charts`: `DayBars`, `ColumnBars`, `CategoryDonut`, `ProportionBars`, `MonthSeriesChart`…) já nascem como
  botões que filtram, com `aria-pressed` (`COMPONENT_LIBRARY.md`).

## 4. Filtro

- O filtro ativo aparece **acima da lista**, num chip nomeado, e **sai com um clique**
  (`D-PADRAO-BLOCOS-CLICAVEIS`): `div.pat-filtro-chip-bar > span.pat-filtro-chip[data-filtro-ativo]` com "Filtro: <nome>" e
  botão `aria-label="Limpar filtro"` com ícone `X` (`work-orders.shared.tsx:548–561`).
- Filtros avançados: botão **Filtrar** no cabeçalho abre o cartão de filtros acima da lista (`WorkOrdersListFilterCard`,
  `.pat-filter-card`), com "Limpar".
- Abas de situação e busca: na barra da lista (`WorkOrdersToolbar`, `.pat-os-tabs`, `.pat-os-search`).
- Filtro mora na URL (`?alvo=`, `?aba=`, `?q=`).

## 5. Lista e detalhe

- Lista: `DenseTable` com `renderDetail` + `expandedKey` (vira `.pat-ab-table`) ou `DenseExpandableRow` direto
  (`components/dense-list`; `COMPONENT_LIBRARY.md`, B-SAN3-12b).
- **Linha de UMA linha de altura, até 44 px, SEM botão de ação** (`D-PADRAO-BLOCOS-CLICAVEIS`; `.pat-ab-row` tem 40 px,
  `styles/app.css:8049–8056`). Texto longo corta com reticências e leva o texto inteiro no `title` (`cellTitle`).
- **Clique, Enter ou Espaço abrem o detalhe logo abaixo**; Escape fecha; **um aberto por vez** (`DenseExpandableRow`).
- No detalhe aberto: as propriedades (`.pat-ab-detail-grid`, rótulo/valor) e as AÇÕES (`.pat-ab-detail-actions`). É ali,
  e não na linha, que ficam Editar, Desativar, Abrir etc.
- Dinheiro: coluna `align: "right"` + `tabular`.
- **Paginação única (P7): o `TablePager` da tela de OS** (com `usePagedRows`). O `DenseListPagination` das
  telas de cadastro é o padrão anterior: sai nos blocos de módulo (03–08), não aqui, e tela nova não o usa.
- **Usuários e Auditoria migram para a linha que abre o detalhe embaixo (P3): sim.** Entram no padrão
  `D-PADRAO-BLOCOS-CLICAVEIS` quando o módulo for trabalhado; até lá ficam congeladas na catraca (§9).
- Página de detalhe própria (ex.: `/work-orders/:id`) continua existindo quando o objeto é grande: o resumo embaixo traz
  "Abrir" (`WorkOrdersViewA.tsx`, "Abrir OS leva à página do detalhe").

## 6. Formulário

**P9 — o que já existe no código vira regra**: cadastro curto em modal, criação longa em página própria e
confirmação com motivo. Além disto valem as regras dos arquivos-base.

- Cadastro e edição curtos: `Modal` de `components/ui` com `Input`, `Select`, `Checkbox`, `PasswordInput`, `Alert` para erro
  do servidor e `Button` (77 arquivos usam `<Modal`; ex.: `modules/registry/customers/components/CustomerFormModal.tsx`).
- Endereço: `CepAddressFields` (`components/patterns`).
- Criação longa: página própria (`/work-orders/new`, `WorkOrderCreatePage.tsx`).
- Confirmação com motivo: diálogo próprio (`RevokeDispatchPrompt`).
- Regras dos arquivos-base: ação destrutiva visualmente distinta e com confirmação; bloqueio explica o porquê e o que
  resolve (`DESIGN_SYSTEM.md`, "Approval and control patterns"); a validação que decide é a do servidor.

## 7. Estados obrigatórios (§7)

Toda tela tem os cinco (web) — seis no app — e nenhum finge dado (D-007):

| estado | web (use) | app (use) |
|---|---|---|
| carregando | esqueleto: `.pat-skel` na linha, `Skeleton` de `components/ui`, cartões-esqueleto nos indicadores | `MobileSkeletonList` |
| vazio | `StatePanel tone="empty"` (com e sem filtro, com a ação de criar quando pode) | `EmptyState` |
| erro | `StatePanel tone="error"` com "Tentar novamente" | `ErrorState` |
| sem acesso | `StatePanel tone="forbidden"` — "Sem permissão para …" + quem procurar | `PermissionBlockedState` |
| dados desatualizados | `StaleDataBanner` (falha em segundo plano mantém a lista) | `StaleDataBanner` |
| offline/sync | — | `OfflineState`, `SyncStatusBanner`, `NetworkStatusBanner` |

Fonte: `WorkOrdersLoadState`/`WorkOrdersStatusStrip` (`work-orders.shared.tsx:259–324`), `mobile/flutter_app/lib/shared/ui/erp_components.dart`.
**Desde o B-PADRAO-00:** `StatePanel` e `StaleDataBanner` moram NA BIBLIOTECA, em
`frontend/src/components/patterns/` — exportados pelo barrel `components/patterns/index.ts` e registrados no
`COMPONENT_LIBRARY.md`. O caminho antigo `modules/work-orders/components/` não existe mais e não tem shim: nenhum import
pode apontar para ele (a guarda T-07 de `tests/padrao-telas-catraca.test.ts` afirma). Nenhuma aparência mudou: o conteúdo
dos dois arquivos é o mesmo, só o caminho.
Modo demonstração: selo "Dados demonstrativos" (`StatusPill`).

A catraca acusa `EmptyState`, `ErrorState` e títulos do §7 escritos fora dos atributos de
`StatePanel` e `StaleDataBanner`. Login, troca de senha e seleção da organização são anteriores ao shell.
Nessas rotas valem as checagens de cor e de componente local.

## 8. Aparências

- **P2 — tela nova sai com três aparências aprovadas** (§0, item 5; decisão posterior `D-TELAS-SAEM-COM-TRES`).
- Tela com as 3 aprovadas (`screen-refs/*-3opcoes.reference.html`): contêiner + `XxxViewA/B/C` puras, a aparência vem de
  `useScreenAppearance("<chave>")` e a chave entra em `modules/appearance/appearance.registry.ts` (12 chaves hoje), com o
  padrão A (`D-APARENCIA-POR-USUARIO`, `D-APARENCIA-RESPOSTAS`).
- A escolha é PESSOAL: guardada no navegador por organização e usuário (`techsol.aparencia.<org>.<usuário>`); telas da
  plataforma usam `techsol.aparencia.plataforma.<usuário>` (`appearance.storage.ts`).
- O seletor fica na sidebar (`AppearanceMenu`, encaixe `appearance` do `Sidebar`). A tela não desenha seletor.
- `data-aparencia="A|B|C"` no elemento raiz da view (`WorkOrdersViewA.tsx:48`).
- Tela nova: obter aprovação das três aparências antes da entrega (`D-TELAS-SAEM-COM-TRES`).
- App: `core/appearance/app_appearance.dart` (3 chaves: `localizacao-consentimento`, `execucao-guincho`, `detalhe-os`),
  views em `features/<x>/ui/aparencias/`.
- **Cores do sistema** (Grafite/Branca/Preta, `data-tema`) são outra coisa: valem hoje só no login
  (`DESIGN_SYSTEM.md`, "As três cores").

## 9. Tokens (só os que existem — `frontend/src/styles/tokens/tokens.css`)

- Texto: `--text-xs .75rem` · `--text-sm .875rem` · `--text-md 1rem` · `--text-lg 1.125rem` · `--text-xl 1.25rem` ·
  `--text-title 1.5rem`; cores de texto `--text-primary`, `--text-strong`, `--text-secondary`, `--text-muted`, `--text-inverse`.
- Espaço: `--space-2 … --space-32` (2, 4, 6, 8, 10, 12, 16, 20, 24, 32 px). Raio: `--radius-4/6/8`. Sombra:
  `--shadow-surface`, `--shadow-overlay`. Fonte: `--font-sans` (Inter), `--font-mono`.
- Superfície e borda: `--surface-page/-shell/-panel/-panel-muted/-raised`, `--border-subtle/-strong/-critical`.
- Estado (semântico, `DESIGN_SYSTEM.md`): `--color-status-success|warning|danger|info|pending|escalated|draft|scheduled|service|reconciled|audit|exception`.
  Gráfico: `--color-chart-inflow|outflow|neutral`.
- Marca e sidebar: `--ps-*` e `--ps-sb-*` (tabelas do `DESIGN_SYSTEM.md`). Conteúdo do shell: `--ps-conteudo-fundo #F7F7F5`.
- **Regra (P5): cor só por token em TUDO.** Tamanho de fonte e espaço também saem de token ou de classe da
  biblioteca (`.pat-*`, `.ui-*`). Escrever hex solto é proibido (`DESIGN_SYSTEM.md`). Tela nova já nasce assim; as
  existentes migram para a paleta Pátio Sul nos blocos de módulo (`D-DONO-2511-MARCA-TELAS-AZUIS-PELOS-TOKENS`).
- **P12 — catraca no `npm test` (B-PADRAO-00):** `tests/padrao-telas-catraca.test.ts` recomputa o censo de
  `frontend/src` e compara com o congelado em `tests/fixtures/padrao-telas-telas-fora.json` e
  `tests/fixtures/padrao-telas-cores.json`, gerados por `scripts/padrao-telas-census.mjs` (por SCRIPT, nunca à mão).
  A lista **só diminui**: rota nova fora do padrão, código de estado a mais em rota congelada, arquivo novo com hex, valor
  de hex novo ou contagem de hex maior reprovam; entrada congelada cuja rota/arquivo sumiu também reprova (remova a
  entrada no mesmo PR). O censo de cores é por VALOR normalizado (`#FFF` conta como `#ffffff`), então trocar um hex por
  outro mantendo a contagem é acusado. Piso anti-vacuidade: `rotasTotal` e `arquivosTotal` atuais não podem ficar
  abaixo do congelado.
  Na lista, só com `desatualizado`: `/patios/processos/qr/:code`. Ela localiza o processo pela etiqueta e redireciona ao
  dossiê, sem nunca mostrar dado guardado, então a faixa de dados desatualizados não se aplica. A guarda não tem outro
  meio de declarar isso; cabeçalho, vazio, erro, sem acesso e carregando seguem cobrados.
- O que a catraca CONGELA sem julgar: a API da biblioteca que ainda recebe hex (`KpiStatCard` `iconColor/iconBg`,
  `StatusPill` `bg/fg`, `KpiStatTag`), o hex inline do `StatePanel` (23 ocorrências em 10 valores) e `styles/app.css`.
  Migram em bloco próprio; até lá a contagem só pode cair. A catraca é triagem TEXTUAL (sinal no fecho da tela), não prova
  de renderização: o aceite visual continua pelo Claude (`ui-ux-pro-max`).
- Os vermelhos não se unificam por conta própria (`DESIGN_SYSTEM.md`).

## 10. Componentes obrigatórios por situação

| situação | use (web) | não use |
|---|---|---|
| cabeçalho | `PageHeader` | `.page-heading`, `pat-page-header__*` à mão, título por `style` |
| indicador | `KpiStatCard` com `onClick`+`pressed` em `.pat-kpi-row--N` | `ClickableKpiCard`/`KpiDetailModal`, `KpiCard` de `components/erp` |
| filtro ativo | `.pat-filtro-chip-bar` + `.pat-filtro-chip` (molde `TargetChip`) | filtro invisível |
| lista | `DenseTable` com `renderDetail` ou `DenseExpandableRow` | coluna "Ações" com botões; `Table` de `components/ui` em lista nova |
| situação/selo | `StatusPill` (com `icon` quando a referência desenha ícone) | selo local com CSS novo |
| estados | `StatePanel`, `StaleDataBanner`, `Skeleton` | texto solto "Carregando…" |
| colunas visíveis | `ColumnSelector` + `columnVisibility` | guarda própria |
| gráfico | `components/charts` (SVG inline, PD-004) | biblioteca de gráfico nova (dependência nova = junta de 5) |
| ícone | `lucide-react` (15–16 px em botão, `aria-hidden`) | outra biblioteca |
| formulário | `Modal`, `Input`, `Select`, `Checkbox`, `PasswordInput`, `Alert`, `Button` de `components/ui`; `CepAddressFields` | — |
| shell | nada: o `AppShell` já monta | `Sidebar`/`Topbar` de `components/erp` |

Componente novo só quando não há equivalente, e nasce NA biblioteca com registro no `COMPONENT_LIBRARY.md` (§4 item 3).

Use a peça da biblioteca no lugar de uma declaração local com seu nome. A catraca também conta
as constantes de estilo de módulo aplicadas a `style`, diretamente ou por espalhamento.

## 11. Textos e acentos

- PT-BR de negócio; "Organização", nunca "Tenant"; perfil, contexto, permissões no lugar dos termos técnicos (§3, §11.1).
- Acentuação correta (§11.3). Rótulos do menu e títulos como no `appSidebarNav.ts` (ex.: "Ordens de Serviço",
  "Fechamento do mês", "Custo da nuvem").
- Nada de andaime de dev: `PLANNED/TODO/WIP`, código de tela, rota ou endpoint como texto (§11.2).
- Cabeçalho de coluna da lista padronizada em CAIXA ALTA ("CÓDIGO", "SITUAÇÃO"; `WorkOrdersViewA.tsx:39–45`).
- Medido em 03/12: 0 ocorrências de termo técnico ou palavra sem acento na UI web — manter assim.

## 12. Acessibilidade

- Foco visível em todo clicável (`.pat-ab-row:focus-visible`, foco amarelo na sidebar); indicador e gráfico com
  `aria-pressed`; linha com `aria-expanded`; item ativo com `aria-current="page"`.
- Ícone-ação com `aria-label`; ícone decorativo `aria-hidden` (§10 DoD).
- **Altura da linha (P6): 48 px no app, até 44 px na web.** Alvo de toque: web 44 px nos controles da
  sidebar; app ≥ 44 px (§10 DoD), com o kit do app em 48 px (`MobileExpandableRow`, `MobileDangerOutlineButton`).
- Estado nunca só pela cor (`RequirementChecklist`: o estado também em texto `.sr-only`).
- Número exato no nome acessível quando o visual abrevia ("99+", contagem parcial com o universo).

## 13. App (Flutter)

- Casca: `ErpScaffold` (`shared/ui/erp_scaffold.dart`) com a barra de baixo fixa **Início · OS · Mapa · Finanças · Perfil**
  (`MobileBottomNav`). Tela de pré-sessão (splash, login, troca de senha) fica fora da casca.
- Cabeçalho: `MobileNavyHeader` no Início; `MobileScreenHeader` branco nas telas internas (`erp_scaffold.dart:40–41`).
- Cartão de OS: `MobileOsCard` com `accentColor` (a faixa de status), pílulas `MobilePill` de prioridade/situação.
- Lista que abre: `MobileExpandableRow` (48 px, sem botão na linha, um aberto por vez — `D-PADRAO-BLOCOS-CLICAVEIS`).
- Indicador que filtra: `MobileStatTile` com `onTap` + `selected`.
- Barra de ação fixa: `MobileStickyBar`. Estados: seção 7. Tema: `shared/theme/erp_mobile_theme.dart` (`ErpMobileTheme.*`),
  nunca `Color(0x…)` solto na feature.
- Offline-first: escrita vai para a fila local; a tela mostra pendência de sync (§6; `SyncStatusBanner`).
- Kit completo e testes: `COMPONENT_LIBRARY.md`, "Registro — componentes Flutter".
- **Marca Pátio Sul no app (P8): em bloco próprio**, com maquete do Claude, DEPOIS dos blocos web. Até lá o app segue o
  tema `erp_mobile_theme.dart` e a cor migra pelos tokens do tema, nunca por `Color(0x…)` solto na feature.

## 14. Checklist de aceite (o revisor confere por comando, na ref do PR)

Troque `<tela>` pelos arquivos da tela (página + views + componentes do módulo). Cada linha: o comando e o esperado.

1. Tela-modelo e skills citadas no plano: `grep -nE 'WorkOrdersPage|tela-modelo' <plano>` e `grep -nE 'ts-frontend-full|ui-ux-pro-max' <plano>` → ≥ 1 cada.
2. Cabeçalho da biblioteca: `grep -l '<PageHeader' <tela>` → ≥ 1; `grep -nE 'className="page-heading|pat-page-header__' <tela>` → 0.
3. Indicador filtra, sem pop-up: `grep -nE 'ClickableKpiCard|KpiDetailModal' <tela>` → 0; se há `KpiStatCard`, `grep -n 'pressed' <tela>` → ≥ 1.
4. Chip que sai com um clique: `grep -n 'pat-filtro-chip' <tela>` e `grep -n 'Limpar filtro' <tela>` → ≥ 1 (se a tela filtra).
5. Linha sem botão que abre embaixo: `grep -nE 'renderDetail=|<DenseExpandableRow|renderSummary=' <tela>` → ≥ 1; `grep -nE 'key: "actions"|header: "(Ações|AÇÕES)"' <tela>` → 0.
6. Estados: `grep -nE 'tone="(empty|error|forbidden)"|<StaleDataBanner|pat-skel|<Skeleton' <tela>` → os 5 presentes (ou justificativa escrita do que não se aplica).
7. Aparências (só se a tela tem as 3 aprovadas): `grep -n 'useScreenAppearance("' <tela>` → 1; a chave aparece em `appearance.registry.ts`; existem `View{A,B,C}`.
8. Cor e tamanho por token: `git diff <base>..<head> -- <tela> | grep -E '^\+' | grep -oE '#[0-9a-fA-F]{6}\b' | wc -l` → 0 linhas novas com hex; `grep -cE 'style=\{\{' ` não cresce. A catraca (P12) já afirma isto no `npm test`: `node scripts/run-backend-tests.mjs tests/padrao-telas-catraca.test.ts` → `# fail 0`.
9. Biblioteca: `grep -nE 'components/erp"' <tela>` → 0; componente novo → linha nova em `COMPONENT_LIBRARY.md` no mesmo diff.
10. Ícones: `grep -nE 'from "(react-icons|@heroicons|@mui/icons|@fortawesome)' <tela>` → 0.
11. Texto: `grep -nE '>[^<{]*\b(Tenant|Configuracoes|Organizacao|Situacao|Usuario|Patio|Servico|Historico)\b' <tela>` → 0; `grep -nE '>\s*(PLANNED|TODO|WIP)\s*<' <tela>` → 0.
12. Menu e rota: item em `appSidebarNav.ts` + `MVP_NAV_PATHS` + rota com `PermissionGuard` em `App.tsx` (`grep -n '<caminho>'` nos três).
13. App: `grep -nE 'Color\(0x' <feature>` não cresce; `grep -n 'ErpScaffold(' <tela>` → 1 (salvo pré-sessão); estados com os widgets de `erp_components.dart`.
14. Visual: conferência na referência aprovada (`screen-refs/`) no navegador, a 1280 e 1440 px, sem rolagem lateral (§11; verificador `checar-3opcoes.cjs` quando é tela de 3 aparências) — feita pelo Claude.

A catraca de telas verifica colunas que desenham ações, inclusive quando uma biblioteca compartilha a coluna.
As quatro referências próprias têm isenção de layout. Estados, peças e cores continuam sujeitos à guarda.
O censo registra hex, `rgb()`, `rgba()`, `hsl()`, `hsla()` e o uso de tokens sem definição.
Use `node scripts/padrao-telas-census.mjs` para regenerar os três arquivos quando remover dívida de uma tela.

## 15. As 12 respostas do dono (P1–P12) — os conflitos do rascunho estão resolvidos

O rascunho de 03/12 terminava com 9 conflitos entre fontes, sem escolher nenhum (§A2). O dono respondeu os 12 pontos em
04/12 (`EM-GLOBAL-padrao-telas-respostas-0412`); esta seção é a consolidação e é o que vale onde o texto acima ainda
deixar dúvida. Conflito novo vai ao dono — não se escolhe aqui.

| # | Resposta do dono | Onde vale neste arquivo |
|---|---|---|
| P1 | O arquivo mora em `docs/`. Componentes e telas aprovados na jornada SEGUEM valendo (forma, conteúdo, comportamento); o que muda é a COR, que passa à paleta Pátio Sul pelos tokens. Citar no `CLAUDE.md` §4/§10 exige o espelho `AGENTS.md` no mesmo PR. | cabeçalho; §9 |
| P2 (histórico, superado por `D-TELAS-SAEM-COM-TRES`) | NÃO entregar as 3 aparências: com a entrega apertada o dono aprovou uma tela e seguiu. Usuários, Auditoria, Estoque, Despachos e Atendimento do prestador ficam com a do ar. Tela sai com UMA aparência aprovada, lote com 1 tela por módulo (`D-DONO-2011-UMA-TELA-POR-LOTE`). | §0 item 5; §8 |
| P3 | Usuários e Auditoria passam à linha que abre o detalhe embaixo: **sim**. | §5 |
| P4 | Onde só há PNG antigo, vale o padrão do sistema (o PNG só diz campos e gráficos); sidebar = a nova. | §0 item 4; §1.1 |
| P5 | Cor só por token em tudo; tela nova já nasce assim; trava contra hex novo; as existentes migram nos blocos. | §9 |
| P6 | Linha: **48 px no app, até 44 px na web**. | §5; §12 |
| P7 | Paginação única: o `TablePager` da tela de OS. | §5 |
| P8 | Marca Pátio Sul no app em bloco próprio, com maquete do Claude, depois dos blocos web. | §13 |
| P9 | Formulário: escrever como regra o que já existe (modal curto, página longa, confirmação com motivo). | §6 |
| P10 | Padronização é "tela refeita" só se o conteúdo mudar; ajuste mecânico segue sem lote. | §0 item 6 |
| P11 | Ordem: `B-PADRAO-00` (arquivo + trava) e `B-PADRAO-01` (sidebar nova na Plataforma) primeiro, depois módulos, app por último. | §0 item 7 |
| P12 | Trava no `npm test`: lista congelada das telas fora do padrão, só diminui. | §9; §14 item 8 |

**Notas (não são conflito):** as referências `*-3opcoes` e os PNGs de `screen-refs/web/` desenham a sidebar antiga (navy,
ativo azul; medido: `#0D1B2A` presente e `#FDC300` ausente em `ordens-de-servico-3opcoes`, `financeiro-ab`,
`usuarios-3opcoes` e `cheques-3opcoes`; o contrário em `sidebar-patiosul`). Vale a nova (regra do dono de 03/12); ninguém
"corrige" a referência.

**Tokens velhos de layout** (`--layout-sidebar: 248px`, `--layout-topbar: 64px`): ainda são usados por `styles/app.css`
(l.208 e l.220, medido) e por isso NÃO são removidos aqui — a remoção é de um bloco de tokens/shell próprio (Q1 = A do
plano B-PADRAO-00, `D-DONO-0712-PADRAO00-Q123-A`).

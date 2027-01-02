# ERP Techsolutions — Component Library

## Purpose
Initial shared component library for React and Flutter, aligned with the ERP Techsolutions design system and the operational mission of preserving clarity, execution speed, traceability, and continuity across modules.

## Layers
### Tokens
- color tokens
- typography tokens
- spacing tokens
- border radius tokens
- elevation tokens
- status tokens
- approval-state tokens
- audit and exception tokens

### Primitives
- text
- icon
- button
- input
- checkbox
- radio
- switch
- select
- date picker
- time picker
- divider
- avatar
- tooltip

### Composites
- search bar
- filter bar
- data table
- summary card
- KPI card
- timeline row
- approval panel
- audit row
- tenant switcher
- role badge
- permission summary
- attachment block
- evidence capture block
- blocked-state banner
- escalation summary panel

### Domain components
- work order header
- work order execution checklist
- field visit timeline
- inventory movement card
- approval chain panel
- billing status panel
- tenant policy summary
- authentication context banner
- exception / escalation card
- service SLA indicator
- approval decision card
- evidence review panel
- active-tenant context bar

### Page sections
- dashboard overview section
- module header with contextual actions
- list-detail layout
- approval inbox section
- audit explorer section
- field execution section
- finance summary section
- tenant administration section
- blocked or pending resolution section

## React priorities
1. app shell and navigation
2. auth context wrappers
3. dashboard and module layout primitives
4. table, filters, and status components
5. approval and audit components
6. work-order and field-service domain components
7. tenant context, permission, and exception surfaces

### Registro — componentes React na biblioteca (por bloco)
- `AddressSuggestInput` (`frontend/src/components/patterns/AddressSuggestInput.tsx`, B-AWS-F4/F7) — campo de endereço com sugestão enquanto se digita (combobox com lista, teclado e toque): pede a partir do tamanho mínimo, cancela o pedido anterior e descarta resposta de outra pessoa ou organização. `suggest={false}` (quem não tem `geographic:read`) vira o campo de texto comum, sem pedido e sem aviso. Usado no formulário de Ordem de Serviço.
- `Sidebar` (`frontend/src/components/shell/`, B-MARCA-LOGIN-SIDEBAR, fatia S1) — app shell and navigation: a sidebar da marca Pátio Sul ERP, painel de vidro grafite solto da borda, sem barra de cima (`screen-refs/sidebar-patiosul.reference.html`). SÓ DESENHA: recebe prontos os grupos (`label`, `path`, ícone), os contadores (`{ value, unit }` por rota; zero não aparece, "99+" acima de 99, o número exato no nome acessível, também na recolhida), quem entrou (nome da sessão, ou o perfil), o estado recolhido e as ações (recolher, sair); e tem encaixes para a busca (`onOpenSearch`), o sino (`bell`) e o gatilho de aparência (`appearance`), que ficam na linha abaixo do cartão da conta. O cartão leva a foto (`photoUrl`) ou as iniciais e uma única engrenagem (`settingsHref`, "Minhas configurações", B-CONFIGURACOES-USUARIO). Um único `nav` com nome, itens como link com `aria-current="page"` no ativo (`activeSidebarPath`), um único botão "Recolher menu"/"Expandir menu" com `aria-expanded`, 236 e 74 px pelo atributo `data-estado`, alvos de 44 px, foco amarelo, "Sair" fora das listas. Cor só por token fixo (`.ps-sb…` em `styles/marca.css`). Usado pelo `AppShell`; o console da plataforma passa a usá-lo na fatia S2.
- `DenseExpandableRow` (`frontend/src/components/dense-list/`, B-SAN3-12b) — linha de uma altura que abre o detalhe logo abaixo, no padrão `D-PADRAO-BLOCOS-CLICAVEIS`: sem botão na linha, clique/Enter/Espaço alternam, Escape fecha; texto longo corta com reticências e leva o texto inteiro no `title`. `expandable=false` remove foco, eventos, chevron, `aria-expanded` e detalhe (padrão: `true`). Usa as classes `.pat-ab-row`/`.pat-ab-detail-row` que já existem.
- `DenseTable` com `renderDetail` + `expandedKey` (+ `cellTitle`, coluna `width`) (B-SAN3-12b) — vira a lista `.pat-ab-table` do mesmo padrão, um detalhe aberto por vez; `isRowExpandable` torna linhas específicas inertes (padrão: todas expansíveis) e `detailColumnWidth` ajusta a coluna terminal (padrão: 40); sem `renderDetail` nada muda para quem já a usa.
- `KpiStatCard` com `pressed` (B-SAN3-12b) — indicador que FILTRA: com `onClick`, publica `aria-pressed` (bloco clicável que leva à lista filtrada).
- `.pat-kpi-row--6` (CSS, B-SAN3-12b, E3) — grade de 6 indicadores ao lado de `--4`/`--5`; o valor do `KpiStatCard` fica a 18 px (15,5 px até 1340 px), sem quebra e com reticências, para que o dinheiro caiba inteiro a 1280, 1366 e 1440 px (números da opção A do Financeiro). As outras telas seguem a 27 px.
- `DenseTable` com `renderDetail` + coluna `align: "right"`/`tabular` (CSS, B-SAN3-12b, E3) — a lista `.pat-ab-table` passa a alinhar à direita e tabular as colunas de dinheiro, espelhando `.dense-table` (`.pat-ab-table th.dense-col-right`, `.pat-ab-row td.dense-col-right`, `…dense-col-tabular`).
- `BalanceBridge` (`frontend/src/components/charts/`, B-SAN3-12c) — ponte SVG inline do saldo por conta; recebe abertura, entradas, saídas e saldo literal já calculados pelo servidor. Entradas/Saídas são filtros acessíveis por clique, Enter e Espaço, com hover e foco visível na faixa da coluna (`.ui-balance-bridge__hit`) e estado pressionado; `labelFormat` opcional encurta o rótulo sobre a barra sem mudar o texto acessível; ausência de qualquer valor vira estado indisponível.
- `ReconcileDonut` (`frontend/src/components/charts/`, B-SAN3-12c) — rosca SVG inline com segmentos disjuntos: conciliados sem ressalva, ressalva de valor, ressalva de data e a conciliar. O total conciliado inclui ressalvas; inconsistência/ausência falha fechado. A legenda é composta por botões de filtro (`.ui-reconcile-donut__item`: rótulo, trilho proporcional e contagem) com `aria-pressed`, hover e foco visível.
- `DayBars` (`frontend/src/components/charts/`, B-SAN3-12c) — barras acionáveis de movimento diário vindas do agregado (`.ui-day-bars__day`: dia da semana, número, barras, contagem e pendências), com hover, foco visível e destaque de hoje e do fim de semana; com `rangeDates`, todo dia do período vira coluna e o dia sem bucket mostra "—", sem valor nem barra: ausência nunca vira zero.
- `ColumnBars` (`frontend/src/components/charts/DayBars.tsx`, B-SAN3-12c) — colunas acionáveis que filtram a lista (meses da conta, faixas de idade das pendências): número literal opcional, barras por tom (`inflow`, `outflow`, `age-*`; e `agenda-*` desde o B-APAR-OS, as faixas da agenda de Ordens de Serviço) e rótulo, com `aria-pressed`, hover e foco visível. A escala é geometria; número ausente vira "—" e não desenha barra.
- `CategoryDonut` (`frontend/src/components/charts/CategoryDonut.tsx`, B-APAR-OS) — rosca SVG inline de até 5 categorias genéricas (cor e rótulo por segmento) com número central; a legenda é composta por botões que filtram (`.ui-category-donut__item`, `aria-pressed`, hover e foco visível). Contagem inválida ou mais de 5 categorias falha fechado ("Contagem indisponível"), nunca zero. Nasceu porque o `ReconcileDonut` é preso à semântica de conciliação.
- `ScatterPlot` (`frontend/src/components/charts/ScatterPlot.tsx`, B-ASS-10b) — dispersão SVG inline de pontos genéricos `{ key, x, y, tone, ariaLabel, label? }` com linhas-guia pela origem (`{ slope, label, tone }`, ex.: custo = 100 % e 80 % da assinatura) que pintam as faixas entre elas. Cada ponto é botão (`.ui-scatter__point`, Tab, Enter/Espaço, `aria-pressed`, anel de foco visível); ponto sem x vai para a faixa à esquerda (`nullLaneLabel`). A cor vem do tom que o chamador passa (a regra é do servidor); o texto de escala dos eixos é calculado no componente e marcado `data-escala`. Sem ponto desenhável → "Sem dados para comparar.". Nasceu na aparência B do Cloud Billing (`screen-refs/platform-cloud-billing-3opcoes.reference.html`).
- `StepBridge` (`frontend/src/components/charts/StepBridge.tsx`, B-ASS-10b) — ponte em degraus SVG inline: `steps[{ key, label, value, kind: "start" | "minus" | "end", displayValue, tone?, note? }]`. O valor final é o literal recebido (`displayValue`); a soma dos degraus é só geometria e nunca vira texto. Cada degrau é botão que filtra (`.ui-step-bridge__step`, `data-alvo` = a `key`, `aria-pressed`, hover e foco visível na faixa); qualquer valor ausente → "Margem indisponível.". Nasceu na aparência C do Cloud Billing; o `BalanceBridge` continua como está (`P-ASS10B-PONTE-UNICA`).
- `KpiStatCard` com `footer` (B-ASS-10b) — rodapé opcional no fim do card (`.pat-kpi__footer`), para a tendência (`Sparkline`) dos indicadores grandes da aparência B do Cloud Billing; sem a prop, o card rende igual a antes.
- `MonthSeriesChart` (`frontend/src/components/charts/MonthSeriesChart.tsx`, B-ASS-10b) — série de meses SVG inline em 3 modos: `lines` (duas linhas com a faixa da diferença entre elas), `bars` (duas barras por mês) e `margin` (uma coluna por mês, verde ou vermelha, com o valor e o % em cima). Pontos `{ key, label, sublabel, a, b, state, ariaLabel, topLabel?, topSubLabel? }`: a tela passa só geometria (`a`, `b`) e os textos já formatados. Todo mês é botão (Tab, Enter/Espaço, `aria-pressed`, hover e foco visível) e nenhum é retirado: com `a` e sem `b`, o segundo valor é tracejado (na `margin`, o mês `ok` sem `a` — assinaturas sem custo — desenha a coluna tracejada); mês com falha ou sem dado não desenha barra e diz isso no texto acessível. O EIXO (escala em reais, a forma curta da referência) é calculado no componente e cada `<text>` de escala é marcado `data-escala`. Nasceu nas 3 aparências do Cloud Billing ("Assinaturas × custo · 6 meses", "6 meses: assinaturas, custo e margem", "Margem mês a mês").
- `ProportionBars` e `ProportionBar` (`frontend/src/components/charts/ProportionBars.tsx`, B-ASS-10b) — barras horizontais de proporção: `ProportionBars` é a lista de linhas-botão que filtram (`{ key, label, value, displayValue, color }`, `aria-pressed`, `data-alvo`, hover e foco visível; o tamanho usa o valor absoluto; valor ausente → barra vazia); `ProportionBar` é a mini-barra inline de uma célula (valor em relação a `max`, com piso visível). A tela passa só geometria e o texto formatado; a proporção nasce no componente. Nasceu no Cloud Billing ("Para onde vai o custo", "Maior custo por organização", a coluna "%" e o "Peso no custo").
- `UsagePie` e `UsageBadge` (`frontend/src/components/charts/UsagePie.tsx`, B-ASS-11) — pizza CHEIA (raio interno 0), SVG inline, do uso contra o limite contratado: o limite é a pizza inteira, a fatia azul é o que está em uso e a clara o que está disponível. A legenda é sempre "<usado> de <limite> <unidade>" (com `emphasis`, o número em uso em destaque) e, com `rows`, traz as barras de em uso e disponível (`.ui-usage-pie__item`). Acima do limite a pizza fica inteira na cor crítica, com o selo "Passou do limite" e a frase "acima da franquia — o excedente será cobrado"; o excedente nunca aparece em número. Sem medição (`pending`), "— de <limite>" e o selo "Em estimativa". Nenhuma propriedade de dinheiro; limite 0 não divide por zero; números em pt-BR. Nasceu a partir do `ReconcileDonut` porque a franquia é um todo de 100% e a rosca é de categorias. O selo (`UsageBadge`) é export à parte porque a referência o põe no cabeçalho do cartão, e é o `StatusPill` com ícone.
- `StatusPill` com `icon` (`frontend/src/components/patterns/StatusPill.tsx`, B-ASS-11, REV576-04) — variante opcional do selo de status: o ícone (12 px, `.pat-pill__icon`, escondido do leitor de tela) vem antes do rótulo, no lugar do ponto, para os selos que a referência aprovada desenha com ícone (na Minha assinatura: "Passou do limite", "Em estimativa", "Medição antiga", "Em dia", "Em atraso" e o período). Sem `icon`, o HTML é byte a byte o de antes (testes da variante em `frontend/tests/ass-11-usage-pie.test.tsx`), e quem já usa o selo não muda. Nasceu porque a tela tinha criado um selo local com 4 classes novas.
- `.pat-os-tab:hover` (`frontend/src/styles/app.css`, B-SAN3-12c) — nas aparências B e C do Financeiro (`.financeiro-b`, `.financeiro-c`), as abas do padrão escurecem o texto ao passar o ponteiro, sem mudar o estado de repouso nem o ativo. As outras telas que usam `.pat-os-tabs` não mudam.
- `RequirementChecklist` (`frontend/src/components/ui/RequirementChecklist.tsx`, B-USERS-ACESSO-SEG) — lista de requisitos que se marcam: cada item é pendente, atendido ou não atendido, com ícone (`Circle`, `CircleCheck`, `CircleX`) e o estado também em texto para o leitor de tela (`.sr-only`), nunca só a cor. Quem calcula o estado é a tela. Nasceu na aparência B da troca de senha (`screen-refs/troca-senha-3opcoes.reference.html`).
- `PasswordStrengthMeter` e `passwordStrength` (`frontend/src/components/ui/PasswordStrengthMeter.tsx`, B-USERS-ACESSO-SEG) — medidor de força de senha só visual (4 barras e "Força: fraca/razoável/boa/forte"; tamanho, maiúscula com minúscula, número e símbolo), escondido do leitor de tela; não bloqueia e não é regra: quem decide a senha é o servidor. Aparência B da troca de senha.
- `VehiclePositionEmpty`, `VehicleDrawing` e `VehicleDrawingProvider` (`frontend/src/components/vehicle-drawing/`, D-DONO-2712-FOTOS-LEGENDA-E-DESENHO) — lugar de uma posição de foto do veículo sem foto para mostrar: o desenho de contorno do app daquela posição (frente, traseira, laterais) no tipo do veículo, a legenda e "Sem foto" ou "Foto não disponível". Posição sem desenho no app mostra só o texto, sem moldura. Nunca é botão nem conta como foto. O tipo vem do cadastro, uma vez, pelo `VehicleDrawingProvider`; os 24 arquivos são cópia dos do app, conferida por teste.
- `StepList` (`frontend/src/components/ui/StepList.tsx`, B-USERS-ACESSO-SEG) — indicador de etapas: lista ordenada em que cada etapa está atual (`aria-current="step"`), feita (✓, selo com "etapa concluída" para o leitor de tela e uma ação opcional no cabeçalho, com `.ui-steps__action`) ou futura (conteúdo escondido, título e nota opcionais). Aparência C da troca de senha; no app de campo, o mesmo desenho do `WorkOrderStepper`. O campo de senha dessas telas é o `PasswordInput` que já existia na biblioteca.
- `ColumnSelector` e `columnVisibility` (`frontend/src/components/dense-list/`, B-LEG-M01-02) — seletor de colunas visíveis (o "Colunas" que a Conferência de Remunerações já usava: botão secundário pequeno + painel de caixas de seleção, com atalhos de visão opcionais) e a guarda da escolha POR USUÁRIO no navegador (`techsol.colunas.<organização>.<usuário>`, molde da aparência pessoal: try/catch, cópia em memória, lixo descartado). Colunas travadas (identificação, ações) nunca somem.
- `StatePanel`, `StatePanelAction` e `StatePanelTone` (`frontend/src/components/patterns/StatePanel.tsx`, B-PADRAO-00) — ficha única dos estados §7 (erro, sem acesso, vazio, não encontrada): card branco com borda e raio 13, círculo de 60 px com o ícone do estado, título 16/800, detalhe 13 e ações em botão cheio (`StatePanelAction`, primário ou secundário, medida do protótipo). Erro ≠ sem permissão por COR e por ÍCONE (alerta × escudo); `data-state` fica no elemento raiz e `role="alert"` só no erro; `embedded` remove borda e raio para o vazio por filtro dentro do card da lista. Morava em `modules/work-orders/components/`, fora da biblioteca, e já era usado por arquivos de outros módulos — veio para a biblioteca SEM mudar props, tons nem medidas (nenhuma aparência muda). Ainda carrega hex inline (23 ocorrências em 10 valores) que migra para token em bloco próprio; a catraca de cores do B-PADRAO-00 (`tests/padrao-telas-catraca.test.ts`) congela essa contagem por valor e ela só diminui.
- `StaleDataBanner` e `formatClockTime` (`frontend/src/components/patterns/StaleDataBanner.tsx`, B-PADRAO-00) — faixa do estado §7 "dados desatualizados": a última atualização em segundo plano falhou, mas o que o operador vê continua válido, então a tela NÃO é trocada pelo erro. `role="status"`, `data-state="stale"`, classes `.pat-banner .pat-banner--warning` que já existem, a hora da última atualização boa (`formatClockTime`, HH:MM, null quando não há data válida) e o botão "Tentar novamente". Zero hex. Veio de `modules/work-orders/components/` para a biblioteca junto com o `StatePanel`, sem mudar nada além do caminho.
- `PrintHoldBanner` e `PrintReading` (`frontend/src/components/patterns/PrintHoldBanner.tsx`, B-LEG-IMP-CONF) — faixa da impressão travada: o papel só sai com a leitura concluída da organização e da filial atuais. Diz o que falta ler (`role="status"`) ou o que não pôde ser lido (`role="alert"`), com "Tentar de novo"; `data-impressao-travada` traz o estado e, com tudo lido, não renderiza nada. Usa as classes `.pat-banner` e `.pat-link` que já existem, sem hex. Nasceu nos impressos do dossiê, da ordem de manutenção, do dano e da liquidação.
- `DetailProp` (`frontend/src/components/patterns/DetailProp.tsx`, B-PADRAO-ONDAS-WEB 0A) — campo de propriedade do detalhe aberto do padrão `D-PADRAO-BLOCOS-CLICAVEIS`: rótulo (`.pat-ab-detail-label`) + valor (`.pat-ab-detail-val`) dentro de `.pat-ab-detail-field`, com `{ label, children }`. Nasceu das cópias locais `function Prop` de Financeiras e Filiais, SEM mudar props, classes nem medidas — a tela rende igual, só passa a importar da biblioteca.
- `FilterChip` (`frontend/src/components/patterns/FilterChip.tsx`, B-PADRAO-ONDAS-WEB 0A) — o chip do filtro ativo acima da lista, que sai com um clique: `{ label, onClear }`, com label `string | null` (nulo não renderiza) e a marcação `.pat-filtro-chip-bar` > `.pat-filtro-chip[data-filtro-ativo=""]` > "Filtro: <label>" + botão "Limpar filtro" com o `X` (11 px, `aria-hidden`). Marcação fiel à cópia canônica `FilterChip` de `dashboard.shared.tsx`.
- `Switch` (`frontend/src/components/ui/Switch.tsx`, B-USERS-CONCESSAO-PAINEL) — interruptor: botão nativo com `role="switch"` e `aria-checked`, título (ícone opcional), descrição ligada por `aria-describedby` e o estado em texto ("Ligada", "Desligada", "Salvando…"), nunca só a cor; alvo de pelo menos 44 px, foco visível, desabilitado com `aria-busy` enquanto a tela salva (`.ui-switch`). Quem grava é a tela (`onToggle`). Nasceu na opção A da concessão da "Visão da organização" na tela de Usuários, porque a web não tinha interruptor na biblioteca (o do editor de checklist é local).
- `SingleDesignNotice` (`frontend/src/modules/appearance/SingleDesignNotice.tsx`, B-CONFIGURACOES-USUARIO F5) — aviso único "Esta tela agora tem um só desenho" das telas de `READY_SCREENS`: aparece só para quem tinha guardado outro desenho e some com "Entendi". Usa o `Alert` e o `Button` que já existiam.
- `CommandPalette` (`frontend/src/components/command-palette/`, D-BUSCA-PADRAO) — o ÚNICO lugar de busca do sistema, na barra lateral (e Ctrl+K): a lista desce presa ao campo, sem janela no meio nem véu, compacta, com o nome inteiro de cada destino; sem título de grupo nem nome de módulo (módulo só quando dois nomes são iguais); o que a pessoa não abre não aparece (`route-access.ts`); setas, Enter, Esc e clique fora. Tela nenhuma cria campo de busca próprio; filtro de lista não é busca. A tela aberta oferece os próprios itens (placa, nome) à mesma busca com `usePaletteSource` (`sources.ts`): usa a leitura de lista que ela já faz, então o recorte de permissão, organização e pátio é o do servidor; escolher abre o detalhe; ao sair da tela a fonte some.
- `PhotoStrip` e `photoStripSummary` (`frontend/src/components/photo-strip/`, D-FOTOS-DESLIZANTES) — o ÚNICO componente para várias fotos: fileira em caixa de altura fixa que anda com o dedo, o mouse ou o teclado, setas nas pontas escondidas no começo e no fim, legenda em cada foto, contagem e quantas faltam, clique abre grande com Anterior/Próxima e arrastar não abre. Foto que falta usa o `VehiclePositionEmpty` (nunca foto de exemplo); só recebe o que o servidor entregou. Sem dependência nova. Primeiro uso: evidências da vistoria (`ChecklistEvidencePhotos`). Aceita `title` (o título à esquerda da contagem) e `group` por item (etapas como Antes e Depois separadas na fileira); a janela grande tem Anterior, Próxima e Fechar. Também usado no detalhe da aba Vistorias de Checklists.
- `KpiStatCard` sem `icon` — indicador só com número, rótulo e dica (blocos da aba Vistorias de Checklists); `ColumnBars` com o tom `done` (colunas de concluídas, cor de informação).

## Flutter priorities
1. app shell and auth context
2. offline-aware list and detail screens
3. work-order execution widgets
4. media/evidence capture widgets
5. status, approval, and sync-state widgets
6. tenant and role-aware navigation blocks
7. blocked-state, retry, and escalation widgets for field execution

### Registro — componentes Flutter na biblioteca (por bloco)
- `MobileExpandableRow` (`mobile/flutter_app/lib/shared/ui/mobile_kit.dart`, B-SAN3-15b; compartilhada entre o B-SAN3-15b e o B-SAN3-17) — a linha de uma altura (`rowHeight` = 48, o alvo de toque do app) que abre o detalhe logo abaixo, no padrão `D-PADRAO-BLOCOS-CLICAVEIS`: sem botão na linha; toque, Enter e Espaço chamam `onToggle`; `Semantics` de botão com o estado aberto; título num `Text` só dele e meta em outro, cortando pelo fim, sem vão e sem estouro; a seta gira e fica azul e o fundo aberto é o azul claro da pílula de informação; `title`, `expanded`, `onToggle` e `detail` obrigatórios, `meta`, `leading` e `trailing` (nunca botão) opcionais. "Um aberto por vez" é da tela. Testes: `test/shared/ui/mobile_expandable_row_test.dart` (K1, K2, K2b, K3 e K4).
- `MobileStatTile` como botão (`mobile_kit.dart`, B-APP-APARENCIA F1) — parâmetros opcionais `onTap`, `selected` e `icon`: com `onTap`, `Semantics` de botão com o estado selecionado, foco visível e Enter/Espaço; com `icon`, o bloco compacto (ícone num círculo no tom, valor curto, rótulo; o `c-tile` da maquete). Sem os três, desenha como antes. Testes: `test/shared/ui/bapp_kit_aparencias_test.dart` (K1, K2).
- `MobileIntroHeader` (`mobile_kit.dart`, B-APP-APARENCIA F1) — a apresentação centrada da opção B da localização: ícone num quadrado azul-claro, título e frase (`#475569`). Teste: K6 (contraste).
- `MobileStatusBlock` (`mobile_kit.dart`, B-APP-APARENCIA F1) — o bloco curto de situação da opção B: rótulo em caixa alta e valor com a bolinha do tom (`PillTone`), botão opcional com `onTap`/`selected`. Testes: K3, K6. Opcional `showDot` (padrão `true`): sem a bolinha, como o "Sua decisão" da B (CV-1 da conferência visual do #583); `valueFontSize` com `mobileStatusBlockFontSize` (13 px, ou até 10,5 px quando a palavra mais longa não cabe: a palavra nunca quebra no meio; teste CV-1b).
- `MobileNoticeBanner` (`mobile_kit.dart`, B-APP-APARENCIA F1, conferência visual CV-4) — a faixa de aviso clara da opção B (o `b-faixa` da maquete): fundo e borda claros do tom (`PillTone`), texto escuro do tom e ícone de 16 px. Teste: CV-4 em `bapp_aparencia_localizacao_test.dart`.
- `MobileStatusCard` (`mobile_kit.dart`, B-APP-APARENCIA F1) — o cartão de situação da opção B: verde (fundo `#ECFDF5`, borda `#A7F3D0`, círculo `success`) só com `success`; senão, o neutro. Testes: K4, K6.
- `MobileDangerOutlineButton` (`mobile_kit.dart`, B-APP-APARENCIA F1) — o botão de contorno no vermelho do tema (`dangerInk`, borda `#FECACA`), alvo de 48 px; o "Revogar consentimento" das opções B e C. Testes: K5, K6.
- `MobileStickyBar` com texto de apoio (`mobile_kit.dart`, B-APP-APARENCIA F2) — `supportingText` e `supportingTextColor` opcionais: a frase centrada acima das ações (a barra da opção B da execução do guincho; âmbar escuro quando a OS está travada). Sem eles, desenha como antes. Testes: GK1, GK2 em `test/features/work_orders/bapp_aparencia_guincho_test.dart`.
- `MobilePhaseTimeline` (`mobile_kit.dart`, B-APP-APARENCIA F2) — a linha do tempo das fases da opção B do guincho: título em caixa alta e nós (`MobilePhaseNode`) com marca de 26 px por `MobilePhaseState` (concluída verde, atual azul, pendente cinza, travada âmbar), fio verde até onde foi feito, pílulas, linha de apoio, progresso e uma peça embaixo; o leitor de tela diz o estado ("concluída", "atual", "pendente"). Testes: GX5, GK2.
- `MobilePhaseCard` (`mobile_kit.dart`, B-APP-APARENCIA F2) — o cartão de fase em meia largura da opção C do guincho: nome em caixa alta e pílula (a pílula desce inteira quando não cabe: a palavra nunca quebra), número grande ("7/12"), progresso (verde completo), linha de apoio com destaque ("na fila"), ou uma frase; o botão curto ("Ver", "Abrir", "Continuar") com o nome inteiro para o leitor de tela; borda azul na fase de agora. Opcional `width` (a largura do cartão, medida por fora do `IntrinsicHeight`): com ela, o selo fica na linha do nome e encolhe até 75 %, ou desce inteiro (CV2-2). Testes: GC1–GC8, GX5, GK2, CV2-2.
- `MobileRequirementList` (`mobile_kit.dart`, B-APP-APARENCIA F2) — a lista do que é preciso ("Para concluir a OS" da opção C do guincho; a troca de senha B reaproveita): `MobileRequirement` com estado atendido, falta, não atendido, informa ou na fila, ícone por estado (trocável) e o estado dito ao leitor de tela ("(feito)", "(falta)", "(não atendido)"). Testes: GC1–GC11, GX5, GK2.
- `MobileShortSteps` (`mobile_kit.dart`, B-GUI-FID1) — os passos curtos acima do botão da barra fixa do check-in (opção A, `checkin-chegada.png`: "Iniciar · Em rota · Cheguei · Serviço · Concluir"): o feito com o visto verde, o de agora azul, o resto cinza; `labels` e `current` obrigatórios; só mostra (não é botão) e o leitor de tela diz o estado ("feito", "atual", "a fazer"). Testes: F7 e as capturas de `test/features/work_orders/bguifid1_detalhe_e_checkin_test.dart`.
- `MobileDashedBorder` (`mobile_kit.dart`, B-APP-APARENCIA F2, conferência visual CV2-4) — a borda tracejada de cantos redondos (`#BFDBFE` por padrão; traço 4, vão 3), desenhada por cima do filho; a linha "Comparar coleta × entrega" da opção B do guincho. Teste: CV2-4.

## Cross-platform rules
- token names should map cleanly across React, Flutter, and Figma
- semantic state names must remain identical
- domain components should preserve the same business meaning even when UI structure differs by platform
- mobile should optimize field execution; web should optimize coordination, administration, and dense operational control
- permission, approval, exception, and audit semantics must remain consistent across platforms
- component naming should make traceability between design, requirements, and implementation easier

## Operational guidance
- component choices should reduce ambiguity in approval, ownership, and next action
- field-service components must support speed, evidence capture, and weak-connectivity realities
- admin and finance components must support dense data, clear states, and audit readiness
- tenant-sensitive and permission-sensitive context should be surfaced explicitly in relevant components

## Follow-up
This library is the baseline. Detailed per-module page/component mapping should be extended by the React and Flutter specialized skills and later decomposed into project documentation when module-level definition matures.

- `AnalyticCard` (`frontend/src/components/patterns/AnalyticCard.tsx`): cartão analítico com título, universo opcional e conteúdo. Extraído da lista de OS; usado por OS e Acervo. Classes `pat-an-card` existentes.


## Montagem com arrastar — `useAssemblyDrag`

`frontend/src/components/useAssemblyDrag.tsx` é a peça comum para inserir itens disponíveis e reordenar itens existentes. Primeiro uso: `ChecklistEditorPage` (Checklists → Montagem → Editar). Não acrescenta pacote nem altera o desenho.

- `enabled` deve reunir permissão, carregamento, disponibilidade do catálogo e trava do domínio; a ação de domínio revalida no drop.
- `positions` enumera os destinos `{ section, beforeId }`; `beforeId: null` significa fim da seção, inclusive vazia.
- `sourceProps({ kind: "available" | "existing", id })` equipa a fonte. Os tipos `application/x-erp-assembly-available` e `application/x-erp-assembly-existing` são distintos. Só um arraste iniciado nesta instância é aceito; texto e arquivos externos não viram itens.
- `targetProps(antes, depois?)` equipa o destino: com dois destinos, a metade superior indica antes e a inferior depois. No drop a posição é recalculada pelo alvo real, sem reaproveitar um hover antigo. Em contêineres com destino final, calcula também o próximo cartão nos intervalos, usando `data-assembly-item` gerado pela fonte existente. Equipar também seções vazias e a linha indicadora.
- `position` alimenta a linha indicadora existente; `data-assembly-dragging` permite cursor e destaque da fonte. `AssemblyDragAnnouncement` anuncia o estado sem alterar a composição visual.
- `onPlace` recebe fonte e posição. Item disponível passa pela MESMA função do clique, com posição opcional, preservando regras, seleção e alteração a salvar; existente passa pela reordenação do domínio.
- Teclado: clique, Enter/Espaço nativos e botões ↑/↓ continuam funcionando. Shift+Espaço escolhe o item; ↑/↓, Home/End posicionam entre seções; Enter/Espaço soltam; Escape cancela. A fonte deve ser focável ou conter um botão de rótulo. Ao combinar props de fonte e alvo, preservar o `onKeyDown` da fonte.
- Soltar fora cancela pelo `onDragEnd`. Trava ou perda de permissão desliga e cancela o gesto. Não persistir nada até o usuário salvar pelo fluxo já existente.

- `FloatingBox` / `FloatingBoxBar` / `useFloatingBoxes` (`frontend/src/components/floating-boxes/`): caixas móveis sobre um palco (arrastar pelo cabeçalho ou pelo teclado, minimizar, fechar, restaurar pela barra), posição guardada por pessoa e organização. Primeiro uso: Mapa Operacional.

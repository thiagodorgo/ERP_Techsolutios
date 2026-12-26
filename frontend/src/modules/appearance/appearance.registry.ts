import type { Appearance } from "./appearance.storage";

// B-APARENCIA-USUARIO — telas que JÁ entregam as 3 aparências aprovadas (D-TELAS-SAEM-COM-TRES). O menu do usuário
// só oferece a escolha onde ela existe de verdade: uma tela entra aqui no mesmo bloco que entrega as 3.
// Os nomes das opções são os da referência aprovada (`screen-refs/patios-3opcoes.reference.html`).

export type AppearanceOption = {
  readonly value: Appearance;
  readonly label: string;
};

/**
 * B-ASS-10b (T5) — onde a tela vive: no app da organização (`"tenant"`, o padrão) ou no console da plataforma
 * (`"platform"`). O menu de cada moldura lista só as telas do próprio escopo, e a escolha de uma tela de plataforma fica
 * numa chave sem organização (`techsol.aparencia.plataforma.<userId>`): o console não tem organização ativa.
 */
export type AppearanceScope = "tenant" | "platform";

export type AppearanceScreen = {
  readonly key: string;
  readonly label: string;
  readonly options: readonly AppearanceOption[];
  readonly scope?: AppearanceScope;
};

export const APPEARANCE_SCREENS: readonly AppearanceScreen[] = [
  {
    key: "credenciais-autoridade",
    label: "Credenciais da autoridade",
    options: [
      { value: "A", label: "Blocos e lista" },
      { value: "B", label: "Indicadores e gráficos" },
      { value: "C", label: "Por pátio e painel do lado" },
    ],
  },
  {
    key: "patios",
    label: "Pátios",
    options: [
      { value: "A", label: "Padrão" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Mesa de pátio" },
    ],
  },
  // B-LEG-M11-06 — referência aprovada `usuarios-3opcoes.reference.html`.
  {
    key: "usuarios",
    label: "Usuários",
    options: [
      { value: "A", label: "Padrão fiel com BI" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Saúde do acesso" },
    ],
  },
  // B-SAN3-22 — editor de modelo de checklist (referência `screen-refs/checklist-editor-estados-3opcoes.reference.html`).
  {
    key: "checklist-editor",
    label: "Editor de modelo de checklist",
    options: [
      { value: "A", label: "Padrão fiel" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Painel de impacto" },
    ],
  },
  {
    key: "financeiro",
    label: "Financeiro",
    options: [
      { value: "A", label: "Abas do Financeiro" },
      { value: "B", label: "Conta em foco" },
      { value: "C", label: "Conferência do caixa" },
    ],
  },
  // B-J5-CONSOLE-RECEBE — referência aprovada `despachos-3opcoes.reference.html`.
  {
    key: "despachos",
    label: "Despachos",
    options: [
      { value: "A", label: "Padrão com BI" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Quadro por etapa" },
    ],
  },
  // B-APAR-OS — Ordens de Serviço (referência `screen-refs/ordens-de-servico-3opcoes.reference.html`); padrão A
  // (D-APARENCIA-RESPOSTAS (b)), sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "ordens-de-servico",
    label: "Ordens de Serviço",
    options: [
      { value: "A", label: "Padrão fiel" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Fila por agenda" },
    ],
  },
  // B-APAR-DASH — Dashboard (referência `screen-refs/dashboard-3opcoes.reference.html`); padrão A
  // (D-APARENCIA-RESPOSTAS (b)), sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "dashboard",
    label: "Dashboard",
    options: [
      { value: "A", label: "Padrão fiel" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Central de prioridades" },
    ],
  },
  // B-NFSE-TELA (F2) — Documentos fiscais (`/finance/documentos-fiscais`; referência `screen-refs/nfse-3opcoes.reference.html`).
  // Na ficha do processo, o painel "Notas fiscais de serviço" segue a aparência da ficha (`processo-dossie`).
  {
    key: "documentos-fiscais",
    label: "Documentos fiscais",
    options: [
      { value: "A", label: "Painel na ficha e janela como a do sistema anterior" },
      { value: "B", label: "Indicadores, andamento de cada nota e emissão em passos" },
      { value: "C", label: "Fila fiscal e emissão dentro da ficha" },
    ],
  },
  // B-SAN3-24 (24a) — Cheques (referência `screen-refs/cheques-3opcoes.reference.html`, aprovada com as 3 opções em 11/11).
  {
    key: "cheques",
    label: "Cheques",
    options: [
      { value: "A", label: "Abas do Financeiro" },
      { value: "B", label: "Visão analítica" },
      { value: "C", label: "Agenda do bom para" },
    ],
  },
  // B-SAN3-24 (24b) — Fechamento do mês (referência `screen-refs/fechamento-periodo-3opcoes.reference.html`, aprovada com as
  // 3 opções em 11/11).
  {
    key: "fechamento",
    label: "Fechamento do mês",
    options: [
      { value: "A", label: "Lista de competências" },
      { value: "B", label: "Visão analítica" },
      { value: "C", label: "O ano e o checklist" },
    ],
  },
  // B-USERS-ACESSO-SEG (T1) — troca da senha provisória (referência `screen-refs/troca-senha-3opcoes.reference.html`,
  // "Aprovo as 3"). A sessão restrita abre SEMPRE na A (Emenda 4, item 3: "Sim, sempre na A"): B e C ficam registradas
  // e só valem numa troca feita em sessão inteira, que não é deste bloco (nota da P-APARENCIA-APP-SELETOR).
  {
    key: "troca-senha",
    label: "Troca de senha",
    options: [
      { value: "A", label: "Padrão fiel" },
      { value: "B", label: "Com guia" },
      { value: "C", label: "Em duas etapas" },
    ],
  },
  // B-ASS-10b (T5) — Cloud Billing, no console da plataforma (referência `screen-refs/platform-cloud-billing-3opcoes.reference.html`,
  // "aprovo as telas de custos", 14/11, `D-DONO-1411-T5-TRES-OPCOES`); padrão A, sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "platform-cloud-billing",
    label: "Custo da nuvem",
    scope: "platform",
    options: [
      { value: "A", label: "Fiel à referência" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Fechamento e grupos" },
    ],
  },
  // B-ASS-10c-OPERACAO — Cobrança, no console da plataforma (maquete `cob-op-3opcoes.reference.html`, aprovada pelo dono em
  // 20/11: "3 completo"); padrão A, sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "platform-billing",
    label: "Cobrança",
    scope: "platform",
    options: [
      { value: "A", label: "Fiel ao console" },
      { value: "B", label: "Mesa de revisão" },
      { value: "C", label: "Por organização" },
    ],
  },
  // B-ASS-11 — Minha assinatura, a tela do cliente (referência `screen-refs/minha-assinatura-3opcoes.reference.html`,
  // aprovada pelo dono em 14/11 sem ajuste, D-ASS11-MAQUETE-APROVADA). Padrão A, sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "minha-assinatura",
    label: "Minha assinatura",
    options: [
      { value: "A", label: "Padrão fiel" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Situação primeiro" },
    ],
  },
  // B-GUI-02 — Vistorias da OS (referência `screen-refs/os-vistorias-3opcoes.reference.html`, a maquete aprovada pelo dono em
  // 17/11, D-DONO-1711-RETOMADA-APROVA-TUDO item 3). Padrão A, sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "os-vistorias",
    label: "Vistorias da OS",
    options: [
      { value: "A", label: "Na ficha da OS" },
      { value: "B", label: "Duas vagas" },
      { value: "C", label: "Como o app vai ver" },
    ],
  },
  // B-LEG-M08-05 (fatia 05b) — Notificações e AR (referência `screen-refs/notificacoes-ar-3opcoes.reference.html`, aprovada
  // com as 3 opções em 11/12, D-CLAUDE-APROVA-MAQUETES-LOTE1-1112). Padrão A, sem entrada em SCREEN_DEFAULT_APPEARANCE.
  {
    key: "notificacoes-ar",
    label: "Notificações e AR",
    options: [
      { value: "A", label: "Lista de hoje, com os envios no detalhe" },
      { value: "B", label: "Painel analítico das cartas" },
      { value: "C", label: "Fila de trabalho pelo próximo passo" },
    ],
  },
  // B-LEG-M02-10 (fatia 10d, EMENDA 10d-AP) — Correção de vistoria no dossiê do veículo (referência
  // `screen-refs/vistoria-correcao-3opcoes.reference.html`, D-CLAUDE-APROVA-MAQUETES-LOTE2-1112). Padrão A, sem entrada em
  // SCREEN_DEFAULT_APPEARANCE. Contêiner: `VehicleDossieModal.tsx`.
  {
    key: "vistoria-correcao",
    label: "Correção de vistoria",
    options: [
      { value: "A", label: "Nas abas de hoje, ação no cartão" },
      { value: "B", label: "Indicadores, linha das versões e comparação" },
      { value: "C", label: "Blocos clicáveis e linhas que abrem" },
    ],
  },
  // B-LEG-M01-04 (fatia 04b) — Processos (lista) e Ficha do processo (referências `screen-refs/processos-3opcoes.reference.html`
  // e `screen-refs/processo-dossie-3opcoes.reference.html`). Padrão A. Contêineres: `ProcessosPage.tsx` e
  // `ProcessoDossiePage.tsx`.
  {
    key: "processos",
    label: "Processos",
    options: [
      { value: "A", label: "Lista padrão com indicadores" },
      { value: "B", label: "Lista com painel analítico" },
      { value: "C", label: "Fila de trabalho por etapa" },
    ],
  },
  {
    key: "processo-dossie",
    label: "Ficha do processo",
    options: [
      { value: "A", label: "Página padrão, seções empilhadas" },
      { value: "B", label: "Indicadores no topo e abas" },
      { value: "C", label: "Resumo em blocos e seções que abrem" },
    ],
  },
  // B-LEG-M06-01 (01c) — Leilões (referência `screen-refs/leiloes-3opcoes.reference.html`). Padrão A, sem entrada em
  // SCREEN_DEFAULT_APPEARANCE. Contêiner: `LeiloesPage.tsx`.
  {
    key: "leiloes",
    label: "Leilões",
    options: [
      { value: "A", label: "Lista padrão com indicadores" },
      { value: "B", label: "Lista com painel analítico" },
      { value: "C", label: "Agenda do leilão" },
    ],
  },
  // B-LEG-M01-01 (fatia 01c) — Outros destinos e Ordens judiciais (referência
  // `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, um seletor para as duas filas). Padrão A, sem
  // entrada em SCREEN_DEFAULT_APPEARANCE. Contêineres: `OtherDestinationsPage.tsx` e `JudicialRemovalsPage.tsx`.
  {
    key: "outros-destinos",
    label: "Outros destinos",
    options: [
      { value: "A", label: "Lista padrão com indicadores" },
      { value: "B", label: "Lista com painel analítico" },
      { value: "C", label: "Fila do que falta depois da saída" },
    ],
  },
  {
    key: "ordens-judiciais",
    label: "Ordens judiciais",
    options: [
      { value: "A", label: "Lista padrão com indicadores" },
      { value: "B", label: "Lista com painel analítico" },
      { value: "C", label: "Fila do que falta depois da saída" },
    ],
  },
  // B-LEG-M11-08 (fatia 08b) — Acervo do sistema velho (referência `screen-refs/acervo-legado-3opcoes.reference.html`).
  // Padrão A. Contêiner: `modules/legacy-archive/pages/LegacyArchivePage.tsx`.
  {
    key: "acervo-legado",
    label: "Acervo do sistema velho",
    options: [
      { value: "A", label: "Lista padrão com indicadores" },
      { value: "B", label: "Lista com painel analítico" },
      { value: "C", label: "Conferência da migração" },
    ],
  },
  // B-LEG-M13-08 (fatia 08b) — Estoque (referência `screen-refs/estoque-3opcoes.reference.html`).
  // Padrão A. Contêiner: `modules/inventory/pages/EstoquePage.tsx`.
  {
    key: "estoque",
    label: "Estoque",
    options: [
      { value: "A", label: "Padrão fiel com BI" },
      { value: "B", label: "Analítica" },
      { value: "C", label: "Mapa de custódia" },
    ],
  },
];

/** O escopo da tela; tela fora do registro conta como da organização (o comportamento de antes do escopo). */
export function appearanceScopeOf(screenKey: string): AppearanceScope {
  return APPEARANCE_SCREENS.find((screen) => screen.key === screenKey)?.scope ?? "tenant";
}

/** As telas que o menu de uma moldura oferece: só as do escopo dela. */
export function appearanceScreensFor(scope: AppearanceScope): readonly AppearanceScreen[] {
  return APPEARANCE_SCREENS.filter((screen) => (screen.scope ?? "tenant") === scope);
}

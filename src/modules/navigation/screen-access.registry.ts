import { FINANCE_SUBSCREEN_READ, FLEET_SCREEN_PERMISSION_KEYS } from "../core-saas/permissions/legacy-access.catalog.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { NAVIGATION_REGISTRY, YARD_CASH_SHARED_OPERATIONS } from "./navigation.registry.js";
import type { NavigationItem } from "./navigation.types.js";

export const SCREEN_ACCESS_CATALOG_VERSION = "2026-12-28.m01-01";

export type ScreenAccessEntry = {
  readonly id: string;
  readonly path: string;
  readonly permission: `screen:${string}`;
  readonly actionPermissions: readonly string[];
  // Errata-1 (crit-telas-app-qc3-1250, linha 51): toda tela nomeia a fonte do "módulo ativo"
  // usado na derivação do padrão. Vem de `item.requiredModules` de `navigation.registry.ts`.
  readonly modules: readonly string[];
  // Chave(s) que abrem esta tela: por padrão a própria `screen:${id}`; as entradas com
  // `requiredScreenPermissions` explícito usam a chave declarada no registro (ex.: billing_catalog).
  readonly gatePermissions: readonly string[];
  readonly relatedEndpoints: readonly string[];
};

const navigationItems = flattenNavigation(NAVIGATION_REGISTRY);
const navigationLabels = new Map(navigationItems.map(({ id, label }) => [id, label]));
const NAVIGATION_SCREENS = navigationItems.map((item) => ({
  id: item.id,
  path: item.path,
  permission: `screen:${item.id}` as const,
  actionPermissions: [...(item.actionPermissions ?? item.requiredPermissions)],
  modules: [...(item.requiredModules ?? [])],
  gatePermissions: item.requiredScreenPermissions?.length
    ? [...item.requiredScreenPermissions]
    : [`screen:${item.id}` as const],
  relatedEndpoints: [...(item.relatedEndpoints ?? [])],
}));

export const FINANCIAL_ARCHIVE_SCREEN_PARAM = "finance";
export const LEGACY_PAYOUT_HISTORY_LIST = "GET /api/v1/legacy-archive/payouts";
export const FINANCIAL_ACCOUNT_LIST = "GET /api/v1/financial-accounts";
export const ARCHIVE_SUMMARY = "GET /api/v1/legacy-archive/summary";
export const COST_CENTER_OPTIONS = "GET /api/v1/cost-centers";
export const ARCHIVE_SUMMARY_SCREENS: Readonly<Record<string, string>> = {
  yard: "tenant.legacyArchive",
  people: "tenant.legacyArchive",
  access_log: "tenant.legacyArchiveAccessLog",
  media: "tenant.legacyArchiveMedia",
  finance: "finance.archive",
};
const FINANCIAL_ACCOUNT_DETAIL = "GET /api/v1/financial-accounts/:financialAccountId";

// Consumidores do seletor cujas telas abrem por ação. Sem pátio exige
// também alcance de organização, e liquidações exigem leitura do lado.
export const FINANCIAL_ACCOUNT_ACTION_CONSUMERS = [
  {
    path: "/finance?aba=sem-patio",
    actions: ["financial_titles:update", "financial_entries:update"],
    organizationWide: true,
  },
  {
    path: "/finance?aba=recebidos",
    actions: ["financial_entries:read"],
    titleDirection: "receivable",
    organizationWide: false,
  },
  {
    path: "/finance?aba=pagos",
    actions: ["financial_entries:read"],
    titleDirection: "payable",
    organizationWide: false,
  },
] as const;

// Rotas reais que não são itens de menu (detalhes, criação e consoles deep-linkáveis).
// O teste do catálogo compara esta lista com App.tsx e falha quando uma nova tela nasce sem classificação.
const routeOnlyLabels: Readonly<Record<string, string>> = {
  "finance.accounts": "Contas",
  "finance.statement": "Extrato",
  "finance.reconciliation": "Conciliação",
  "finance.archive": "Arquivo",
  "platform.overview": "Visão geral",
  "platform.dashboard": "Painel",
  "platform.tenants": "Organizações",
  "platform.cloudBilling": "Custos de nuvem",
  "platform.audit": "Auditoria",
  "platform.plansModules": "Planos e módulos",
  "platform.health": "Disponibilidade",
  "platform.apis": "Integrações",
  "platform.settings": "Configurações",
  "platform.tenantDetail": "Detalhe da organização",
  "platform.tenantModules": "Módulos da organização",
  "platform.billingOperations": "Faturamento da plataforma",
  "platform.legacyCutover": "Acompanhamento da volta",
  "operations.approvalDetail": "Detalhe da aprovação",
  "patios.yardDetail": "Detalhe do pátio",
  "patios.processDetail": "Dossiê de custódia",
  "fleet.statementDetail": "Detalhe do extrato profissional",
  "inventory.itemDetail": "Detalhe do item de estoque",
  "tenant.userLogs": "Histórico de usuários",
  "operations.fieldOperatorsWeb": "Operadores de campo",
  "operations.dispatchConsole": "Console de despacho",
  "tenant.checklistEditor": "Edição de checklist",
  "operations.workOrderCreate": "Nova ordem de serviço",
  "operations.workOrderDetail": "Detalhe da ordem de serviço",
  "tenant.legacyArchiveAccessLog": "Histórico de acessos ao acervo",
  "tenant.legacyArchiveMedia": "Arquivos do acervo",
};

export function getUserScreenPresentation(id: string) {
  return { label: navigationLabels.get(id) ?? routeOnlyLabels[id] ?? id, listedInMenu: navigationLabels.has(id) };
}

const ROUTE_ONLY_SCREENS: readonly ScreenAccessEntry[] = [
  screen("finance.accounts", "/finance?aba=contas", FINANCE_SUBSCREEN_READ["screen:finance.accounts"], [
    FINANCIAL_ACCOUNT_LIST, FINANCIAL_ACCOUNT_DETAIL,
  ], ["finance"]),
  screen("finance.statement", "/finance?aba=extrato", FINANCE_SUBSCREEN_READ["screen:finance.statement"], [
    "GET /api/v1/financial-accounts/:financialAccountId/statement",
  ], ["finance"]),
  screen("finance.reconciliation", "/finance?aba=conc", FINANCE_SUBSCREEN_READ["screen:finance.reconciliation"], [
    "GET /api/v1/financial-entries/reconciliation-policy",
    "PATCH /api/v1/financial-entries/:financialEntryId/reconcile",
  ], ["finance"]),
  screen("finance.archive", "/finance?aba=arquivo", FINANCE_SUBSCREEN_READ["screen:finance.archive"], [
    "GET /api/v1/legacy-archive/records",
    ARCHIVE_SUMMARY,
  ], ["finance"]),
  screen("platform.overview", "/platform/overview", ["platform:health:read"]),
  screen("platform.dashboard", "/platform/dashboard", ["platform:dashboard:read"]),
  screen("platform.tenants", "/platform/tenants", ["platform:tenants:read"], [
    "GET /api/v1/platform/tenants",
    "POST /api/v1/platform/tenants",
    "PATCH /api/v1/platform/tenants/:tenantId/status",
  ]),
  screen("platform.cloudBilling", "/platform/cloud-billing", ["platform:cloud-cost-allocation:read"], [
    "GET /api/v1/platform/cloud-usage/summary",
    "GET /api/v1/platform/cloud-costs/summary",
    "GET /api/v1/platform/cloud-cost-allocations/summary",
  ]),
  screen("platform.audit", "/platform/audit", ["platform:audit:read"]),
  screen("platform.plansModules", "/platform/plans-modules", ["platform:billing:read"]),
  screen("platform.health", "/platform/health", ["platform:health:read"]),
  screen("platform.apis", "/platform/apis", ["platform:health:read"]),
  screen("platform.settings", "/platform/settings", ["platform:health:read"]),
  screen("platform.tenantDetail", "/platform/tenants/:tenantId", ["platform:tenants:read"]),
  screen("platform.tenantModules", "/platform/tenants/:tenantId/modules", ["platform:modules:manage"]),
  screen("platform.billingOperations", "/platform/billing", ["platform:billing:read"]),
  screen("platform.legacyCutover", "/platform/legacy-cutover", ["legacy_import:read", "screen:tenant.legacyRollback"]),
  screen("operations.approvalDetail", "/approvals/:approvalId", ["work_orders:read"], [
    "GET /api/v1/approvals/:approvalId",
    "POST /api/v1/approvals/:approvalId/approve",
    "POST /api/v1/approvals/:approvalId/reject",
  ], ["approvals"]),
  screen("patios.yardDetail", "/patios/patios/:yardId", ["yard:read"], [
    "GET /api/v1/yards/:yardId",
    "PATCH /api/v1/yards/:yardId",
    "GET /api/v1/yards/:yardId/occupancy",
  ], ["patios"]),
  screen("patios.processDetail", "/patios/processos/:processId", ["impound:read", "presentation:read"], [
    "GET /api/v1/impound-processes/:processId/legal-restrictions",
    "POST /api/v1/impound-processes/:processId/legal-restrictions",
    "PATCH /api/v1/impound-processes/:processId/legal-restrictions/:restrictionId",
    "PATCH /api/v1/impound-processes/:processId/operational-profile",
    "GET /api/v1/impound-processes/:processId/inspection/suggestion",
    "GET /api/v1/impound-processes/:processId",
    "GET /api/v1/impound-processes/:processId/events",
    "GET /api/v1/impound-processes/:processId/verify",
    "GET /api/v1/impound-presentations",
    LEGACY_PAYOUT_HISTORY_LIST,
  ], ["patios"]),
  screen("fleet.statementDetail", "/fleet/statement/:operatorProfileId", ["professional_statements:read", "professional_statements:update"], [
    "GET /api/v1/professional-statements/:groupId",
    "PATCH /api/v1/professional-statements/:groupId",
    "DELETE /api/v1/professional-statements/:groupId",
  ], ["finance"]),
  screen("inventory.itemDetail", "/inventory/:id", ["inventory_items:read"], [
    "GET /api/v1/inventory-items/:itemId",
    "PATCH /api/v1/inventory-items/:itemId",
  ], ["inventory"]),
  screen("tenant.userLogs", "/controle/usuarios/logs", ["audit.read"], [], ["audit"]),
  screen("operations.fieldOperatorsWeb", "/field-operators", ["field_dispatch:read"], [], ["field_operations"]),
  screen("operations.dispatchConsole", "/dispatch/console", ["field_dispatch:read"], [], ["field_operations"]),
  screen("tenant.checklistEditor", "/operations/checklists/montagem/:checklistId", ["tenant_checklists:read"], [], ["tenant_checklist"]),
  screen("operations.workOrderCreate", "/work-orders/new", ["work_orders:create"], [
    "POST /api/v1/work-orders",
  ], ["work_orders"]),
  screen("operations.workOrderDetail", "/work-orders/:workOrderId", ["work_orders:read"], [
    "GET /api/v1/work-orders/:workOrderId",
    "PATCH /api/v1/work-orders/:workOrderId",
    "PATCH /api/v1/work-orders/:workOrderId/status",
    "POST /api/v1/work-orders/:workOrderId/assign",
  ], ["work_orders"]),
  screen("tenant.legacyArchiveAccessLog", "/legacy-archive/access-log", ["legacy_archive:read_access_log"], [
    "GET /api/v1/legacy-archive/records",
  ]),
  screen("tenant.legacyArchiveMedia", "/legacy-archive/media", ["legacy_archive:read_media"], [
    "GET /api/v1/legacy-archive/records",
  ]),
];

export const SCREEN_ACCESS_CATALOG: readonly ScreenAccessEntry[] = [
  ...NAVIGATION_SCREENS,
  ...ROUTE_ONLY_SCREENS,
];

export const SCREEN_PERMISSION_KEYS = SCREEN_ACCESS_CATALOG.map((screen) => screen.permission);
export const TENANT_SCREEN_PERMISSION_KEYS = SCREEN_ACCESS_CATALOG
  .filter((screen) => !screen.id.startsWith("platform."))
  .map((screen) => screen.permission);

// M-01 (B-TELAS-PERMISSAO-POR-USUARIO-a) — padrão derivado de tela para papéis modernos, que hoje
// não recebem `screen:*` por SQL. A derivação é a interseção módulo ativo + ação da tela, conforme
// CA-01 e a Errata-1 (crit-telas-app-qc3-1250, linha 51): tela só-de-módulo (`actionPermissions`
// vazio) deriva pelo módulo sozinho; caso contrário exige módulo ativo E ao menos uma ação presente
// no conjunto efetivo. Grants individuais vigentes são aplicados DEPOIS (o chamador descarta a chave
// derivada que estiver em deny), então `deny` continua vencendo. `allow` de tela jamais aparece aqui:
// só o padrão é derivado — ação e módulo não são concedidos por este caminho.
// EM-FROTAC-R6 (D-DONO-2112-PEDIDOS-COMPRA-ACESSO-NOMINAL; #921): tela de Frota só por concessão nominal auditada.
const NOMINAL_ONLY_SCREEN_KEYS: ReadonlySet<string> = new Set<string>([
  "screen:telemetry.rastreamento", "screen:telemetry.quilometragem",
  ...FLEET_SCREEN_PERMISSION_KEYS,
  // O padrão de Frota vem da tabela de perfis; uma ação usada pelo aplicativo não cria uma tela web.
  "screen:registry.guincheiros",
  ...Object.keys(FINANCE_SUBSCREEN_READ),
  "screen:registry.authorityCredentials",
  "screen:registry.providerVehicles",
]);
export function deriveScreenPermissions(
  permissions: readonly string[],
  activeModules: readonly string[] | undefined | null,
): readonly string[] {
  const permissionSet = new Set<string>(permissions);
  const moduleSet = new Set<string>(normalizeModuleKeys(activeModules));
  const derived = new Set<string>();

  for (const entry of SCREEN_ACCESS_CATALOG) {
    if (entry.id.startsWith("platform.")) continue;
    if (entry.modules.length === 0) continue;
    if (!entry.modules.every((moduleKey) => moduleSet.has(moduleKey))) continue;

    const actionGranted = entry.actionPermissions.length === 0
      || entry.actionPermissions.some((permission) => permissionSet.has(permission));
    if (!actionGranted) continue;

    for (const gateKey of entry.gatePermissions) {
      if (!NOMINAL_ONLY_SCREEN_KEYS.has(gateKey)) derived.add(gateKey);
    }
  }

  return [...derived];
}

export function composeEffectiveScreenPermissions(
  basePermissions: readonly string[],
  activeModules: readonly string[] | undefined | null,
  deniedPermissions: readonly string[],
): readonly string[] {
  // O resolvedor já aplica os denies à base. Aqui eles impedem que a derivação reponha um gate.
  const denied = new Set(deniedPermissions);
  const financeEnabled = normalizeModuleKeys(activeModules).includes("finance");
  // O menu publica acesso efetivo; a concessão nominal da subtela permanece armazenada.
  const effectiveBase = basePermissions.filter((key) => !denied.has(key)
    && (financeEnabled || !Object.hasOwn(FINANCE_SUBSCREEN_READ, key)));
  return [...new Set([
    ...effectiveBase,
    ...deriveScreenPermissions(basePermissions, activeModules)
      .filter((gate) => !denied.has(gate)),
  ])];
}

export function getAllowedScreenIds(
  effectivePermissions: readonly string[],
  enabledModules?: readonly string[],
): readonly string[] {
  const permissions = new Set(effectivePermissions);
  const modules = enabledModules && new Set(normalizeModuleKeys(enabledModules));
  return SCREEN_ACCESS_CATALOG
    .filter((entry) => (!modules || entry.modules.every((module) => modules.has(module)))
      && entry.gatePermissions.some((gate) => permissions.has(gate)))
    .map((entry) => entry.id);
}

// B-GRV-TELA-OPERACAO-PATIO (F1) — operações ligadas a uma tela sem passar por `relatedEndpoints` (que é de menu e tem de
// casar com o módulo). São as rotas de nome literal que só estavam ligadas porque o padrão `:processId` as engolia.
// `entry-options` e `entry-charge-suggestion` nascem na F0 do acesso à entrada e já entram ligadas.
// D-DONO-2612-TELA-DESLIGADA: liberar, aprovar e quitar pertencem SÓ à tela Liberações, mesmo quando o painel aparece no
// Detalhe do processo ou do pátio. Assim, desligar um detalhe tira só aquela tela, e sem Liberações ninguém opera.
export const SCREEN_EMBEDDED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  "patios.processes": [
    "GET /api/v1/fiscal/documents",
    "GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation",
    "GET /api/v1/impound-processes/branch-options",
    "GET /api/v1/impound-processes/entry-charge-preview",
    "GET /api/v1/impound-processes/entry-options",
    "GET /api/v1/impound-processes/entry-charge-suggestion",
    "GET /api/v1/impound-processes/yard-transfers",
  ],
  "patios.auctions": [
    "GET /api/v1/impound-processes/auction-funnel",
    "GET /api/v1/auction-pickups",
    "GET /api/v1/auction-pickups/export",
    "GET /api/v1/auction-pickups/exports/:exportJobId",
  ],
  "patios.tariffs": ["GET /api/v1/price-tables/yard-sheets"],
  // Junta trem AE: a entrada compacta (contas/custos) e a entrada antiga (clientes/fornecedores)
  // colidiram na chave; a união mantém a classificação dos dois lados numa entrada só.
  "reports.financialTitles": [
    FINANCIAL_ACCOUNT_LIST,
    COST_CENTER_OPTIONS,
    "GET /api/v1/customers",
    "GET /api/v1/customers/:customerId",
    "GET /api/v1/suppliers",
    "GET /api/v1/suppliers/:supplierId",
  ],
  "patios.processDetail": [
    "GET /api/v1/impound-processes/spot-options",
    "GET /api/v1/fiscal/documents",
    "GET /api/v1/yards/:yardId",
    "GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation",
    "GET /api/v1/impound-processes/:processId/yard-transfer-options",
    "GET /api/v1/impound-processes/:processId/inspection",
    "GET /api/v1/provider-vehicles",
    "PATCH /api/v1/provider-vehicles/:vehicleId",
  ],
  "patios.yardDetail": [
    "GET /api/v1/impound-processes/spot-options",
    FINANCIAL_ACCOUNT_LIST,
    "GET /api/v1/price-tables/yard-sheets",
    "GET /api/v1/impound-processes/:processId/inspection",
    "GET /api/v1/impound-processes/:processId/inspection/suggestion",
    "GET /api/v1/provider-vehicles",
    "PATCH /api/v1/provider-vehicles/:vehicleId",
    // O dossiê aberto no pátio lê o repasse do processo; o servidor segue exigindo a tela do dossiê.
    LEGACY_PAYOUT_HISTORY_LIST,
  ],
  "registry.priceTables": ["GET /api/v1/price-tables/yard-sheets"],
  "patios.yards": [FINANCIAL_ACCOUNT_LIST],
  "finance.dashboard": [
    FINANCIAL_ACCOUNT_LIST,
    ARCHIVE_SUMMARY,
  ],
  "tenant.legacyArchive": [ARCHIVE_SUMMARY],
  "tenant.legacyArchiveAccessLog": [ARCHIVE_SUMMARY],
  "tenant.legacyArchiveMedia": [ARCHIVE_SUMMARY],
  "finance.payouts": [LEGACY_PAYOUT_HISTORY_LIST, "GET /api/v1/legacy-archive/payouts/:groupId"],
  "finance.statement": [FINANCIAL_ACCOUNT_LIST, FINANCIAL_ACCOUNT_DETAIL],
  "finance.reconciliation": [FINANCIAL_ACCOUNT_LIST],
  "finance.cheques": [FINANCIAL_ACCOUNT_LIST, FINANCIAL_ACCOUNT_DETAIL],
  "finance.receivables": ["GET /api/v1/financial-titles/next-document", FINANCIAL_ACCOUNT_LIST],
  "finance.payables": ["GET /api/v1/financial-titles/next-document", FINANCIAL_ACCOUNT_LIST],
  "fleet.purchase-orders": ["GET /api/v1/yards"],
  "fleet.purchase-quotes": ["GET /api/v1/yards"],
  "inventory.items": ["GET /api/v1/inventory-items/consumption-ranking"],
};

// Operações que mais de uma tela divide e em que cada tela responde sozinha: desligar uma de alguém não fecha a operação
// para quem segue com a outra (D-DONO-2612-TELA-DESLIGADA). Lista fechada, pelo molde da rota: operação fora dela segue a
// regra de sempre, em que uma tela negada pode barrar as que dividem a operação com ela.
const SCREENS_ANSWER_ALONE: ReadonlySet<string> = new Set([
  ...YARD_CASH_SHARED_OPERATIONS,
  "GET /api/v1/impound-processes/spot-options",
  // O serviço valida a direção declarada ou a do título antes de liberar a operação financeira.
  "GET /api/v1/financial-titles/next-document",
  "POST /api/v1/financial-titles",
  "POST /api/v1/financial-titles/:financialTitleId/pay",
  // B-LEG-M07-07: a tela Documentos fiscais e o painel da nota nas telas do processo leem a mesma lista.
  "GET /api/v1/fiscal/documents",
].map((operation) => {
  const [method, path] = operation.split(" ") as [string, string];
  return `${method} ${normalizePath(path)}`;
}));

export function screensAnswerAlone(method: string, routeTemplate: string): boolean {
  return SCREENS_ANSWER_ALONE.has(`${method.trim().toUpperCase()} ${normalizePath(routeTemplate)}`);
}

// `routeTemplate: true` = o caminho é o molde da rota (`/x/:id`), como a trava recebe do Express: parâmetro do catálogo só
// casa com parâmetro da rota, e nome literal só com nome literal. Sem a opção, o caminho é REAL (`/x/123`) e vale o
// casamento de sempre, em que o parâmetro aceita qualquer trecho.
export function screensForOperation(
  method: string,
  fullPath: string,
  options: { readonly routeTemplate?: boolean } = {},
): readonly ScreenAccessEntry[] {
  const operation = `${method.trim().toUpperCase()} ${normalizePath(fullPath)}`;
  if (!options.routeTemplate) {
    return SCREEN_ACCESS_CATALOG.filter((screen) =>
      screen.relatedEndpoints.some((endpoint) => operationMatches(endpoint, operation, matchesRealPath)),
    );
  }
  let screens = screensByRouteTemplate.get(operation);
  if (!screens) {
    screens = SCREEN_ACCESS_CATALOG.filter((screen) =>
      [...screen.relatedEndpoints, ...(SCREEN_EMBEDDED_OPERATIONS[screen.id] ?? [])].some((endpoint) =>
        operationMatches(endpoint, operation, matchesRouteTemplate),
      ),
    );
    screensByRouteTemplate.set(operation, screens);
  }
  return screens;
}

// Os moldes de rota são os do código, em número fixo: a conta de cada um é feita uma vez por processo.
const screensByRouteTemplate = new Map<string, readonly ScreenAccessEntry[]>();

export const SCREEN_ROUTE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "operations.checklistRun": ["/operations/checklists/vistoria/:runId"],
  // M02-04: a vistoria de saída é parte do dossiê; negar o dossiê nega também este endereço.
  "patios.processDetail": ["/patios/processos/:processId/vistoria-saida/:runId"],
  "tenant.checklistEditor": ["/administrator/checklists/:checklistId"],
  // A conferência do lote é aberta a partir da Área de espera; negar a tela nega também este endereço.
  "tenant.legacyHolds": ["/legacy-import/batches/:batchId/reconciliation"],
};

// No núcleo, a ação é o acesso padrão e só uma negação explícita acrescenta o portão de tela.
export function getNavigationScreenRoutes(deniedPermissions: readonly string[] = []) {
  const denied = new Set(deniedPermissions);
  return SCREEN_ACCESS_CATALOG
    .filter(({ id, modules, gatePermissions }) => !id.startsWith("platform.")
      && (modules.length > 0 || gatePermissions.some((gate) => denied.has(gate))))
    .map(({ id, path }) => ({
      id,
      paths: id === "tenant.checklists"
        ? [path, "/operations/checklists", "/operations/checklists?aba=montagem"]
        : [path, ...(SCREEN_ROUTE_ALIASES[id] ?? [])],
    }));
}

export function screenMatchesPath(screen: ScreenAccessEntry, path: string): boolean {
  const pathSegments = normalizePath(path).split("/").filter(Boolean);
  if (screen.path.startsWith("/finance?aba=")) {
    const tabs = new URLSearchParams(path.slice(path.indexOf("?") + 1)).getAll("aba");
    const expected = screen.path.split("=")[1];
    if (tabs.length !== 1 || (tabs[0] !== expected && !(expected === "extrato" && tabs[0] === "ext"))) return false;
  }
  return [screen.path, ...(SCREEN_ROUTE_ALIASES[screen.id] ?? [])].some((pattern) => {
    const segments = normalizePath(pattern).split("/").filter(Boolean);
    return segments.length === pathSegments.length && segments.every(
      (segment, index) => segment.startsWith(":") || segment === pathSegments[index],
    );
  });
}

function flattenNavigation(items: readonly NavigationItem[]): NavigationItem[] {
  return items.flatMap((item) => [item, ...flattenNavigation(item.children ?? [])]);
}

function screen(
  id: string,
  path: string,
  actionPermissions: readonly string[],
  relatedEndpoints: readonly string[] = [],
  modules: readonly string[] = [],
): ScreenAccessEntry {
  return {
    id,
    path,
    permission: `screen:${id}`,
    actionPermissions,
    modules,
    gatePermissions: [`screen:${id}`],
    relatedEndpoints,
  };
}

type PathMatcher = (patternSegments: readonly string[], operationSegments: readonly string[]) => boolean;

const isParam = (segment: string | undefined): boolean => segment?.startsWith(":") ?? false;

const matchesRealPath: PathMatcher = (patternSegments, operationSegments) =>
  patternSegments.every((segment, index) => isParam(segment) || segment === operationSegments[index]);

const matchesRouteTemplate: PathMatcher = (patternSegments, operationSegments) =>
  patternSegments.every((segment, index) =>
    isParam(segment) ? isParam(operationSegments[index]) : segment === operationSegments[index]);

function operationMatches(pattern: string, operation: string, matches: PathMatcher): boolean {
  const [patternMethod, patternPath = ""] = pattern.split(" ", 2);
  const [operationMethod, operationPath = ""] = operation.split(" ", 2);
  if (patternMethod !== operationMethod) return false;
  const patternSegments = normalizePath(patternPath).split("/").filter(Boolean);
  const operationSegments = normalizePath(operationPath).split("/").filter(Boolean);
  return patternSegments.length === operationSegments.length && matches(patternSegments, operationSegments);
}

function normalizePath(path: string): string {
  const normalized = path.toLowerCase().replace(/\?.*$/, "").replace(/\/+$/, "");
  return normalized || "/";
}

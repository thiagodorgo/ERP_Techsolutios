import { TENANT_SCREEN_PERMISSION_KEYS } from "../../navigation/screen-access.registry.js";

// B-LEG-M11-03 — catálogo fixo que substitui os vetores posicionais do sistema antigo.
// Perfis continuam globais e fechados: organizações atribuem apenas estas chaves; não criam
// papéis livres. Complementos são papéis cumulativos para reutilizar a atribuição já existente.

export const LEGACY_ACCESS_PERMISSION_KEYS = [
  "auction:manage",
  "cost_centers:read",
  "cost_centers:create",
  "cost_centers:update",
  "financial_categories:read",
  "financial_categories:create",
  "financial_categories:update",
  "fiscal_documents:read",
  "fiscal_documents:issue",
  "fiscal_documents:cancel",
  "help_articles:read",
  "help_articles:manage",
  "impound:correct_entry_date",
  "impound:void",
  "late_entry:grant",
  "legacy_archive:read",
  "legacy_archive:read_financial",
  "release:revert",
  "reports:billing",
  "reports:billing_monthly",
  "reports:receipts",
  "reports:services_by_vehicle",
  "reports:statistics",
  "reports:yard_in_out",
  "reports:yard_removals",
  "reports:yard_stock",
  // Chave de tela nominalmente aprovada pela emenda E-M11-03.
  "impound:read_notifications",
  ...TENANT_SCREEN_PERMISSION_KEYS,
] as const;

export const LEGACY_ACCESS_ROLE_KEYS = [
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
  "legacy_complement_void_impound",
  "legacy_complement_revert_release",
  "legacy_complement_issue_fiscal_document",
  "legacy_complement_manage_fiscal_documents",
  "legacy_complement_read_fiscal_documents",
  "legacy_complement_manage_financial_titles",
  "legacy_complement_manage_users",
  "legacy_complement_notify_presentations",
  "legacy_complement_transport_authorizations",
  "legacy_complement_management_reports",
] as const;

export type LegacyAccessRole = (typeof LEGACY_ACCESS_ROLE_KEYS)[number];

export const LEGACY_NOTIFICATION_STATUSES = ["due", "issued", "waived", "failed"] as const;

// As dez categorias aprovadas. A administração reutiliza tenant_admin; o portal de autoridade
// não recebe papel ERP (sua identidade/escopo pertence ao M09).
export const LEGACY_PRINCIPAL_CATEGORIES = [
  { id: "consulta", role: "legacy_consultation" },
  { id: "consulta-gerencial", role: "legacy_management_consultation" },
  { id: "operador-patio", role: "legacy_yard_operator" },
  { id: "liberacao", role: "legacy_release_operator" },
  { id: "supervisor-patio", role: "legacy_yard_supervisor" },
  { id: "gestor-unidade", role: "legacy_unit_manager" },
  { id: "gestor-unidade-autoridade", role: "legacy_unit_authority_manager" },
  { id: "financeiro", role: "legacy_finance" },
  { id: "administrador-organizacao", role: "tenant_admin" },
  { id: "prefeitura-autoridade-portal", role: null },
] as const;

type FixedProfile = {
  readonly key: LegacyAccessRole;
  readonly name: string;
  readonly kind: "principal" | "complement";
  readonly permissions: readonly string[];
};

const COMMON_READ = [
  "dashboard:read",
  "help_articles:read",
  "impound:read",
  "legacy_archive:read",
  "notifications:read",
  "notifications:update",
  "reports:yard_in_out",
  "reports:yard_removals",
] as const;

const YARD_WORK = [
  ...COMMON_READ,
  "auction:manage",
  "checklist_runs:read",
  "checklist_runs:create",
  "checklist_runs:update",
  "checklist_runs:complete",
  "impound:allocate",
  "impound:create",
  "impound:inspect",
  "impound:yard_checklist_create",
  "impound:transition",
  "impound:update",
  "release:process",
] as const;

const UNIT_MANAGEMENT = [
  ...YARD_WORK,
  "branches:read",
  "branches:create",
  "branches:update",
  "charging:read",
  "charging:create",
  "charging:online_payment",
  "charging:settle",
  "financial_accounts:read",
  "financial_accounts:create",
  "financial_accounts:update",
  "fiscal_documents:issue",
  "help_articles:manage",
  "impound:correct_entry_date",
  "impound:notify",
  "impound:read_notifications",
  "late_entry:grant",
  "legacy_archive:read_financial",
  "operator_profiles:read",
  "operator_profiles:create",
  "operator_profiles:update",
  "price_tables:read",
  "price_tables:create",
  "price_tables:update",
  "release:revert",
  "reports:billing",
  "reports:services_by_vehicle",
  "reports:statistics",
  "reports:yard_stock",
  "roles.manage",
  "suppliers:read",
  "suppliers:create",
  "suppliers:update",
  "tariffs:read",
  "tariffs:create",
  "tariffs:update",
  "teams:read",
  "teams:create",
  "teams:update",
  "users.read",
  "users.manage",
  "vehicles:read",
  "vehicles:create",
  "vehicles:update",
  "yard:read",
  "yard:create",
  "yard:update",
] as const;

export const LEGACY_FIXED_ACCESS_PROFILES = [
  {
    key: "legacy_consultation",
    name: "Consulta",
    kind: "principal",
    permissions: COMMON_READ,
  },
  {
    key: "legacy_management_consultation",
    name: "Consulta gerencial",
    kind: "principal",
    permissions: [
      ...COMMON_READ,
      "branches:read",
      "operator_profiles:read",
      "price_tables:read",
      "reports:billing",
      "reports:services_by_vehicle",
      "reports:statistics",
      "reports:yard_stock",
      "suppliers:read",
      "tariffs:read",
      "teams:read",
      "users.read",
      "vehicles:read",
      "yard:read",
    ],
  },
  {
    key: "legacy_yard_operator",
    name: "Operador de pátio",
    kind: "principal",
    permissions: YARD_WORK,
  },
  {
    key: "legacy_release_operator",
    name: "Liberação",
    kind: "principal",
    permissions: [
      ...YARD_WORK,
      "charging:read",
      "charging:online_payment",
      "charging:settle",
    ],
  },
  {
    key: "legacy_yard_supervisor",
    name: "Supervisor de pátio",
    kind: "principal",
    permissions: [
      ...YARD_WORK,
      "charging:read",
      "charging:create",
      "charging:online_payment",
      "charging:settle",
      "impound:correct_entry_date",
      "impound:notify",
      "release:revert",
      "impound:read_notifications",
    ],
  },
  {
    key: "legacy_unit_manager",
    name: "Gestor de unidade",
    kind: "principal",
    permissions: [...UNIT_MANAGEMENT, "impound:void"],
  },
  {
    key: "legacy_unit_authority_manager",
    name: "Gestor de unidade — autoridade",
    kind: "principal",
    // A autoridade não recebe anulação de processo nem cobrança on-line por arrasto.
    permissions: UNIT_MANAGEMENT.filter(
      (permission) => permission !== "charging:online_payment",
    ),
  },
  {
    key: "legacy_finance",
    name: "Financeiro",
    kind: "principal",
    permissions: [
      "dashboard:read",
      "help_articles:read",
      "notifications:read",
      "notifications:update",
      "legacy_archive:read_financial",
      "financial_accounts:read",
      "financial_accounts:create",
      "financial_accounts:update",
      "financial_titles:read",
      "financial_titles:create",
      "financial_titles:update",
      "financial_entries:read",
      "financial_entries:create",
      "financial_entries:update",
      "suppliers:read",
      "suppliers:create",
      "suppliers:update",
      "cost_centers:read",
      "cost_centers:create",
      "cost_centers:update",
      "financial_categories:read",
      "financial_categories:create",
      "financial_categories:update",
      "reports:billing",
      "reports:billing_monthly",
      "reports:receipts",
    ],
  },
  {
    key: "legacy_complement_void_impound",
    name: "Anular lançamento",
    kind: "complement",
    permissions: ["impound:void"],
  },
  {
    key: "legacy_complement_revert_release",
    name: "Estornar liberação",
    kind: "complement",
    permissions: ["release:revert"],
  },
  {
    key: "legacy_complement_issue_fiscal_document",
    name: "Emitir nota do veículo",
    kind: "complement",
    permissions: ["fiscal_documents:issue"],
  },
  {
    key: "legacy_complement_manage_fiscal_documents",
    name: "Documentos fiscais — ver e cancelar",
    kind: "complement",
    permissions: [
      "fiscal_documents:read",
      "fiscal_documents:cancel",
      "legacy_archive:read_financial",
    ],
  },
  {
    key: "legacy_complement_read_fiscal_documents",
    name: "Ver documentos fiscais",
    kind: "complement",
    permissions: ["fiscal_documents:read", "legacy_archive:read_financial"],
  },
  {
    key: "legacy_complement_manage_financial_titles",
    name: "Contas a pagar/receber — lançar títulos",
    kind: "complement",
    permissions: [
      "financial_titles:read",
      "financial_titles:create",
      "financial_titles:update",
      "suppliers:read",
      "suppliers:create",
      "suppliers:update",
    ],
  },
  {
    key: "legacy_complement_manage_users",
    name: "Gestão de usuários",
    kind: "complement",
    permissions: [
      "users.read",
      "users.manage",
      "late_entry:grant",
      "operator_profiles:read",
      "operator_profiles:create",
    ],
  },
  {
    key: "legacy_complement_notify_presentations",
    name: "Notificar e veículos a apresentar",
    kind: "complement",
    permissions: ["impound:notify", "impound:read_notifications"],
  },
  {
    key: "legacy_complement_transport_authorizations",
    name: "Veículos autorizados a transportar",
    kind: "complement",
    permissions: ["vehicles:read", "vehicles:create", "vehicles:update"],
  },
  {
    key: "legacy_complement_management_reports",
    name: "Relatórios gerenciais",
    kind: "complement",
    permissions: [
      "reports:billing",
      "reports:billing_monthly",
      "reports:receipts",
      "reports:services_by_vehicle",
      "reports:statistics",
      "reports:yard_stock",
    ],
  },
] as const satisfies readonly FixedProfile[];

export const LEGACY_ACCESS_ROLE_PERMISSIONS = Object.fromEntries(
  LEGACY_FIXED_ACCESS_PROFILES.map((profile) => [
    profile.key,
    profile.kind === "principal"
      ? [...profile.permissions, ...TENANT_SCREEN_PERMISSION_KEYS]
      : profile.permissions,
  ]),
) as unknown as Record<LegacyAccessRole, readonly string[]>;

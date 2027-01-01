import { permissionLabel } from "../users/pages/AccessProfilesPage";

// Nomes em português das permissões, perfis e motivos da ficha. A decisão é permissão a permissão: cada chave precisa de
// um nome PRÓPRIO (o teste da tela cobre todas as chaves que o perfil antigo pode sugerir e exige nomes sem repetição).

const RESOURCES: Readonly<Record<string, string>> = {
  auction: "Leilões", branches: "Filiais", charging: "Cobranças do pátio", checklist_runs: "Vistorias",
  cost_centers: "Centros de custo", dashboard: "Painel geral", faq: "Perguntas frequentes", financial_accounts: "Contas financeiras",
  financial_categories: "Categorias financeiras", financial_entries: "Lançamentos financeiros", financial_titles: "Títulos financeiros",
  fiscal_documents: "Documentos fiscais", help_articles: "Manuais de ajuda", impound: "Processos do pátio",
  impound_payments: "Cobranças on-line", late_entry: "Entrada fora do prazo", legacy_archive: "Acervo do sistema antigo",
  notifications: "Notificações", operator_profiles: "Perfis de operador", price_tables: "Tabelas de valores", release: "Liberações",
  reports: "Relatórios", roles: "Perfis de acesso", suppliers: "Fornecedores", tariffs: "Tarifas", teams: "Equipes",
  users: "Usuários", vehicles: "Veículos", yard: "Pátios",
};

const ACTIONS: Readonly<Record<string, string>> = {
  read: "ver", create: "cadastrar", update: "alterar", delete: "excluir", manage: "administrar", issue: "emitir",
  appraise: "avaliar", pickup: "registrar a retirada", reclaim: "registrar o resgate", record_result: "registrar o resultado", record_return: "lançar e conferir o retorno",
  send_lot: "enviar lote", cash_out: "fazer sangria do caixa", cash_out_approve: "aprovar sangria do caixa",
  entry_items: "lançar itens", online_payment: "gerar cobrança on-line", project: "simular valores",
  reverse_settlement: "estornar quitação", settle: "receber no balcão", complete: "concluir", reverse: "estornar",
  allocate: "definir vaga", correct_entry_date: "corrigir a data de entrada", inspect: "fazer a vistoria",
  notify: "notificar o proprietário", photos_upload_documents: "enviar fotos de documentos",
  photos_upload_repairs: "enviar fotos de reparo", read_dashboard: "ver o painel do pátio",
  read_judicial_removals: "ver as remoções judiciais", read_notifications: "ver as notificações", void: "anular lançamento",
  read_other_destinations: "ver os outros destinos", transition: "mudar a etapa", yard_checklist_create: "criar vistoria no pátio",
  yard_exit_checklist_execute: "preencher a vistoria de saída",
  cancel: "cancelar", receive: "receber o veículo", requery: "consultar de novo", grant: "autorizar", read_financial: "ver os valores",
  approve: "aprovar", process: "processar", revert: "estornar",
  billing: "faturamento", billing_monthly: "faturamento mensal", receipts: "recibos", services_by_vehicle: "serviços por veículo",
  statistics: "estatísticas", yard_in_out: "entradas e saídas", yard_removals: "remoções e guarda", yard_stock: "estoque em custódia",
};

const SCREENS: Readonly<Record<string, string>> = {
  "ajuda:duvidas": "Dúvidas", "ajuda:manuais": "Manuais", billing_catalog: "Catálogo de cobrança",
  financial_receipt_detail: "Detalhe do recibo", impound_charges: "Débitos do processo", impound_online_payment: "Cobrança on-line",
  impound_settlement: "Quitação no balcão", owner_portal_payment: "Pagamento pelo portal do proprietário",
  "patios:processo:ficha-avaliacao": "Ficha de avaliação do veículo", "patios:processo:fotos": "Fotos do processo", "patios:processo:fotos:invalidar": "Invalidar foto do processo",
  "finance.charges": "Cobranças", "finance.cheques": "Cheques", "finance.commissions": "Remunerações", "finance.dashboard": "Financeiro",
  "finance.fiscalDocuments": "Documentos fiscais", "finance.invoices": "Faturas", "finance.payables": "Contas a pagar",
  "finance.payments": "Pagamentos", "finance.period_closes": "Fechamento do mês", "finance.receivables": "Contas a receber",
  "group.panel": "Painel do grupo", "inventory.itemDetail": "Detalhe do item de estoque", "inventory.items": "Estoque",
  "logistics.dashboard": "Painel de logística", "logistics.map": "Mapa de logística", "logistics.routes": "Rotas",
  "operations.approvalDetail": "Detalhe da aprovação", "operations.approvals": "Aprovações",
  "operations.checklistRun": "Preenchimento de vistoria", "operations.checklists": "Vistorias da operação",
  "operations.dispatchConsole": "Central de despacho", "operations.dispatches": "Despachos", "operations.fieldOperators": "Operadores de campo",
  "operations.fieldOperatorsWeb": "Operadores de campo na web", "operations.map": "Mapa da operação", "operations.quotes": "Orçamentos",
  "operations.workOrderCreate": "Nova OS", "operations.workOrderDetail": "Detalhe da OS", "operations.workOrders": "Ordens de serviço",
  "patios.auctions": "Leilões", "patios.authorityRemovals": "Pedidos das autoridades", "patios.cash": "Caixa do pátio",
  "patios.authorityUnitYards": "Unidades da autoridade",
  "patios.dashboard": "Painel do pátio", "patios.inspectionReview": "Conferência de vistorias",
  "patios.judicialRemovals": "Remoções judiciais", "patios.notifications": "Notificações ao proprietário",
  "patios.otherDestinations": "Outros destinos", "patios.processDetail": "Detalhe do processo", "patios.processes": "Processos",
  "patios.profiles": "Perfis normativos", "patios.releases": "Liberações do pátio", "patios.tariffs": "Tabela de valores do pátio",
  "patios.yardDetail": "Detalhe do pátio", "patios.yards": "Pátios",
  "registry.authorityCredentials": "Credenciais de autoridade", "registry.branches": "Filiais", "registry.cities": "Cidades",
  "registry.costCenters": "Centros de custo", "registry.customers": "Clientes",
  "registry.financialClassifications": "Classificações financeiras", "registry.financialInstitutions": "Instituições financeiras",
  "registry.guincheiros": "Guincheiros", "registry.holidays": "Feriados", "registry.operatorProfiles": "Profissionais",
  "registry.parties": "Pessoas", "registry.pois": "Pontos de interesse", "registry.priceTables": "Tabelas de preço",
  "registry.providerVehicles": "Viaturas de fornecedores", "registry.serviceCatalog": "Serviços", "registry.suppliers": "Fornecedores",
  "registry.tags": "Etiquetas", "registry.tariffs": "Tarifas", "registry.teams": "Equipes", "registry.vehicleTypes": "Tipos de veículo",
  "reports.financialTitles": "Contas a receber e a pagar",
  "telemetry.acessos": "Acessos do aplicativo", "telemetry.dispositivos": "Dispositivos", "telemetry.quilometragem": "Quilometragem",
  "telemetry.rastreamento": "Rastreamento", "telemetry.recusas": "Recusas",
  "tenant.accessProfiles": "Perfis de acesso", "tenant.audit": "Auditoria", "tenant.auditWeb": "Auditoria na web",
  "tenant.billing": "Minha assinatura", "tenant.checklistEditor": "Editor de vistoria", "tenant.checklists": "Modelos de vistoria",
  "tenant.dashboard": "Painel inicial", "tenant.fiscalConfiguration": "Configuração fiscal",
  "tenant.legacyArchive": "Acervo do sistema antigo", "tenant.legacyArchiveAccessLog": "Registro de consultas ao acervo",
  "tenant.legacyArchiveMedia": "Fotos e arquivos do acervo", "tenant.legacyHolds": "Área de espera",
  "tenant.notifications": "Notificações", "tenant.notificationsCentral": "Central de notificações", "tenant.settings": "Configurações",
  "tenant.userAccess": "Acessos de usuários", "tenant.userLogs": "Histórico de usuários", "tenant.userSessions": "Sessões",
  "tenant.users": "Usuários", "tenant.usersWeb": "Usuários na web",
};

export function reactivationPermissionLabel(key: string): string {
  if (key.startsWith("screen:")) {
    const screen = SCREENS[key.slice("screen:".length)];
    return screen ? `Abrir a tela “${screen}”` : `Permissão sem nome cadastrado (${key})`;
  }
  const known = permissionLabel(key);
  if (known) return known;
  const [resource, action] = key.split(/[:.]/);
  const name = RESOURCES[resource ?? ""];
  const verb = ACTIONS[action ?? ""];
  return name && verb ? `${name}: ${verb}` : `Permissão sem nome cadastrado (${key})`;
}

const ROLE_NAMES: Readonly<Record<string, string>> = {
  legacy_consultation: "Consulta",
  legacy_management_consultation: "Consulta gerencial",
  legacy_yard_operator: "Operador de pátio",
  legacy_release_operator: "Liberação",
  legacy_yard_supervisor: "Supervisor de pátio",
  legacy_unit_manager: "Gestor de unidade",
  legacy_finance: "Financeiro",
  legacy_complement_void_impound: "Anular lançamento",
  legacy_complement_revert_release: "Estornar liberação",
  legacy_complement_issue_fiscal_document: "Emitir nota do veículo",
  legacy_complement_manage_fiscal_documents: "Documentos fiscais — ver e cancelar",
  legacy_complement_read_fiscal_documents: "Ver documentos fiscais",
  legacy_complement_manage_financial_titles: "Contas a pagar e receber",
  legacy_complement_manage_users: "Gestão de usuários",
  legacy_complement_notify_presentations: "Notificar e veículos a apresentar",
  legacy_complement_transport_authorizations: "Veículos autorizados a transportar",
  legacy_complement_management_reports: "Relatórios gerenciais",
};

export const reactivationRoleLabel = (key: string): string => ROLE_NAMES[key] ?? "Perfil sem nome cadastrado";

const REASONS: Readonly<Record<string, string>> = {
  legacy_deleted: "Excluída no sistema antigo",
  legacy_inactive: "Desativada no sistema antigo",
  outside_activity_window: "Sem uso recente no sistema antigo",
};

export const reactivationReasonLabel = (reason: string | null): string =>
  (reason && REASONS[reason]) || "Motivo não informado";

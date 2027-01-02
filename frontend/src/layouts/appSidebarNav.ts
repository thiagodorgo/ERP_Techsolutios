import { FINANCE_TITLE_SCREENS, hasFinanceTitleScreen } from "../modules/finance/screen-access";
import { FLEET_PROFILE_SCREENS } from "../../../src/modules/core-saas/permissions/fleet-profile-policy";
import { accessProfileName } from "../modules/context/access-profile-name";
import { canAccessGovernedMenuPath, BILLING_REPORT_NAVIGATION, NOTICE_EDICT_NAVIGATION, STOCK_CUSTODY_NAVIGATION, isReportNavigationVisible, reportNavigationItem, type ReportNavigationSession } from "../modules/navigation/report-navigation.access";
import { PlugZap,
  UserCheck,
  KeyRound,
  AlertTriangle,
  Archive,
  Ban,
  Banknote,
  Bell,
  BellRing,
  BookUser,
  Building2,
  Calculator,
  CalendarCheck,
  CalendarClock,
  Car,
  CarFront,
  CheckCircle,
  CircleUserRound,
  ClipboardList,
  Coins,
  ConciergeBell,
  Contact,
  CreditCard,
  Factory,
  FileStack,
  ImageUp,
  Fuel,
  Gauge,
  Gavel,
  HandCoins,
  IdCard,
  LayoutDashboard,
  LayoutPanelTop,
  Landmark,
  ListChecks,
  LogIn,
  MapPin,
  MonitorSmartphone,
  Network,
  Package,
  Receipt,
  ReceiptText,
  Route,
  Scale,
  ScrollText,
  Send,
  Settings,
  ShoppingCart,
  ShieldCheck,
  Siren,
  Smartphone,
  Split,
  Tablet,
  Tag,
  Tags,
  Truck,
  Unlock,
  Users,
  UsersRound,
  Wallet,
  Warehouse,
  Wrench,
  type LucideIcon,
} from "lucide-react";

// Item/grupo da sidebar (camada VISUAL). Sem `badge` numérico: os badges são
// resolvidos em tempo de render pela AppShell a partir de contagens reais
// (Aprovações pendentes, Notificações não lidas) — nunca literais (mata P-011).
export type NavItem = { label: string; path: string; icon: LucideIcon };
export type NavGroup = { label: string; items: readonly NavItem[] };
export type RoleKind = "finance" | "dispatcher" | "admin" | "gestor" | "support" | "inventory";

// ── Itens canônicos (rótulo → rota) — F11 sidebar-ia.md (IA aprovada) ──
const DASHBOARD: NavItem = { label: "Dashboard", path: "/dashboard", icon: LayoutDashboard };
// B-GRUPO-GESTOR-1b (Emenda 1b §2.3) — Painel do grupo. O item só aparece com 2 ou mais pátios no `GET /group-panel/scope`
// (ver `groupPanelNavVisible`); a porta real é o servidor (403 `not_group_manager`) e o `PermissionGuard` da rota.
export const GROUP_PANEL_PATH = "/group";
const PAINEL_GRUPO: NavItem = { label: "Painel do grupo", path: "/group", icon: Network };

const OS: NavItem = { label: "Ordens de Serviço", path: "/work-orders", icon: ClipboardList };
const DESPACHOS: NavItem = { label: "Despachos", path: "/operations/dispatches", icon: Send };
const MAPA: NavItem = { label: "Mapa Operacional", path: "/operations/map", icon: MapPin };
const APROVACOES: NavItem = { label: "Aprovações", path: "/approvals", icon: CheckCircle };
const CHECKLISTS: NavItem = { label: "Checklists", path: "/operations/checklists", icon: ListChecks };
// D-DONO-2912-CHECKLISTS-UMA-TELA — uma entrada só: Vistorias e Montagem são abas de Checklists.
const CHECKLIST_BUILD_PATH = "/administrator/checklists";
const ORCAMENTOS: NavItem = { label: "Orçamentos", path: "/operations/quotes", icon: Calculator };

const VIATURAS: NavItem = { label: "Veículos", path: "/cadastros/viaturas", icon: Truck };
const REBOQUES: NavItem = { label: "Reboques", path: "/cadastros/reboques", icon: Truck };
// B-CADASTROS-COMPLETOS (F9) — Guincheiros (motoristas terceirizados). Gate real = tow_drivers:read (rota + esconde-fino).
const GUINCHEIROS: NavItem = { label: "Guincheiros", path: "/cadastros/guincheiros", icon: IdCard };
const ABASTECIMENTO: NavItem = { label: "Abastecimento", path: "/fleet/fuel", icon: Fuel };
const MANUTENCAO: NavItem = { label: "Manutenção", path: "/fleet/maintenance", icon: Wrench };
const PEDIDOS_COMPRA: NavItem = { label: "Pedidos de compra", path: "/fleet/purchase-orders", icon: ShoppingCart };
const COTACOES_COMPRA: NavItem = { label: "Cotações", path: "/fleet/purchase-quotes", icon: ShoppingCart };
const MULTAS: NavItem = { label: "Multas", path: "/fleet/fines", icon: Gavel };
const SEGUROS: NavItem = { label: "Seguros", path: "/fleet/insurance", icon: ShieldCheck };
const DANOS: NavItem = { label: "Danos", path: "/fleet/damages", icon: AlertTriangle };
const EXTRATO_PROFISSIONAL: NavItem = { label: "Extrato do Profissional", path: "/fleet/statement", icon: BookUser };

const CLIENTES: NavItem = { label: "Clientes", path: "/cadastros/clientes", icon: Contact };
const PESSOAS: NavItem = { label: "Pessoas", path: "/cadastros/pessoas", icon: CircleUserRound };
const FILIAIS: NavItem = { label: "Filiais", path: "/cadastros/filiais", icon: Building2 };
const FINANCEIRAS: NavItem = { label: "Financeiras", path: "/cadastros/financeiras", icon: Landmark };
const CREDENCIAIS_AUTORIDADE: NavItem = { label: "Credenciais", path: "/cadastros/credenciais-autoridade", icon: KeyRound };
const FORNECEDORES: NavItem = { label: "Fornecedores", path: "/cadastros/fornecedores", icon: Factory };
const EQUIPES: NavItem = { label: "Equipes", path: "/cadastros/equipes", icon: UsersRound };
const PROFISSIONAIS: NavItem = { label: "Profissionais", path: "/cadastros/profissionais", icon: IdCard };
const SERVICOS: NavItem = { label: "Serviços", path: "/cadastros/servicos", icon: ConciergeBell };
const TABELAS_VALORES: NavItem = { label: "Tabela de Valores", path: "/cadastros/tabelas-valores", icon: Coins };
const TARIFAS: NavItem = { label: "Tarifas", path: "/cadastros/tarifas", icon: Tags };
const TAGS: NavItem = { label: "Tags", path: "/cadastros/tags", icon: Tag };
const CLASSIFICACOES_FINANCEIRAS: NavItem = { label: "Classificações do financeiro", path: "/cadastros/classificacoes-financeiras", icon: Tags };
const ENTRADAS_SAIDAS: NavItem = { label: "Entradas e saídas", path: "/relatorios/entradas-saidas", icon: ClipboardList };
const REMOCOES_GUARDA: NavItem = { label: "Remoções e guarda", path: "/relatorios/remocoes", icon: Truck };
const ESTOQUE_CUSTODIA: NavItem = { label: "Estoque em custódia", path: STOCK_CUSTODY_NAVIGATION.path, icon: CarFront };
const FATURAMENTO: NavItem = { label: "Faturamento", path: BILLING_REPORT_NAVIGATION.path, icon: ReceiptText };
const EDITAL_NOTIFICACAO: NavItem = { label: "Edital de notificação", path: NOTICE_EDICT_NAVIGATION.path, icon: ScrollText };
// B-LEG-M13 — contas a receber e a pagar e prestação mensal: as duas leituras (relatórios e dinheiro), como o servidor exige.
const CONTAS_RELATORIO: NavItem = { label: "Contas a receber e a pagar", path: "/relatorios/financeiro", icon: Wallet };
const RECEBIMENTOS: NavItem = { label: "Recebimentos e distribuição", path: "/relatorios/recebimentos", icon: HandCoins };
const MARGEM_VEICULOS: NavItem = { label: "Margem de veículos", path: "/relatorios/margem-veiculos", icon: Coins };
const PRESTACAO_MENSAL: NavItem = { label: "Prestação mensal", path: "/relatorios/autoridade-mensal", icon: ScrollText };
const TIPOS_VEICULO: NavItem = { label: "Tipos de Veículo", path: "/cadastros/tipos-veiculo", icon: Car };
const PONTOS_INTERESSE: NavItem = { label: "Pontos de Interesse", path: "/cadastros/pontos-interesse", icon: MapPin };
const CIDADES: NavItem = { label: "Cidades", path: "/cadastros/cidades", icon: MapPin };
const ESTOQUE: NavItem = { label: "Estoque", path: "/inventory", icon: Package };
const REMUNERACOES: NavItem = { label: "Remunerações", path: "/finance/commissions", icon: Wallet };
const FINANCEIRO: NavItem = { label: "Financeiro", path: "/finance", icon: Receipt };
// B-SAN3-12b (F13) — Cobranças e Pagamentos são abas do Financeiro (`/finance?aba=rec|pag`).
const COBRANCAS: NavItem = { label: "Cobranças", path: "/finance?aba=rec", icon: HandCoins };
const PAGAMENTOS: NavItem = { label: "Pagamentos", path: "/finance?aba=pag", icon: CreditCard };
// B-SAN3-24 (24a) — Cheques (`/finance/cheques`, gate `cheques:read` no guard e no registro de navegação do servidor).
const CHEQUES: NavItem = { label: "Cheques", path: "/finance/cheques", icon: Banknote };
// B-SAN3-24 (24b) — Fechamento do mês (`/finance/fechamento`, gate `financial_period:read`).
const FECHAMENTO: NavItem = { label: "Fechamento do mês", path: "/finance/fechamento", icon: CalendarCheck };
// B-LEG-M05-10 (F1) — os repasses da organização; a visibilidade usa `canAccessPayouts`, o mesmo da rota.
const REPASSE: NavItem = { label: "Repasse", path: "/finance/repasses", icon: Split };
const DOCUMENTOS_FISCAIS: NavItem = { label: "Documentos fiscais", path: "/finance/documentos-fiscais", icon: ReceiptText };

const USUARIOS: NavItem = { label: "Usuários", path: "/users", icon: Users };
const PERFIS_ACESSO: NavItem = { label: "Perfis de acesso", path: "/controle/usuarios/perfis", icon: KeyRound };
const NOTIFICACOES: NavItem = { label: "Notificações", path: "/notifications", icon: Bell };
// Ω4C PR-20 — Central de Notificações (tenant-wide, gestão). Distinta do inbox (Notificações/Bell):
// governada por notifications:create; o esconde-fino (governed path) a oculta de quem não tem a permissão.
const CENTRAL_NOTIFICACOES: NavItem = { label: "Central de Notificações", path: "/controle/notificacoes", icon: BellRing };
const CONFIGURACOES: NavItem = { label: "Configurações", path: "/administrator/settings", icon: Settings };
// F19 — Configurações → Financeiro: tela própria, sem a permissão dos parâmetros gerais. O item só aparece com a chave da rota
// (`canAccessFiscalConfiguration`); o servidor é a autoridade de cada leitura e gravação.
export const FISCAL_CONFIGURATION_PATH = "/administrator/settings/finance/fiscal";
const CONFIGURACAO_FISCAL: NavItem = { label: "Configuração fiscal", path: "/administrator/settings/finance/fiscal", icon: Receipt };
// B-PROVEDORES-POR-PATIO F5 — só com a chave de leitura das integrações (`hidden` abaixo).
export const INTEGRATIONS_PATH = "/administrator/settings/integrations";
const INTEGRACOES: NavItem = { label: "Integrações", path: "/administrator/settings/integrations", icon: PlugZap };
const AUDITORIA: NavItem = { label: "Auditoria", path: "/audit", icon: ScrollText };
// B-LEG-M11-08 (fatia 08b) — o acervo do sistema velho, logo depois de Auditoria. A rota decide quem entra (`read_yard` ou
// as três chaves de pessoas); o esconde-fino do menu do servidor (`computeHiddenNavPaths`) tira o item de quem não o tem.
const ACERVO: NavItem = { label: "Acervo do sistema velho", path: "/legacy-archive", icon: Archive };
// M11-09 — reativação de contas antigas: só o administrador da empresa, com as duas chaves de leitura da rota.
export const REACTIVATION_PATH = "/legacy-import/holds?vista=contas";
const VOLTA_LEGADO: NavItem = { label: "Volta ao sistema antigo", path: "/legacy-import/rollback", icon: Archive };
const AREA_ESPERA: NavItem = { label: "Área de espera", path: "/legacy-import/holds", icon: ClipboardList };
const CONTAS_ANTIGAS: NavItem = { label: "Contas antigas", path: REACTIVATION_PATH, icon: UserCheck };
export function canReactivateLegacyAccounts(permissions: readonly string[], backendRoles?: readonly string[]): boolean {
  return permissions.includes("legacy_import:read") && permissions.includes("legacy_import:read_holds")
    && (backendRoles ?? []).includes("tenant_admin");
}
// B-ASS-11 — Minha assinatura (item 62): a organização vê o plano, o uso da franquia e a situação. Gate billing:read na rota
// e no registro de navegação do servidor (`tenant.billing`); fica no FIM de ADMINISTRAÇÃO dos perfis que cobrem os papéis
// com a permissão (admin, gestor — e o auditor, que usa o menu do gestor —, financeiro e suporte).
const MINHA_ASSINATURA: NavItem = { label: "Minha assinatura", path: "/administrator/subscription", icon: CreditCard };
// Ω4C PR-11 — Controle > Usuários: Acessos (último login) + Sessões ativas (revogação REAL).
const ACESSOS: NavItem = { label: "Acessos", path: "/controle/usuarios/acessos", icon: LogIn };
const SESSOES: NavItem = { label: "Sessões", path: "/controle/usuarios/sessoes", icon: MonitorSmartphone };

// Ω4C PR-14 — Controle > Telemetria (app de campo). "Acessos" aqui é o conectou/desconectou do app —
// distinto de Controle·Usuários·Acessos (login web) — desambiguado pelo grupo TELEMETRIA + breadcrumb.
// O Rastreamento/mapa fica FORA (PR-15, Junta de Mapas).
const TELE_QUILOMETRAGEM: NavItem = { label: "Quilometragem", path: "/telemetria/quilometragem", icon: Gauge };
const TELE_ACESSOS: NavItem = { label: "Acessos", path: "/telemetria/acessos", icon: Smartphone };
const TELE_RECUSAS: NavItem = { label: "Recusas", path: "/telemetria/recusas", icon: Ban };
const TELE_DISPOSITIVOS: NavItem = { label: "Dispositivos", path: "/telemetria/dispositivos", icon: Tablet };
// Ω4C PR-15 (Junta de Mapas J-MAPAS-9) — Rastreamento (mapa do trajeto, GET /telemetry/track). Mesmo gate
// telemetry:read; o backend é a autoridade (403 real p/ field_technician).
const TELE_RASTREAMENTO: NavItem = { label: "Rastreamento", path: "/telemetria/rastreamento", icon: Route };

// Ω5P PR-04 — grupo PÁTIOS (console do operador do módulo Pátios de recolhimento). Itens governados pelo
// registry backend (yard:read / jurisdiction:read / price_tables:read) — o esconde-fino oculta de quem não tem
// a permissão; o backend é a autoridade (403 real). Tabela de Valores aqui reusa a tela estendida (/patios/tarifas).
const PATIOS: NavItem = { label: "Pátios", path: "/patios/patios", icon: Warehouse };
// Ω5P PR-08a — console de operação: Processos de custódia (governado por impound:read; esconde-fino no registry).
const PROCESSOS_CUSTODIA: NavItem = { label: "Processos", path: "/patios/processos", icon: FileStack };
// B-LEG-M02-09 — Conferência de vistorias e fotos (modo F da Análise de Veículos em Pátio do sistema anterior).
const CONFERENCIA_VISTORIAS: NavItem = { label: "Conferência de vistorias", path: "/patios/conferencia-vistorias", icon: ImageUp };
// Pedidos das autoridades — a fila do que os órgãos enviam (governado por authority_removals:read).
const PEDIDOS_AUTORIDADES: NavItem = { label: "Pedidos das autoridades", path: "/patios/pedidos", icon: Siren };
// Ω5P PR-11 — Liberações (fila de restituições/saídas para reparo em andamento; governado por impound:read).
const LIBERACOES: NavItem = { label: "Liberações", path: "/patios/liberacoes", icon: Unlock };
const APRESENTACOES: NavItem = { label: "Veículos a apresentar", path: "/patios/apresentacoes", icon: CalendarClock };
// B-PAGINA-DO-CAIXA F2 — o dia do caixa; a visibilidade usa `canAccessYardCash`, o mesmo da rota e do servidor.
const CAIXA_PATIO: NavItem = { label: "Caixa", path: "/patios/caixa", icon: Wallet };
// B-LEG-M01-08 — Notificações ao proprietário (prazos a notificar + trilha de emissões/dispensas; governado por
// impound:read, ESPELHA Liberações; registrar emissão/dispensa exige impound:notify, o backend é a autoridade).
const NOTIFICACOES_PATIO: NavItem = { label: "Notificações ao proprietário", path: "/patios/notificacoes", icon: BellRing };
// Ω5P PR-15a + B-LEG-M06-01 01c-R — Leilões; a visibilidade usa o predicado ÚNICO `canAccessLeiloes`
// (D-DONO-1512-GESTOR-VE-LEILOES): papéis ERP entram por impound:read; perfis legacy_* exigem impound:read E
// screen:patios.auctions. O esconde-fino retira o item da Sidebar quando o predicado falha.
const LEILOES: NavItem = { label: "Leilões", path: "/patios/leiloes", icon: Gavel };
// B-LEG-M01-01 (fatia 01c) — filas das saídas sem retirada pelo proprietário. A visibilidade usa o predicado único
// `canAccessExitQueue` (E-01C-04): o mesmo da rota e da ação, igual ao do servidor (impound:read + a chave da fila; perfil
// legacy_* também a chave de tela, `rbac.middleware.ts`). O esconde-fino retira o item quando qualquer parcela falta.
const OUTROS_DESTINOS: NavItem = { label: "Outros destinos", path: "/patios/outros-destinos", icon: Truck };
const ORDENS_JUDICIAIS: NavItem = { label: "Ordens judiciais", path: "/patios/ordens-judiciais", icon: Landmark };
const PERFIS_NORMATIVOS: NavItem = { label: "Perfis Normativos", path: "/patios/perfis", icon: Scale };
// B-LEG-M09-02 (02b) — órgãos, unidades e jurisdições; a visibilidade usa `canAccessAuthorityUnits`, o mesmo da rota.
const ORGAOS_UNIDADES: NavItem = { label: "Órgãos e unidades", path: "/cadastros/orgaos-unidades", icon: Landmark };
const TABELA_VALORES_PATIO: NavItem = { label: "Tabela de Valores", path: "/patios/tarifas", icon: Coins };
// Ω5P PR-20 — Painel gerencial (dashboard consolidado dos Pátios; governado por impound:read, REUSADA).
const PAINEL_PATIOS: NavItem = { label: "Painel", path: "/patios/painel", icon: LayoutPanelTop };

const G_VISAO_GERAL: NavGroup = { label: "VISÃO GERAL", items: [DASHBOARD] };
// Só nos perfis de menu que têm o Financeiro (admin, gestor, finance): o Painel é uma visão do grupo (Emenda 1b §2.3 item 1).
const G_VISAO_GERAL_GRUPO: NavGroup = { label: "VISÃO GERAL", items: [DASHBOARD, PAINEL_GRUPO] };

// Grupos completos (gestor/admin) — os demais papéis recebem subconjuntos.
const G_OPERACAO_FULL: NavGroup = { label: "OPERAÇÃO", items: [OS, DESPACHOS, MAPA, ORCAMENTOS, APROVACOES, CHECKLISTS] };
const G_FROTA_FULL: NavGroup = {
  label: "FROTA",
  items: [VIATURAS, REBOQUES, GUINCHEIROS, ABASTECIMENTO, MANUTENCAO, PEDIDOS_COMPRA, COTACOES_COMPRA, MULTAS, SEGUROS, DANOS, EXTRATO_PROFISSIONAL],
};
// FROTA operacional (dispatcher/operador de campo): SEM "Extrato do Profissional" — a folha do profissional
// é sensível e o operador não tem professional_statements:read (D-Ω4C-EXTRATO-RBAC). O backend é a autoridade.
const G_FROTA_OPERACIONAL: NavGroup = {
  label: "FROTA",
  items: [VIATURAS, REBOQUES, GUINCHEIROS, ABASTECIMENTO, MANUTENCAO, PEDIDOS_COMPRA, COTACOES_COMPRA, MULTAS, SEGUROS, DANOS],
};
const G_GESTAO_FULL: NavGroup = {
  label: "GESTÃO",
  items: [PESSOAS, CLIENTES, FILIAIS, FORNECEDORES, EQUIPES, PROFISSIONAIS, SERVICOS, TABELAS_VALORES, TARIFAS, TAGS, CLASSIFICACOES_FINANCEIRAS, TIPOS_VEICULO, PONTOS_INTERESSE, CIDADES, ESTOQUE, REMUNERACOES, FINANCEIRO, COBRANCAS, PAGAMENTOS, CHEQUES, FECHAMENTO, REPASSE, DOCUMENTOS_FISCAIS, FINANCEIRAS],
};
const G_ADMIN_FULL: NavGroup = {
  label: "ADMINISTRAÇÃO",
  items: [USUARIOS, PERFIS_ACESSO, ACESSOS, SESSOES, CREDENCIAIS_AUTORIDADE, NOTIFICACOES, CENTRAL_NOTIFICACOES, CONFIGURACOES, CONFIGURACAO_FISCAL, INTEGRACOES, AUDITORIA, ACERVO, AREA_ESPERA, CONTAS_ANTIGAS, VOLTA_LEGADO, MINHA_ASSINATURA],
};
// Ω4C PR-14 — grupo TELEMETRIA (papéis com telemetry:read: tenant_admin/manager/field_dispatcher/auditor).
// Visível para os roleKind admin/gestor/dispatcher; o backend é a autoridade final (rota PermissionGuard
// telemetry:read → 403 real p/ quem não tem, ex. field_technician).
const G_TELEMETRIA: NavGroup = {
  label: "TELEMETRIA",
  items: [TELE_QUILOMETRAGEM, TELE_ACESSOS, TELE_RECUSAS, TELE_DISPOSITIVOS, TELE_RASTREAMENTO],
};
// Ω5P PR-04 — grupo PÁTIOS (admin/gestor completo; dispatcher/campo tem os 3 reads → vê a leitura; ações
// Novo/Editar são gated por :create/:update na tela). finance/support não têm as permissões → o esconde-fino oculta.
const G_PATIOS: NavGroup = { label: "PÁTIOS", items: [PAINEL_PATIOS, PATIOS, PEDIDOS_AUTORIDADES, PROCESSOS_CUSTODIA, CONFERENCIA_VISTORIAS, LIBERACOES, APRESENTACOES, CAIXA_PATIO, OUTROS_DESTINOS, ORDENS_JUDICIAIS, NOTIFICACOES_PATIO, LEILOES, PERFIS_NORMATIVOS, ORGAOS_UNIDADES, TABELA_VALORES_PATIO] };
const G_RELATORIOS: NavGroup = { label: "RELATÓRIOS", items: [ENTRADAS_SAIDAS, REMOCOES_GUARDA, ESTOQUE_CUSTODIA, FATURAMENTO, CONTAS_RELATORIO, RECEBIMENTOS, MARGEM_VEICULOS, PRESTACAO_MENSAL, EDITAL_NOTIFICACAO] };

// B-USERS-ACESSO-POR-MODULO (V4) — mapa módulo → itens do menu. Os módulos são os grupos do §2.1 do plano;
// um módulo concedido a um usuário insere os itens correspondentes na sidebar (via buildSidebarNav).
// A autoridade de acesso é sempre o backend (route guards + tenantNavigation RBAC).
export const MODULE_NAV: Readonly<Record<string, readonly NavItem[]>> = {
  // As entradas existentes também podem ser individuais, sempre sob as guardas do servidor e da rota.
  get outros() { return Object.values(NAV_BY_ROLE).flatMap((groups) => groups.flatMap((group) => group.items)); },
  painel: [DASHBOARD],
  os: [OS, APROVACOES],
  despacho: [DESPACHOS, MAPA],
  orcamentos: [ORCAMENTOS],
  vistorias: [CHECKLISTS],
  frota: [VIATURAS, REBOQUES, GUINCHEIROS, ABASTECIMENTO, MANUTENCAO, PEDIDOS_COMPRA, COTACOES_COMPRA, MULTAS, SEGUROS, DANOS],
  cadastros: [CLIENTES, PESSOAS, FILIAIS, FORNECEDORES, EQUIPES, PROFISSIONAIS, SERVICOS, TABELAS_VALORES, TARIFAS, TAGS, CLASSIFICACOES_FINANCEIRAS, TIPOS_VEICULO, PONTOS_INTERESSE, CIDADES],
  estoque: [ESTOQUE],
  financeiro: [FINANCEIRO, COBRANCAS, PAGAMENTOS, CHEQUES, FECHAMENTO, REPASSE, ESTOQUE_CUSTODIA],
  remuneracoes: [REMUNERACOES, EXTRATO_PROFISSIONAL],
  patios: [PAINEL_PATIOS, PATIOS, PEDIDOS_AUTORIDADES, PROCESSOS_CUSTODIA, CONFERENCIA_VISTORIAS, LIBERACOES, APRESENTACOES, CAIXA_PATIO, OUTROS_DESTINOS, ORDENS_JUDICIAIS, NOTIFICACOES_PATIO, LEILOES, PERFIS_NORMATIVOS, ORGAOS_UNIDADES, TABELA_VALORES_PATIO, ENTRADAS_SAIDAS, REMOCOES_GUARDA, EDITAL_NOTIFICACAO],
  telemetria: [TELE_QUILOMETRAGEM, TELE_ACESSOS, TELE_RECUSAS, TELE_DISPOSITIVOS, TELE_RASTREAMENTO],
};

// B-USERS-ACESSO-POR-MODULO — prefixo de papéis de módulo (para classificar backendRoles).
export const ACCESS_MODULE_ROLE_PREFIX = "module_";

// Navegação por papel (5 grupos da IA aprovada). Distribuição por RoleKind
// segundo a tabela "Visibilidade por papel" (sidebar-ia.md) + navigation-matrix.md.
// A autoridade final de acesso é o backend (route guards + tenantNavigation RBAC);
// esta camada apenas molda o menu visível.
export const NAV_BY_ROLE: Record<RoleKind, readonly NavGroup[]> = {
  // tenant_admin — menu completo.
  admin: [G_VISAO_GERAL_GRUPO, G_OPERACAO_FULL, G_FROTA_FULL, G_GESTAO_FULL, G_PATIOS, G_RELATORIOS, G_TELEMETRIA, G_ADMIN_FULL],
  // manager (+ fallback: platform_admin/auditor operam com leitura ampla).
  gestor: [G_VISAO_GERAL_GRUPO, G_OPERACAO_FULL, G_FROTA_FULL, G_GESTAO_FULL, G_PATIOS, G_RELATORIOS, G_TELEMETRIA, G_ADMIN_FULL],
  // operator / field_technician / field_dispatcher — operação + frota + cadastros (administração limitada).
  // TELEMETRIA para o field_dispatcher (tem telemetry:read); field_technician cai no 403 do backend.
  // PÁTIOS: papéis de campo têm yard/jurisdiction/price_tables:read → veem a leitura; ações gated na tela.
  dispatcher: [
    G_VISAO_GERAL,
    G_OPERACAO_FULL,
    G_FROTA_OPERACIONAL,
    { label: "GESTÃO", items: [PESSOAS, CLIENTES, EQUIPES, SERVICOS, TABELAS_VALORES, TARIFAS, ESTOQUE] },
    G_PATIOS,
    G_RELATORIOS,
    G_TELEMETRIA,
    // G-01 (B-LEG-M11-08b) — o servidor só devolve o Acervo sob o mesmo predicado da rota; o esconde-fino o
    // remove dos demais operadores. Assim a concessão individual fica descobrível sem ampliar autorização local.
    { label: "ADMINISTRAÇÃO", items: [NOTIFICACOES, CENTRAL_NOTIFICACOES, ACERVO] },
  ],
  // finance — recupera o grupo (multas/seguros/remunerações/financeiro/relatórios/aprovações).
  finance: [
    G_VISAO_GERAL_GRUPO,
    // Ω3-a — finance tem service_quotes:read/create/update (matriz RBAC): vê "Orçamentos" (veto V2).
    // B-SAN3-04a (P1/P2 + item 15 — D-SAN3-PLANO-OPCAO-B): o Financeiro lê OS (work_orders:read), Clientes e Serviços
    // (customers:read / service_catalog:read — monta orçamento) e Checklists (checklist_runs:read / tenant_checklists:read).
    // AUDITORIA sai: o guard da rota é audit:read, que a matriz (l.56, "scoped") não concede sem recorte — o item só
    // levava ao 403. O backend é a autoridade; esta camada só molda o menu.
    { label: "OPERAÇÃO", items: [OS, ORCAMENTOS, APROVACOES, CHECKLISTS] },
    { label: "PÁTIOS", items: [PROCESSOS_CUSTODIA] },
    { label: "FROTA", items: [ABASTECIMENTO, MANUTENCAO, PEDIDOS_COMPRA, COTACOES_COMPRA, MULTAS, SEGUROS, DANOS, EXTRATO_PROFISSIONAL] },
    { label: "GESTÃO", items: [PESSOAS, CLIENTES, SERVICOS, CLASSIFICACOES_FINANCEIRAS, ESTOQUE, REMUNERACOES, FINANCEIRO, CAIXA_PATIO, COBRANCAS, PAGAMENTOS, CHEQUES, FECHAMENTO, REPASSE, DOCUMENTOS_FISCAIS, ESTOQUE_CUSTODIA, FATURAMENTO, CONTAS_RELATORIO, RECEBIMENTOS, MARGEM_VEICULOS, PRESTACAO_MENSAL] },
    { label: "ADMINISTRAÇÃO", items: [NOTIFICACOES, CONFIGURACAO_FISCAL, INTEGRACOES, VOLTA_LEGADO, MINHA_ASSINATURA] },
  ],
  // B-SAN3-04a (item 38, P-026) — Estoque (inventory): menu PRÓPRIO. Antes o papel não tinha rótulo, caía em "gestor"
  // e o backend negava 24 dos 28 itens que o menu oferecia. Cada item aqui tem guard que o papel TEM
  // (inventory_items:read, notifications:read, checklist_runs:read, tenant_checklists:read). B-SAN3-06a
  // (D-TELAS-SAN3-06a): Pedidos e Relatórios saíram do menu e da rota — eram telas literais, sem servidor. O Dashboard fica no grupo: o esconde-fino (path governado ausente do menu do backend) o
  // oculta até o B-SAN3-04b conceder dashboard:read — e aí ele aparece sem mexer aqui.
  inventory: [
    G_VISAO_GERAL,
    { label: "OPERAÇÃO", items: [CHECKLISTS] },
    { label: "GESTÃO", items: [ESTOQUE] },
    { label: "COMPRAS", items: [PEDIDOS_COMPRA, COTACOES_COMPRA] },
    { label: "ADMINISTRAÇÃO", items: [NOTIFICACOES] },
  ],
  // support — apenas administração limitada (nunca Frota/Cadastros/Operação).
  support: [{ label: "ADMINISTRAÇÃO", items: [USUARIOS, NOTIFICACOES, PERFIS_ACESSO, AUDITORIA, MINHA_ASSINATURA] }],
};

export const ROLE_SUBTITLE: Record<RoleKind, string> = {
  gestor: "Gestor de operações",
  dispatcher: "Operação de campo",
  finance: "Financeiro",
  admin: "Administrador",
  support: "Suporte",
  inventory: "Estoque",
};

// Allowlist do escopo web: só rotas com tela real entram na sidebar. F11 expande
// a lista para as telas F1–F9 (frota, estoque, financeiro, usuários, auditoria) — sem isto os itens novos não
// renderizam. B-SAN3-06a: Pedidos e Relatórios saíram (sem tela real).
export const MVP_NAV_PATHS = new Set<string>([
  "/legacy-import/rollback",
  "/dashboard",
  "/group",
  "/work-orders",
  "/operations/dispatches",
  "/operations/map",
  "/operations/quotes",
  "/operations/checklists",
  "/approvals",
  "/cadastros/clientes",
  "/cadastros/pessoas",
  "/cadastros/filiais",
  "/cadastros/financeiras",
  "/cadastros/credenciais-autoridade",
  "/cadastros/fornecedores",
  "/cadastros/viaturas",
  "/cadastros/reboques",
  "/cadastros/guincheiros",
  "/cadastros/equipes",
  "/cadastros/profissionais",
  "/cadastros/servicos",
  "/cadastros/tabelas-valores",
  "/cadastros/tarifas",
  "/cadastros/tags",
  "/cadastros/classificacoes-financeiras",
  "/relatorios/entradas-saidas",
  "/relatorios/remocoes",
  "/relatorios/estoque",
  "/relatorios/faturamento",
  "/relatorios/edital-notificacao",
  "/cadastros/tipos-veiculo",
  "/cadastros/pontos-interesse",
  "/cadastros/cidades",
  "/patios/painel",
  "/patios/patios",
  "/patios/pedidos",
  "/patios/processos",
  "/patios/conferencia-vistorias",
  "/patios/liberacoes",
  "/patios/apresentacoes",
  "/patios/caixa",
  "/patios/outros-destinos",
  "/patios/ordens-judiciais",
  "/patios/notificacoes",
  "/patios/leiloes",
  "/patios/perfis",
  "/cadastros/orgaos-unidades",
  "/patios/tarifas",
  "/fleet/fuel",
  "/fleet/maintenance",
  "/fleet/purchase-orders",
  "/fleet/purchase-quotes",
  "/fleet/fines",
  "/fleet/insurance",
  "/fleet/damages",
  "/fleet/statement",
  "/inventory",
  "/finance/commissions",
  "/finance",
  "/finance?aba=rec",
  "/finance?aba=pag",
  "/finance/cheques",
  "/finance/fechamento",
  "/finance/repasses",
  DOCUMENTOS_FISCAIS.path,
  "/users",
  "/audit",
  "/controle/usuarios/acessos",
  "/controle/usuarios/sessoes",
  "/controle/usuarios/perfis",
  "/telemetria/quilometragem",
  "/telemetria/acessos",
  "/telemetria/recusas",
  "/telemetria/dispositivos",
  "/telemetria/rastreamento",
  "/notifications",
  "/controle/notificacoes",
  "/administrator/checklists",
  "/administrator/settings",
  "/administrator/settings/finance/fiscal",
  INTEGRATIONS_PATH,
  "/administrator/subscription",
  "/legacy-archive",
  "/relatorios/financeiro",
  "/relatorios/recebimentos",
  "/relatorios/margem-veiculos",
  "/relatorios/autoridade-mensal",
  REACTIVATION_PATH,
]);

// Resolve o RoleKind a partir dos rótulos de papel (UserRole) da sessão. Coarse por
// natureza (a UserRole do front não distingue todos os 9 papéis canônicos — ver
// nota em navigation-matrix.md); a autoridade de acesso é sempre o backend.
export function roleKindFor(roles: readonly string[]): RoleKind {
  if (roles.includes("Financeiro")) return "finance";
  // B-SAN3-04a (item 38) — usuário com os dois rótulos: Financeiro vence (precedência declarada).
  if (roles.includes("Estoque")) return "inventory";
  if (roles.includes("Supervisor")) return "support";
  if (roles.includes("Operador Logistico") || roles.includes("Operação de Campo")) return "dispatcher";
  if (roles.includes("Administrador") && !roles.includes("Gestor Operacional")) return "admin";
  return "gestor";
}

const DISPATCHER_FAMILY_PROFILES: readonly (readonly [string, string])[] = [
  ["field_dispatcher", "Operação de Campo"],
  ["operator", "Operador Logístico"],
  ["field_technician", "Técnico de Campo"],
  ["technician", "Operador Logístico"],
];

/** O perfil escrito no menu. O auditor usa o menu do gestor, mas não é gestor. */
export function roleSubtitleFor(roles: readonly string[], backendRoles: readonly string[] = []): string {
  // Perfil de pátio sem rótulo próprio na sessão: `roleKindFor` cai no menu do gestor, mas a pessoa não é gestora.
  const yardProfile = roles.length === 0 ? accessProfileName(backendRoles) : undefined;
  if (yardProfile) return yardProfile;
  const kind = roleKindFor(roles);
  // O menu "dispatcher" junta três perfis diferentes; o texto mostrado é o do perfil verdadeiro da pessoa.
  const profile = kind === "dispatcher"
    ? DISPATCHER_FAMILY_PROFILES.find(([key]) => backendRoles.some((role) => role.trim().toLowerCase() === key))
    : undefined;
  if (profile) return profile[1];
  const onlyAuditor = kind === "gestor" && roles.includes("Auditor") && !roles.includes("Gestor Operacional");
  return onlyAuditor ? "Auditor" : ROLE_SUBTITLE[kind];
}

/**
 * B-GRUPO-GESTOR-1b (Emenda 1b §2.3) — o item Painel do grupo só aparece quando o `GET /group-panel/scope` respondeu com
 * sucesso e 2 ou mais pátios. `null` (sem resposta ainda, erro, 403, resposta inválida) esconde: fail-closed.
 */
export function groupPanelNavVisible(organizationsInScope: number | null): boolean {
  return organizationsInScope !== null && organizationsInScope >= 2;
}

// Monta a navegação visível (grupos não vazios) para um conjunto de papéis,
// aplicando a allowlist MVP e escondendo itens marcados "planned" no menu backend.
// `groupPanelOrganizations` é o número de pátios do `/group-panel/scope` (o AppShell guarda a leitura); ausente = escondido,
// por isso a paleta de comandos, que não recebe o número, nunca mostra o Painel do grupo.
// `grantedModules` (B-USERS-ACESSO-POR-MODULO V4) — chaves de módulos concedidos ao usuário (ex.: ["os", "frota"]);
// os itens correspondentes do MODULE_NAV são adicionados ao menu, sem duplicar os que já existem pelo papel.
export function buildSidebarNav(
  roles: readonly string[],
  plannedPaths: ReadonlySet<string> = new Set<string>(),
  groupPanelOrganizations: number | null = null,
  grantedModules: readonly string[] = [],
  reportSession?: ReportNavigationSession,
): NavGroup[] {
  const hidden = groupPanelNavVisible(groupPanelOrganizations) ? plannedPaths : new Set([...plannedPaths, GROUP_PANEL_PATH]);
  const roleGroups = NAV_BY_ROLE[roleKindFor(roles)];
  // O papel de apresentação escolhe o grupo dos relatórios. A sessão decide o acesso.
  const reportPathsInRole = new Set(roleGroups.flatMap((group) => group.items.map((item) => item.path)));
  const otherReports = [ESTOQUE_CUSTODIA, FATURAMENTO, EDITAL_NOTIFICACAO].filter((item) => !reportPathsInRole.has(item.path));
  const fleetItems = [...G_FROTA_FULL.items, TELE_QUILOMETRAGEM, TELE_RASTREAMENTO];
  const fleetPaths = new Set(fleetItems.map(item => item.path));
  const groups = [
    ...roleGroups.filter(group => group.label !== "FROTA")
      .map(group => ({ ...group, items: group.items.filter(item => !fleetPaths.has(item.path)) })),
    { label: G_RELATORIOS.label, items: otherReports },
  ];
  const fleetFirst = reportSession?.backendRoles?.includes("tenant_admin") || roleKindFor(roles) === "admin";
  const formerFleetIndex = roleGroups.findIndex(group => group.label === "FROTA");
  groups.splice(fleetFirst ? 1 : Math.max(2, formerFleetIndex), 0, { label: "FROTA", items: fleetItems });
  const isVisible = (item: NavItem) => {
    const fleetScreen = Object.values(FLEET_PROFILE_SCREENS).find(entry => entry.path === item.path);
    if (fleetScreen) {
      return !hidden.has(item.path) && reportSession !== undefined
        && canAccessGovernedMenuPath(reportSession.menu, item.path)
        && reportSession.permissions.includes(fleetScreen.screen)
        && reportSession.permissions.includes(fleetScreen.read);
    }
    if (item === DOCUMENTOS_FISCAIS && reportSession) {
      return !hidden.has(item.path)
        && reportSession.permissions.includes("fiscal_documents:read")
        && (reportSession.menu?.items.some((entry) => entry.path === item.path && entry.status === "implemented") ?? false);
    }
    const titleSide = item.path === COBRANCAS.path ? "receivable" : item.path === PAGAMENTOS.path ? "payable" : undefined;
    if (titleSide && reportSession) {
      const permissions = reportSession.permissions;
      if (!hasFinanceTitleScreen(permissions, reportSession.backendRoles, titleSide)) return false;
      if (!permissions.includes("financial_titles:read") && !permissions.includes(FINANCE_TITLE_SCREENS[titleSide].read)) return false;
    }
    if (item.path === FECHAMENTO.path && reportSession) {
      if (!reportSession.permissions.includes("financial_period:read")) return false;
      if (reportSession.backendRoles?.some((role) => role.startsWith("legacy_"))
          && !reportSession.permissions.includes("screen:finance.period_closes")) return false;
    }
    // Fecha por conta própria: sem a sessão em mãos (ou sem qualquer parcela), o item não aparece.
    if (item === VOLTA_LEGADO) return !hidden.has(item.path)
      && reportSession?.permissions.includes("legacy_import:read") === true
      && reportSession.permissions.includes("screen:tenant.legacyRollback")
      && reportSession.menu?.items.some((entry) => entry.path === item.path && entry.status === "implemented") === true;
    if (item === AREA_ESPERA) {
      return !hidden.has(item.path) && ["legacy_import:read", "legacy_import:read_holds"]
        .every((permission) => reportSession?.permissions.includes(permission));
    }
    if (item === CONTAS_ANTIGAS) {
      return !hidden.has(item.path) && canReactivateLegacyAccounts(reportSession?.permissions ?? [], reportSession?.backendRoles);
    }
    const report = reportNavigationItem(item.path);
    return MVP_NAV_PATHS.has(item.path) && (report
      ? isReportNavigationVisible(reportSession, report)
      : !hidden.has(item.path));
  };
  const baseGroups = groups
    .map((group) => ({ ...group, items: group.items.filter(isVisible) }))
    .filter((group) => group.items.length > 0);

  if (grantedModules.length === 0) return baseGroups;

  const existingPaths = new Set<string>();
  for (const group of baseGroups) {
    for (const item of group.items) existingPaths.add(item.path);
  }

  const extraItems: NavItem[] = [];
  for (const moduleKey of grantedModules) {
    if (!Object.hasOwn(MODULE_NAV, moduleKey)) continue;
    const items = MODULE_NAV[moduleKey];
    for (const item of items) {
      if (!existingPaths.has(item.path) && isVisible(item)) {
        extraItems.push(item);
        existingPaths.add(item.path);
      }
    }
  }

  if (extraItems.length === 0) return baseGroups;

  return [...baseGroups, { label: "ACESSOS EXTRAS", items: extraItems }];
}

/**
 * Ω-ACESSO — paths a esconder do sidebar: os itens "planned" do menu backend MAIS o gating dinâmico por
 * provisionamento — um path GOVERNADO pelo backend que NÃO veio no menu do tenant (módulo/feature não
 * provisionado ou papel sem permissão) é escondido. No fallback (backend indisponível), as permissões da
 * sessão ainda fecham entradas com predicado cumulativo, para que uma falha de catálogo nunca amplie acesso.
 */
/**
 * B-LEG-M06-01 01c-R — predicado canônico único de Leilões (D-DONO-1512-GESTOR-VE-LEILOES):
 *
 * ```text
 * temLeitura = permissions inclui impound:read
 * perfilLegado = algum backendRole técnico começa com legacy_
 * temTela = permissions inclui screen:patios.auctions
 * podeEntrarEmLeiloes = temLeitura && (!perfilLegado || temTela)
 * ```
 *
 * Papéis ERP entram por `impound:read`; perfis `legacy_*` exigem `impound:read` E `screen:patios.auctions`.
 * Alimentado pelos papéis TÉCNICOS da sessão (`backendRoles`), nunca pelos rótulos de UI. O MESMO helper
 * governa a rota (`App.tsx` → `LeiloesRouteGuard`), a Sidebar e o fallback.
 */
export function canAccessLeiloes(permissions: readonly string[], backendRoles?: readonly string[]): boolean {
  const temLeitura = permissions.includes("impound:read");
  const perfilLegado = (backendRoles ?? []).some((role) => role.startsWith("legacy_"));
  const temTela = permissions.includes("screen:patios.auctions");
  return temLeitura && (!perfilLegado || temTela);
}

/** B-CADASTROS-COMPLETOS (F9) — predicado único do Guincheiros: mesma chave da rota (`tow_drivers:read`). */
export function canAccessGuincheiros(permissions: readonly string[]): boolean {
  return permissions.includes("tow_drivers:read");
}

/** Contas e prestação mensal: relatórios e dinheiro, as duas. */
export function canAccessMoneyReports(permissions: readonly string[]): boolean {
  return ["reports:read", "reports:money:read"].every((permission) => permissions.includes(permission));
}

/** F19 — predicado único da Configuração fiscal: a mesma chave da rota e do servidor, nunca a dos parâmetros gerais. */
export function canAccessFiscalConfiguration(permissions: readonly string[]): boolean {
  return permissions.includes("fiscal_config:manage");
}

/** B-LEG-M12-08b-b — leitura de uma das coleções E chave nominal da tela. */
export function canAccessFinancialClassifications(permissions: readonly string[]): boolean {
  const hasRead = permissions.includes("cost_centers:read") || permissions.includes("financial_categories:read");
  return hasRead && permissions.includes("screen:registry.financialClassifications");
}

export type ProcessReportKey = "movements" | "removals";
export const PROCESS_REPORT_ACCESS: Readonly<Record<ProcessReportKey, { readonly path: string; readonly read: readonly string[]; readonly screen: string }>> = {
  movements: { path: ENTRADAS_SAIDAS.path, read: ["reports:read", "reports:yard_in_out"], screen: "screen:reports.processMovements" },
  removals: { path: REMOCOES_GUARDA.path, read: ["reports:read", "reports:yard_removals"], screen: "screen:reports.removals" },
};

/** Caixa do pátio: quem quita no balcão (as duas chaves da quitação) e tem a tela. Sem uma delas o servidor nega a leitura. */
export const YARD_CASH_PATH = "/patios/caixa";
export const YARD_CASH_PERMISSIONS = ["charging:settle", "screen:impound_settlement", "screen:patios.cash"] as const;
export function canAccessYardCash(permissions: readonly string[]): boolean {
  return YARD_CASH_PERMISSIONS.every((permission) => permissions.includes(permission));
}

/** B-LEG-M05-10 (F1) — Repasse: a leitura dos repasses e a chave da tela. */
export function canAccessPayouts(permissions: readonly string[]): boolean {
  return ["payouts:read", "screen:finance.payouts"].every((permission) => permissions.includes(permission));
}

/** Órgãos e unidades: a chave da tela e ao menos uma das duas leituras. Cada visão some sem a leitura dela. */
export function canAccessAuthorityUnits(permissions: readonly string[]): boolean {
  return ["authority_units:read", "jurisdiction:read"].some((permission) => permissions.includes(permission)) && permissions.includes("screen:registry.authorityUnits");
}

export function canAccessProcessReport(permissions: readonly string[], report: ProcessReportKey): boolean {
  const access = PROCESS_REPORT_ACCESS[report];
  return access.read.some((key) => permissions.includes(key)) && permissions.includes(access.screen);
}

/** B-LEG-M01-01 (fatia 01c, E-01C-04) — as duas filas de saída: caminho, permissões da fila e chave de tela. */
export type ExitQueueKey = "otherDestinations" | "judicialRemovals";
export const EXIT_QUEUE_ACCESS: Readonly<Record<ExitQueueKey, { readonly path: string; readonly permissions: readonly string[]; readonly screenPermission: string }>> = {
  otherDestinations: {
    path: OUTROS_DESTINOS.path,
    permissions: ["impound:read", "impound:read_other_destinations"],
    screenPermission: "screen:patios.otherDestinations",
  },
  judicialRemovals: {
    path: ORDENS_JUDICIAIS.path,
    permissions: ["impound:read", "impound:read_judicial_removals"],
    screenPermission: "screen:patios.judicialRemovals",
  },
};

/**
 * B-LEG-M01-01 (fatia 01c, E-01C-04) — predicado único de uma fila de saída, o mesmo do servidor:
 *
 * ```text
 * temFila = permissions inclui TODAS as permissões da fila (impound:read E a chave de operação da fila)
 * perfilLegado = algum backendRole técnico começa com legacy_
 * temTela = permissions inclui uma das chaves de tela que autorizam a operação
 * podeEntrar = temFila && (!perfilLegado || temTela)
 * ```
 *
 * É conjunção, nunca "qualquer uma" (o menu do servidor usa ANY nas requiredPermissions; aqui o front fecha). Governa a
 * rota (`App.tsx` → `ExitQueueRouteGuard`), a Sidebar e o fallback; o 403 do servidor segue como rede de segurança.
 */
export function canAccessExitQueue(
  permissions: readonly string[],
  backendRoles: readonly string[] | undefined,
  required: readonly string[],
  screenPermission: string | readonly string[],
): boolean {
  const temFila = required.length > 0 && required.every((permission) => permissions.includes(permission));
  const perfilLegado = (backendRoles ?? []).some((role) => role.startsWith("legacy_"));
  const telas = typeof screenPermission === "string" ? [screenPermission] : screenPermission;
  const temTela = telas.some((permission) => permissions.includes(permission));
  return temFila && (!perfilLegado || temTela);
}

export { canAccessGovernedMenuPath };

export function canAccessTariffs(menu: Parameters<typeof canAccessGovernedMenuPath>[0]): boolean {
  return canAccessGovernedMenuPath(menu, TARIFAS.path);
}

export function computeHiddenNavPaths(
  menuItems: readonly { readonly path: string; readonly status?: string }[],
  governedPaths: readonly string[],
  permissions?: readonly string[],
  backendRoles?: readonly string[],
): Set<string> {
  const hidden = new Set<string>(menuItems.filter((item) => item.status === "planned").map((item) => item.path));
  const visible = new Set(menuItems.map((item) => item.path));
  for (const path of governedPaths) {
    if (!visible.has(path)) hidden.add(path);
  }
  const menu = { items: menuItems, governedPaths };
  if (!canAccessTariffs(menu)) hidden.add(TARIFAS.path);
  if (!canAccessGovernedMenuPath(menu, APRESENTACOES.path)
    || !permissions?.includes("presentation:read")
    || (backendRoles?.some((role) => role.startsWith("legacy_")) && !permissions.includes("screen:patios.presentations"))) {
    hidden.add(APRESENTACOES.path);
  }
  if (!canAccessGovernedMenuPath(menu, SERVICOS.path)) hidden.add(SERVICOS.path);
  if (permissions && !permissions.includes("cheques:read")) {
    hidden.add(CHEQUES.path);
  }
  if (permissions && !canAccessLeiloes(permissions, backendRoles)) {
    hidden.add(LEILOES.path);
  }
  if (permissions && !canAccessFinancialClassifications(permissions)) {
    hidden.add(CLASSIFICACOES_FINANCEIRAS.path);
  }
  if (permissions && !["purchase_quotes:read", "screen:fleet.purchase-quotes"].every((key) => permissions.includes(key))) hidden.add(COTACOES_COMPRA.path);
  if (permissions && !canAccessYardCash(permissions)) {
    hidden.add(YARD_CASH_PATH);
  }
  if (permissions && !canAccessPayouts(permissions)) {
    hidden.add(REPASSE.path);
  }
  if (permissions && !(permissions.includes("authority_credentials:manage") && permissions.includes("screen:registry.authorityCredentials"))) {
    hidden.add(CREDENCIAIS_AUTORIDADE.path);
  }
  if (permissions && !(permissions.includes("provider_vehicles:read") && permissions.includes("screen:registry.providerVehicles"))) {
    hidden.add(REBOQUES.path);
  }
  if (permissions && !canAccessAuthorityUnits(permissions)) {
    hidden.add(ORGAOS_UNIDADES.path);
  }
  if (permissions && !canAccessGuincheiros(permissions)) {
    hidden.add(GUINCHEIROS.path);
  }
  if (permissions && !permissions.includes("fiscal_documents:read")) {
    hidden.add(DOCUMENTOS_FISCAIS.path);
  }
  if (permissions && !canAccessMoneyReports(permissions)) {
    hidden.add(CONTAS_RELATORIO.path);
    hidden.add(RECEBIMENTOS.path);
    hidden.add(PRESTACAO_MENSAL.path);
  }
  if (permissions && !canAccessFiscalConfiguration(permissions)) {
    hidden.add(CONFIGURACAO_FISCAL.path);
  }
  if (permissions && !permissions.includes("provider_connections:read") && !permissions.includes("provider_connections:manage")) {
    hidden.add(INTEGRACOES.path);
  }
  // As filas de saída fecham por conta própria, com ou sem menu do servidor: com as permissões da sessão em mãos,
  // falta de qualquer parcela esconde (mesmo contrato de Leilões: sem permissões informadas, não se esconde nada aqui).
  if (permissions) {
    for (const queue of Object.values(EXIT_QUEUE_ACCESS)) {
      if (!canAccessExitQueue(permissions, backendRoles, queue.permissions, queue.screenPermission)) hidden.add(queue.path);
    }
    for (const key of Object.keys(PROCESS_REPORT_ACCESS) as ProcessReportKey[]) {
      const access = PROCESS_REPORT_ACCESS[key];
      if (!canAccessProcessReport(permissions, key)) hidden.add(access.path);
    }
  }
  // Checklists é UMA entrada para as duas abas: aparece se a pessoa alcança Vistorias OU Montagem. O menu do servidor
  // continua valendo para cada uma (`/operations/checklists` e `/administrator/checklists`).
  const served = (path: string) => !governedPaths.includes(path) || visible.has(path);
  const holds = (...keys: string[]) => !permissions || keys.some((key) => permissions.includes(key));
  const runs = served(CHECKLISTS.path) && holds("checklist_runs:read", "checklist_runs:create");
  const build = served(CHECKLIST_BUILD_PATH) && holds("tenant_checklists:read");
  if (runs || build) hidden.delete(CHECKLISTS.path);
  else hidden.add(CHECKLISTS.path);
  return hidden;
}

export function currentNavTitle(nav: readonly NavGroup[], pathname: string): string {
  let best: NavItem | null = null;
  for (const group of nav) {
    for (const item of group.items) {
      if (pathname === item.path || pathname.startsWith(`${item.path}/`)) {
        if (!best || item.path.length > best.path.length) best = item;
      }
    }
  }
  return best?.label ?? "Operação";
}

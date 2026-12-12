import {
  LEGACY_ACCESS_PERMISSION_KEYS,
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_ACCESS_ROLE_PERMISSIONS,
  type LegacyAccessRole,
} from "./legacy-access.catalog.js";
import { ADMIN_INHERITANCE_BASELINE } from "./admin-inheritance.baseline.js";

export const PERMISSION_CATALOG = [
  // SUPERADA por D-COBRANCA-ASSINATURA-FRANQUIA; órfãs até limpeza, sem apagar a tabela permissions.
  "platform:cloud-charge-rules:read",
  "platform:cloud-charge-rules:write",
  "platform:cloud-charges:read",
  "platform:cloud-charges:calculate",
  "platform:cloud-cost-allocation:read",
  "platform:cloud-cost-allocation:run",
  "platform:cloud-costs:read",
  "platform:cloud-costs:import",
  "platform:cloud-usage:read",
  "platform:dashboard:read",
  "platform:tenants:read",
  "platform:audit:read",
  "platform:billing:read",
  "platform:billing:manage",
  // B-ASS-04 — baixa manual, estorno, reabrir, cancelar, ajustar e créditos do demonstrativo (plano §3.7).
  "platform:billing:settle",
  // B-ASS-05 — cofre de credenciais e configuração dos provedores de pagamento e nota (plano §3.7).
  "platform:billing-providers:manage",
  // B-PLAT-PERMISSAO (item 72 do portão) — as 6 chaves que as rotas e as telas da plataforma já pediam e que não estavam
  // no catálogo: o portão passa a conferir a permissão pedida no catálogo, e sem elas o super_admin perderia criar, editar e
  // suspender organização, ligar módulos e criar o administrador. Autorizadas pelo dono em 17/11 (`d72-p1` = "sim",
  // D-DONO-1711-72-P1), com a migração 20260905000000_plat_permissoes_de_organizacao (só super_admin no banco).
  "platform:tenants:create",
  "platform:tenants:update",
  "platform:tenants:suspend",
  "platform:modules:manage",
  "platform:users:create_admin",
  "platform:health:read",
  // B-LEG-M14-03 — arquivo consultável do sistema antigo. As chaves futuras de importação/promoção
  // só entram quando suas funções existirem; estas sete correspondem ao leitor entregue agora.
  "legacy_archive:read",
  "legacy_archive:read_financial",
  "legacy_archive:export",
  // B-LEG-M14-03P — promoção auditada de registro histórico a trabalho vivo (pergunta 12 do M14,
  // decidida na recomendação): OUTRO administrador da organização aprova; por herança do catálogo,
  // recebem tenant_admin e os dois papéis de plataforma (o serviço recusa identidade de plataforma).
  "legacy_archive:promote",
  "legacy_archive:read_yard",
  "legacy_archive:read_people",
  "legacy_archive:read_access_log",
  "legacy_archive:read_media",
  // B-LEG-M14-04 — consulta tenant-scoped de lote/mapa no console da plataforma. O prefixo
  // mantém a chave fora de todos os papéis de organização; só os dois perfis de plataforma
  // recebem o catálogo integral, e o banco persiste a concessão de super_admin na migração.
  "platform:legacy-import:read",
  // B-LEG-M14-05 — ato mutável da plataforma; nunca herdado por papel de organização.
  "platform:legacy-import:run",
  // B-LEG-M11-02 Q11/Q12 — resumo histórico em Usuários. A rota continua exigindo users.read e só
  // inclui contas históricas quando legacy_archive:read_people (declarada acima pelo B-LEG-M14-03) também está presente.
  // B-LEG-M14-06 — área de espera tenant-scoped; leitura/tela separadas do ato de decidir.
  "legacy_import:read",
  "legacy_import:hold_resolve",
  "legacy_import:read_holds",
  "legacy_import:read_reconciliation",
  "tenant.manage",
  "users.manage",
  "users.read",
  "users:read",
  "roles.manage",
  "audit.read",
  "audit:read",
  "dashboard:read",
  "tenant_settings:read",
  "tenant_settings:update",
  "work_orders:read",
  "work_orders:create",
  "work_orders:update",
  "work_orders:assign",
  "work_orders:status",
  "work_orders:cancel",
  "work_orders:delete",
  "work_orders:comment",
  // Ω3F-7a (correção J-Ω3F-7A) — a BASE corrige o km (a proveniência app×base é a razão da feature).
  // Permissão DEDICADA (não `work_orders:update`, que o técnico de campo TEM): só o escritório corrige.
  "work_orders:mileage_correct",
  // B-O6R-07a (Ω6R-SEC-002, P0) — DECIDIR uma aprovação operacional é ato próprio, não "editar a OS".
  // Antes deste bloco `POST /approvals/:id/approve|reject` exigia `work_orders:update`, que technician e
  // field_technician TÊM: o técnico de campo decidia aprovação tenant-wide. Mesmo idioma do
  // `work_orders:mileage_correct` (permissão dedicada quando `:update` é largo demais). Concessão MÍNIMA:
  // manager explicitamente + tenant_admin/super_admin/platform_admin por HERANÇA do catálogo (o padrão
  // medido da casa). finance/inventory ("approval-by-policy" na RBAC_MATRIX) ficam de FORA enquanto não
  // houver política de VALOR ancorada no agregado — P-O6R-B07-APPROVAL-BY-POLICY.
  "work_orders:approve",
  "customers:read",
  "customers:create",
  "customers:update",
  "vehicles:read",
  "vehicles:create",
  "vehicles:update",
  "teams:read",
  "teams:create",
  "teams:update",
  "service_catalog:read",
  // B-LEG-M12-07 — financeiras (credor do veículo financiado): read amplo; manage = gestão/operação.
  "financial_institutions:read",
  "financial_institutions:manage",
  "price_tables:read",
  "branches:read",
  "suppliers:read",
  "operator_profiles:read",
  "tags:read",
  "vehicle_types:read",
  "vehicle_types:manage",
  "document_types:read",
  "document_types:manage",
  "holidays:read",
  "holidays:manage",
  "pois:read",
  "tariffs:read",
  // Ω5P PR-01 (D-Ω5P-YARD-03) — Pátios/áreas/vagas (cadastro físico do local de guarda). Distribuição espelha
  // branches:* (read amplo; create/update = gestão+admins). yard:manage DEFERIDO ao PR-06 (ocupação HTTP).
  "yard:read",
  // Ω5P PR-02 (D-Ω5P-JUR-03) — Perfis normativos (parametrização nacional white-label). Distribuição IDÊNTICA a
  // yard:*/branches:* (read amplo; create/update = gestão+admins). jurisdiction:manage NÃO existe (sem rota/guard).
  "jurisdiction:read",
  // B-LEG-M12-01 — catalogo geografico (municipios/UF + CEP). geographic:read = todos os papeis logados;
  // geographic:manage = admins (tenant_admin via filtro nao-platform; super_admin/platform_admin via catalogo integral).
  // A tela usa screen:registry.cities, ja derivada pelo catalogo canonico de telas do M11-03 abaixo.
  "geographic:read",
  "geographic:manage",
  // Ω5P PR-05 (D-Ω5P-IMP-05) — Custódia (processo + eventos hash-encadeados + FSM). read AMPLO (= yard:read);
  // create/update/transition = gestão+admins. impound:transition é EIXO PRÓPRIO (dirigir a FSM = ato jurídico/
  // probatório, ≠ corrigir metadado). impound:manage NÃO existe (sem rota/guard = permissão morta).
  "impound:read",
  // Ω5P PR-07 (D-Ω5P-CHG) — Encargos/motor de diárias (ledger amount-imutável). charging:read = MESMA distribuição
  // ampla de impound:read (ver ledger + memória de cálculo). charging:update/:delete/:manage NÃO existem (ledger
  // append-only; DIÁRIA é acumulada pelo SISTEMA/job; correção = ADJUSTMENT via charging:create).
  "charging:read",
  "service_quotes:read",
  "work_order_financials:read",
  "financial_accounts:read",
  "financial_titles:read",
  // Ω4C PR-03 (D-Ω4C-EXTRATO-RBAC) — Extrato do profissional (folha do profissional, razão distinta da
  // tesouraria do tenant). Distribuição espelha financial_titles:* (read amplo; create/update finance+admins).
  "professional_statements:read",
  "financial_entries:read",
  "cheques:read",
  "service_catalog:create",
  "price_tables:create",
  "branches:create",
  "suppliers:create",
  "operator_profiles:create",
  "tags:create",
  "pois:create",
  "tariffs:create",
  "yard:create",
  "jurisdiction:create",
  "impound:create",
  // Ω5P PR-07 — registrar REMOVAL/ADDITIONAL/ADJUSTMENT manual (gestão+admins, = impound:create).
  "charging:create",
  // Ω5P PR-10a (D-Ω5P-07) — registrar QUITAÇÃO (settled_* — ATO DE DINHEIRO; reconcilia por estorno + SETTLEMENT).
  // Distribuição gestão+admins (= charging:create); NUNCA altera amount (ledger amount-imutável).
  "charging:settle",
  // B-PATIO-REC-01 (plano v3 §6.1; Q-DEVOLVE) — gerar a cobrança ON-LINE da taxa de pátio. MESMA distribuição de
  // charging:settle (gestão + admins): quem dá baixa é quem cobra. Devolver e classificar seguem em charging:settle.
  "charging:online_payment",
  "service_quotes:create",
  "work_order_financials:create",
  "financial_accounts:create",
  "financial_titles:create",
  "professional_statements:create",
  "financial_entries:create",
  "cheques:create",
  "service_catalog:update",
  "price_tables:update",
  "branches:update",
  "suppliers:update",
  "operator_profiles:update",
  "tags:update",
  "pois:update",
  "tariffs:update",
  "yard:update",
  "jurisdiction:update",
  "impound:update",
  // impound:transition logo após update (eixo próprio da FSM — D-Ω5P-IMP-05).
  "impound:transition",
  // Ω5P PR-06 (D-Ω5P-REC-06) — impound:inspect (vistoria de recepção I3 — operador de recepção) + impound:allocate
  // (allocate/vacate/move de vaga I1 — operador de pátio). Distribuição espelha impound:transition (gestão+admins).
  "impound:inspect",
  // B-LEG-M02-06b — capacidades estreitas por etapa. Não reutilizar a chave de tela como autorização de escrita.
  "impound:photos_upload_documents",
  "impound:photos_upload_repairs",
  // B-LEG-M02-01 — porta dedicada para criar a vistoria de pátio server-driven. Não reutiliza
  // impound:inspect nem checklist_runs:create, pois ambas abrem superfícies genéricas adicionais.
  "impound:yard_checklist_create",
  "impound:allocate",
  // Ω5P PR-09 (D-Ω5P-NOTIF-03) — registrar EMISSÃO/DISPENSA de notificações legais (ato probatório do rito do
  // art. 328). Distribuição espelha impound:transition/inspect (gestão+admins). A DUE-marking é do SISTEMA (job).
  "impound:notify",
  // Ω5P PR-10a (D-Ω5P-REL) — Liberação I5 (sibling do impound). release:process = montar o dossiê (recipient +
  // requirement checks). release:approve = ATO DA AUTORIDADE (D-Ω5P-12; stand-in tenant_admin+manager até o
  // authority-portal Fase 5). Os SALTOS da FSM reusam impound:transition. Distribuição gestão+admins.
  "release:process",
  "release:approve",
  // Ω5P PR-13b (D-Ω5P-AUC-APPRAISE) — SIGILO da avaliação do leilão (art. 28): registrar/ler appraisal_amount +
  // min_bid_amount. EIXO PRÓPRIO mais ESTREITO que impound:read (o valor sigiloso não vaza a quem só lê o processo);
  // distribuição gestão+admins = impound:transition (NÃO finance/inventory/support/campo). As transições da máquina de
  // venda (prep/lot/sale/close/default/reclaim) REUSAM impound:transition; só o registro/leitura da avaliação exige esta.
  "auction:appraise",
  "auction:reclaim",
  // Ω-VID PR-04 (D-Ω-VID-01) — merge manual de ThirdPartyVehicleIdentity: fundir 2 identidades de veículo de
  // terceiro (irreversível na prática — move ImpoundProcess.identity_id + marca a origem MERGED). EIXO PRÓPRIO,
  // NÃO coberto por impound:update (mesmo padrão de release:approve/auction:appraise: ato de peso maior que
  // corrigir metadado). Distribuição: tenant_admin/super_admin/platform_admin (herdada do catálogo integral/
  // filtrado) + manager (lista explícita abaixo) — coordenador-de-acessos aprovou exatamente esta distribuição
  // na junta de arquitetura (J-OMEGA-VID.md §3).
  "vehicle_identity:merge",
  "service_quotes:update",
  "service_quotes:approve",
  "work_order_financials:update",
  "financial_accounts:update",
  "financial_titles:update",
  // B-LEG-M04-02a (decisão do dono, Q7 opção B) — granularidade do Financeiro. `financial_titles:<ação>`
  // continua sendo a chave GERAL (vale para os dois lados); `financial_receivables:<ação>` e
  // `financial_payables:<ação>` valem só para o seu lado. Excluir vira chave PRÓPRIA (não é mais `update`).
  // Concessão: admins por herança do catálogo; `finance`/`legacy_finance` recebem só a geral de excluir;
  // o complemento "lançar títulos" NÃO exclui. Nenhum perfil pronto carrega um lado sozinho (isso é do M11-07).
  "financial_titles:delete",
  "financial_receivables:read",
  "financial_receivables:create",
  "financial_receivables:update",
  "financial_receivables:delete",
  "financial_payables:read",
  "financial_payables:create",
  "financial_payables:update",
  "financial_payables:delete",
  "professional_statements:update",
  "financial_entries:update",
  "financial_entries:reverse",
  // B-SAN3-12a (§4.4, decisão do dono 24/10: "admin, mas deve existir a opcao do financeiro receber esse privilegio")
  // — DESFAZER conciliação. Concessão: tenant_admin (herança, filtro não-`platform:`) e super_admin/platform_admin
  // (catálogo integral); `finance` NÃO — recebe só por política da organização (`finance.unreconcile_delegated_to_finance`).
  "financial_entries:unreconcile",
  // Ω4-7 — Cheque (instrumento de pagamento). read {…,finance,manager,auditor,viewer}; create/update {…,finance}.
  // As transições que MOVEM caixa (/clear,/bounce) exigem também financial_entries:create (gate na rota).
  "cheques:update",
  // B-SAN3-12a (§4.3, decisão do dono 24/10: "trocar a vinculacao do cheque [...] requer privilegios altos") — tirar
  // ou trocar o título de um cheque. Concessão: tenant_admin (herança) e super_admin/platform_admin; `finance` NÃO.
  "cheques:unlink_title",
  // Ω4-6 — Fechamento de período (trava retroativa). read {super,platform,tenant_admin,finance,manager,
  // auditor,viewer}; close {…,finance}; reopen só admins (override administrativo — fora de finance,
  // separação de funções RN-FIN-009).
  "financial_period:read",
  "financial_period:close",
  "financial_period:reopen",
  "fuel_logs:read",
  "fuel_logs:create",
  "fuel_logs:update",
  "maintenance_orders:read",
  "maintenance_orders:create",
  "maintenance_orders:update",
  "fines:read",
  "fines:create",
  "fines:update",
  "insurance_policies:read",
  "insurance_policies:create",
  "insurance_policies:update",
  "damages:read",
  "damages:create",
  "damages:update",
  "inventory_items:read",
  "inventory_items:create",
  "inventory_items:update",
  "stock_movements:read",
  "stock_movements:create",
  "cycle_counts:read",
  "cycle_counts:create",
  "purchase_orders:read",
  "purchase_orders:create",
  "field_location:read",
  "field_location:send",
  "field_location:history",
  "field_operator:read",
  "field_operator:action",
  "field_dispatch:read",
  "field_dispatch:create",
  "field_dispatch:update",
  "field_dispatch:cancel",
  "field_dispatch:reassign",
  "logistics:read",
  "logistics_routes:read",
  "billing:read",
  "invoices:read",
  "payments:read",
  "reports:read",
  "reports:money:read",
  "reports:export",
  "commissions:read",
  "commissions:read_own",
  "commissions:manage_policy",
  "commissions:calculate",
  "commissions:approve",
  "commissions:adjust",
  "commissions:settle",
  "commissions:audit",
  "expense_report:read",
  "expense_report:read_own",
  "expense_report:create",
  "expense_report:update",
  "expense_report:submit",
  "expense_report:approve_manager",
  "expense_report:approve_finance",
  "expense_report:return",
  "expense_report:reject",
  "expense_report:pay",
  "expense_policy:read",
  "expense_policy:manage",
  "expense_receipt:attach",
  "expense_sync:write",
  "expense_audit:read",
  "os.manage",
  "os.read",
  "inventory.manage",
  "inventory.read",
  "finance.manage",
  "finance.read",
  "finance:read",
  // B-LEG-M07-01 — configuração fiscal versionada. A leitura inclui somente DTOs
  // allowlisted; a referência da credencial do cofre nunca atravessa a API.
  "fiscal_config:manage",
  "notifications:read",
  "notifications:update",
  // Ω4C PR-04 (D-Ω4C-NOTIF-RBAC) — criar/gerir/broadcast notificações AGENDADAS (PRIVADA/PÚBLICA/PERSONALIZADA).
  // Separada de read/update (que ficam no PRÓPRIO inbox, amplas). Concedida só a gestão/operação: super_admin,
  // platform_admin, tenant_admin, manager, operator, field_dispatcher (NÃO campo/finance/auditor/viewer/support).
  "notifications:create",
  // Ω4C PR-11 (D-Ω4C-SESS-PERM) — Sessões de usuário (Controle > Usuários). `sessions:read` = listar
  // sessões ativas / histórico de acessos (tenant_admin + auditor + admins). `sessions:revoke` =
  // ADMINISTRATIVA forte (encerrar a sessão de outro usuário): SÓ tenant_admin/super_admin/platform_admin —
  // auditor lê mas NÃO revoga (não escala). Ambas herdadas por tenant_admin (filtro não-`platform:`).
  "sessions:read",
  "sessions:revoke",
  "tenant_checklists:read",
  "tenant_checklists:create",
  "tenant_checklists:update",
  "tenant_checklists:publish",
  "checklist_runs:read",
  "checklist_runs:create",
  "checklist_runs:update",
  "checklist_runs:complete",
  "checklist_runs:acknowledge",
  // CHECKLIST P1 PR-03 (D-CHK-P1-REOPEN-RBAC) — REABRIR vistoria concluída: a run terminal NÃO é editada,
  // nasce uma NOVA versão vinculada + auditoria. Permissão SEPARADA de `checklist_runs:update` de propósito —
  // o campo (field_technician/technician) tem `update` e não pode destravar a própria assinatura. Distribuição:
  // super_admin/platform_admin (catálogo integral), tenant_admin (herança, filtro não-`platform:`) e manager
  // (gestão da operação). NÃO operator/field_dispatcher/finance/inventory/auditor/viewer/support.
  "checklist_runs:reopen",
  // Ω4C PR-12 (D-Ω4C-TELE-PERM) — LEITURA do console de Telemetria (Acessos/Quilometragem/Rastreamento/
  // Recusas/Dispositivos do AutEM Mobile). Concedida a gestão/despacho/auditoria: tenant_admin [auto, filtro
  // não-`platform:`], manager, field_dispatcher, auditor (+ super/platform admins). NÃO field_technician
  // (o campo ENVIA telemetria via field_location:send, não LÊ o console). A INGESTÃO reusa field_location:send
  // — o consent-gate LGPD é o controle real, não uma permissão nova.
  "telemetry:read",
  // Ω5P PR-18a (D-Ω5P-AUTH-03) — provisionar a credencial da AUTORIDADE SOLICITANTE (authority-portal): criar,
  // rotacionar senha, suspender/revogar, listar. Distribuição por HERANÇA do catálogo (SEM lista explícita): só
  // super_admin/platform_admin (catálogo integral) + tenant_admin (filtro não-`platform:`). NÃO manager/operator/
  // finance/inventory/etc — SoD: quem OPERA o pátio não PROVISIONA a autoridade (que SOLICITA a remoção). A
  // credencial provisionada NÃO recebe roles/permissions do ERP e NÃO alcança /api/v1.
  "authority_credentials:manage",
  // Ω-VID PR-04 (D-Ω-VID-01) — estorno administrativo do merge de identidade (unmerge-admin): reverte
  // confidence/canonical_identity_id, mas NUNCA os ImpoundProcess.identity_id já movidos (limitação
  // documentada). Prefixo "platform:" (mesma convenção de authority_credentials:manage acima): distribuição por
  // HERANÇA do catálogo — TENANT_ADMIN_PERMISSIONS filtra tudo "platform:", então só super_admin/platform_admin
  // (os únicos 2 papéis com o catálogo INTEGRAL) a possuem. É a permissão MAIS restrita alcançável nesta
  // arquitetura de papéis — a mais estreita do módulo inteiro de identidade de veículo, coerente com "estorno
  // administrativo" sendo ato mais sensível que o próprio merge (vehicle_identity:merge, que tenant_admin/
  // manager também têm).
  "platform:vehicle-identity-unmerge:manage",
  "parties:read",
  "parties:read_personal",
  "parties:create",
  "parties:update",
  "parties:merge",
  // B-LEG-M09-01 — fundação de remoção e prestadores: unidade da autoridade, veículo/reboque de
  // prestador e motorista terceirizado. As chaves nascem com a fundação (precedente parties:* do
  // M08-01); os guards de tela entram nos blocos 02/03/06. Distribuição: admins (catálogo integral /
  // filtro não-platform) + perfis legados no mapa abaixo.
  "authority_units:read",
  "authority_units:create",
  "authority_units:update",
  "provider_vehicles:read",
  "provider_vehicles:create",
  "provider_vehicles:update",
  "tow_drivers:read",
  "tow_drivers:create",
  "tow_drivers:update",
  "parties:external_lookup",
  // B-LEG-M08-07 — dados do emitente e conta de remessa sao administracao da organizacao;
  // o cadastro de transportadores autorizados tambem atende o complemento legado especifico.
  "organization_legal:manage",
  "parties:bank_account_manage",
  "parties:screen_authorized_transporters",
  // B-LEG-M10-01a — canal do app do guincho e as três telas do app (D-MIG-PERMISSAO-POR-TELA;
  // D-DONO-1611-APP-SO-GUINCHO). Distribuição: super_admin/platform_admin (catálogo inteiro) e
  // tenant_admin (filtro não-platform:) herdam por construção; field_technician e technician recebem
  // explicitamente. NENHUM perfil legacy_* recebe: o app é só do guincheiro, vistoriador e pátio usam a
  // web responsiva. Nesta fatia o canal é informativo (a recusa dura é do B-LEG-M10-07).
  "mobile:tow:access",
  "screen:mobile.workOrders",
  "screen:mobile.towExecution",
  "screen:mobile.towInspection",
  "parties:update_address",
  ...LEGACY_ACCESS_PERMISSION_KEYS,
] as const;

export type Permission = (typeof PERMISSION_CATALOG)[number];

export const STANDARD_ROLES = [
  "super_admin",
  "tenant_admin",
  "manager",
  "field_dispatcher",
  "technician",
  "viewer",
] as const;

// Exportado no ciclo 2 do B-O6R-01 SÓ para o snapshot de contrato (tests/core-saas-role-authority);
// o VALOR é o mesmo desde a origem — exportar não muda um byte do que os consumidores recebem.
export const LEGACY_ROLES = [
  "platform_admin",
  "operator",
  "finance",
  "inventory",
  "field_technician",
  "auditor",
  "support",
] as const;

export const DEFAULT_ROLES = [
  ...STANDARD_ROLES,
  ...LEGACY_ROLES,
  ...LEGACY_ACCESS_ROLE_KEYS,
] as const;

export type Role = (typeof DEFAULT_ROLES)[number];

// -----------------------------------------------------------------------------------------------
// B-O6R-01 (Ω6R-SEC-001) — allowlist FECHADA POR CONSTRUÇÃO de papéis atribuíveis por tenant.
// O defeito: `users.manage` numa organização atribuía `super_admin`/`platform_admin` — papéis de
// PLATAFORMA — e o portador passava a operar /api/v1/platform/* contra todas as organizações
// (platform-permissions.ts concede plataforma pela PRESENÇA do papel). O filtro que parecia
// proteger (TENANT_ADMIN_PERMISSIONS) bloqueia as permissões "platform:", não o papel.
// O conserto: papéis de plataforma NUNCA são atribuíveis pelos fluxos de tenant. A fronteira
// legítima de provisionamento de plataforma é o seed (prisma/seed-users.ts, escrita direta no
// banco) e uma futura rota de plataforma (pendência P-O6R-B01-PROMOCAO-PLATAFORMA) — nunca
// POST/PATCH /users.
// -----------------------------------------------------------------------------------------------

// -----------------------------------------------------------------------------------------------
// Ciclo 2 (R-B-O6R-01-ciclo1, B-2 + B-3) — FONTE ÚNICA de autoridade, derivação por INCLUSÃO.
// A decisão "este papel é de plataforma ou de tenant?" é tomada UMA vez, aqui, papel a papel.
// Não existe default: papel novo em DEFAULT_ROLES sem entrada neste mapa é chave faltante no
// `satisfies Record<Role, …>` e o `npm run check` reprova (drill 2 do ciclo 2 executa essa
// mutação e anexa o vermelho). O guard anterior (`_RolePartitionIsExhaustive`) foi APAGADO:
// com `TenantAssignableRole = Exclude<Role, PlatformRole>` a partição era verdadeira por
// definição e aquele tipo não tinha estado capaz de reprovar nada (adendo ao B-2, provado por
// compilação no relatório do ciclo 1).
// -----------------------------------------------------------------------------------------------

export const ROLE_AUTHORITY = {
  super_admin: "platform",
  tenant_admin: "tenant",
  manager: "tenant",
  field_dispatcher: "tenant",
  technician: "tenant",
  viewer: "tenant",
  platform_admin: "platform",
  operator: "tenant",
  finance: "tenant",
  inventory: "tenant",
  field_technician: "tenant",
  auditor: "tenant",
  support: "tenant",
  legacy_consultation: "tenant",
  legacy_management_consultation: "tenant",
  legacy_yard_operator: "tenant",
  legacy_release_operator: "tenant",
  legacy_yard_supervisor: "tenant",
  legacy_unit_manager: "tenant",
  legacy_unit_authority_manager: "tenant",
  legacy_finance: "tenant",
  legacy_complement_void_impound: "tenant",
  legacy_complement_revert_release: "tenant",
  legacy_complement_issue_fiscal_document: "tenant",
  legacy_complement_manage_fiscal_documents: "tenant",
  legacy_complement_read_fiscal_documents: "tenant",
  legacy_complement_manage_financial_titles: "tenant",
  legacy_complement_manage_users: "tenant",
  legacy_complement_notify_presentations: "tenant",
  legacy_complement_transport_authorizations: "tenant",
  legacy_complement_management_reports: "tenant",
} as const satisfies Record<Role, "platform" | "tenant">;

export type RoleAuthority = (typeof ROLE_AUTHORITY)[Role];

// Os tipos derivam por mapped type DA MESMA FONTE — nunca por Exclude de um literal paralelo.
export type PlatformRole = {
  [K in Role]: (typeof ROLE_AUTHORITY)[K] extends "platform" ? K : never;
}[Role];

export type TenantAssignableRole = {
  [K in Role]: (typeof ROLE_AUTHORITY)[K] extends "tenant" ? K : never;
}[Role];

// Os DOIS conjuntos derivam por INCLUSÃO do mapa, na ordem de DEFAULT_ROLES — mesmo conteúdo e
// mesma ordem que os consumidores de deploy (seed/provision-rbac) sempre observaram; o snapshot
// em tests/fixtures/role-catalog-contract.snapshot.json pina isso. Se um papel escapasse do
// `satisfies` sem classificação, ele cairia FORA dos dois conjuntos: assertAssignableRole o
// negaria (403) e o teste de partição ficaria vermelho — a omissão nunca vira permissão.
export const PLATFORM_ROLES: readonly PlatformRole[] = DEFAULT_ROLES.filter(
  (role): role is PlatformRole => ROLE_AUTHORITY[role] === "platform",
);

export const TENANT_ASSIGNABLE_ROLES: readonly TenantAssignableRole[] = DEFAULT_ROLES.filter(
  (role): role is TenantAssignableRole => ROLE_AUTHORITY[role] === "tenant",
);

const platformRoleSet = new Set<string>(PLATFORM_ROLES);
const tenantAssignableRoleSet = new Set<string>(TENANT_ASSIGNABLE_ROLES);

export function isPlatformRole(role: string): role is PlatformRole {
  return platformRoleSet.has(normalizeRole(role));
}

export function isTenantAssignableRole(role: string): role is TenantAssignableRole {
  return tenantAssignableRoleSet.has(normalizeRole(role));
}

export class RoleNotAssignableError extends Error {
  readonly statusCode = 403;
  readonly code = "FORBIDDEN";
  readonly reason = "role_not_assignable";

  constructor(role: string) {
    super(`Role is not assignable by tenant flows: ${role}`);
    this.name = "RoleNotAssignableError";
  }
}

// O validador dos QUATRO pontos divergentes (create/update × prisma/memória) e do escritor sem
// rota (store.assignRoleToUser). Papel fora do catálogo continua sendo 400 (invalid_role) nos
// validadores chamadores; papel de PLATAFORMA vira 403 role_not_assignable AQUI.
export function assertAssignableRole(role: Role): Role {
  if (!tenantAssignableRoleSet.has(role)) {
    throw new RoleNotAssignableError(role);
  }

  return role;
}

export type RoleDefinition = {
  readonly role: Role;
  readonly permissions: readonly Permission[];
};

export type AdminRole = "super_admin" | "platform_admin" | "tenant_admin";
export type AdminGrant = {
  readonly permission: string;
  readonly roles: readonly AdminRole[];
  readonly decisionRef: string;
};
export type AdminWithdrawal = {
  readonly permission: string;
  readonly roles: readonly AdminRole[];
  readonly decisionRef: string;
};

export const ADMIN_EXPLICIT_GRANTS: readonly AdminGrant[] = [
  { permission: "financial_entries:reverse", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1206" },
  { permission: "payouts:read", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:manage_rules", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:finance.payouts", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:patios.yardPayoutRules", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "impound:read_other_destinations", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "impound:read_judicial_removals", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "screen:patios.otherDestinations", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "screen:patios.judicialRemovals", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "impound:read_dashboard", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "screen:reports.processMovements", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "screen:reports.removals", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "users:grant_organization_view", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
];
export const ADMIN_WITHDRAWN: readonly AdminWithdrawal[] = [];
export const ADMIN_BASELINE = new Set<string>(ADMIN_INHERITANCE_BASELINE);

export function isAdminRole(role: string): role is AdminRole {
  return role === "super_admin" || role === "platform_admin" || role === "tenant_admin";
}

export function isNominallyApproved(
  role: AdminRole,
  permission: string,
  grants: readonly AdminGrant[] = ADMIN_EXPLICIT_GRANTS,
): boolean {
  return grants.some((grant) => grant.permission === permission && grant.roles.includes(role));
}

export function isAdminPermissionAllowedForRole(
  role: AdminRole,
  permission: string,
  baseline: ReadonlySet<string> = ADMIN_BASELINE,
  grants: readonly AdminGrant[] = ADMIN_EXPLICIT_GRANTS,
  withdrawn: readonly AdminWithdrawal[] = ADMIN_WITHDRAWN,
): boolean {
  if (role === "tenant_admin" && permission.startsWith("platform:")) return false;
  if (withdrawn.some((item) => item.permission === permission && item.roles.includes(role))) return false;
  return baseline.has(permission) || isNominallyApproved(role, permission, grants);
}

// A fonte de cada papel é filtrada antes da união: outro papel não-admin conserva seu direito.
export function deriveAdminPermissions<T extends string>(
  role: AdminRole,
  catalog: readonly T[],
  baseline: ReadonlySet<string> = ADMIN_BASELINE,
  grants: readonly AdminGrant[] = ADMIN_EXPLICIT_GRANTS,
  withdrawn: readonly AdminWithdrawal[] = ADMIN_WITHDRAWN,
): T[] {
  return catalog.filter((permission) => isAdminPermissionAllowedForRole(role, permission, baseline, grants, withdrawn));
}

const SUPER_ADMIN_PERMISSIONS = deriveAdminPermissions("super_admin", PERMISSION_CATALOG);
const PLATFORM_ADMIN_PERMISSIONS = deriveAdminPermissions("platform_admin", PERMISSION_CATALOG);
const TENANT_ADMIN_PERMISSIONS = deriveAdminPermissions("tenant_admin", PERMISSION_CATALOG);

const PARTY_PERMISSIONS_BY_LEGACY_ROLE = {
  legacy_consultation: ["parties:read"],
  legacy_management_consultation: ["parties:read"],
  legacy_yard_operator: ["parties:read", "parties:read_personal", "parties:create"],
  legacy_release_operator: ["parties:read", "parties:read_personal", "parties:create"],
  legacy_yard_supervisor: [
    "parties:read",
    "parties:read_personal",
    "parties:create",
    "parties:update",
  ],
  legacy_unit_manager: [
    "parties:read",
    "parties:read_personal",
    "parties:create",
    "parties:update",
    "parties:update_address",
    "parties:merge",
  ],
  legacy_unit_authority_manager: [
    "parties:read",
    "parties:read_personal",
    "parties:create",
    "parties:update",
    "parties:update_address",
    "parties:merge",
  ],
  legacy_finance: ["parties:read", "parties:read_personal", "parties:create"],
  legacy_complement_notify_presentations: [
    "parties:read",
    "parties:read_personal",
    "parties:update_address",
  ],
  legacy_complement_transport_authorizations: [
    "parties:screen_authorized_transporters",
  ],
} as const satisfies Partial<Record<LegacyAccessRole, readonly Permission[]>>;

const EXTERNAL_LOOKUP_PERMISSIONS_BY_LEGACY_ROLE = {
  legacy_yard_operator: ["parties:external_lookup"],
  legacy_yard_supervisor: ["parties:external_lookup", "parties:update_address"],
} as const satisfies Partial<Record<LegacyAccessRole, readonly Permission[]>>;

// B-LEG-M09-01 — fundação de remoção: leitura para consulta/operação; gestão de reboque e motorista
// para supervisor e gestores; o complemento "Veículos autorizados a transportar" ganha o cadastro
// de veículo do prestador (paridade com a tela antiga). Provisionamento de autoridade continua SoD
// dos gestores (authority_credentials:manage segue só admins).
const M09_FOUNDATION_PERMISSIONS_BY_LEGACY_ROLE = {
  legacy_consultation: ["authority_units:read", "provider_vehicles:read", "tow_drivers:read"],
  legacy_management_consultation: ["authority_units:read", "provider_vehicles:read", "tow_drivers:read"],
  legacy_yard_operator: ["authority_units:read", "provider_vehicles:read", "tow_drivers:read"],
  legacy_release_operator: ["authority_units:read", "provider_vehicles:read", "tow_drivers:read"],
  legacy_yard_supervisor: [
    "authority_units:read",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
  ],
  legacy_unit_manager: [
    "authority_units:read",
    "authority_units:create",
    "authority_units:update",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
  ],
  legacy_unit_authority_manager: [
    "authority_units:read",
    "authority_units:create",
    "authority_units:update",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
  ],
  legacy_finance: ["provider_vehicles:read", "tow_drivers:read"],
  legacy_complement_transport_authorizations: [
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
  ],
} as const satisfies Partial<Record<LegacyAccessRole, readonly Permission[]>>;

const legacyAccessRolePermissions = Object.fromEntries(
  LEGACY_ACCESS_ROLE_KEYS.map((role) => [
    role,
    [
      ...LEGACY_ACCESS_ROLE_PERMISSIONS[role],
      ...(PARTY_PERMISSIONS_BY_LEGACY_ROLE[role as keyof typeof PARTY_PERMISSIONS_BY_LEGACY_ROLE] ?? []),
      ...(M09_FOUNDATION_PERMISSIONS_BY_LEGACY_ROLE[role as keyof typeof M09_FOUNDATION_PERMISSIONS_BY_LEGACY_ROLE] ?? []),
      ...(EXTERNAL_LOOKUP_PERMISSIONS_BY_LEGACY_ROLE[role as keyof typeof EXTERNAL_LOOKUP_PERMISSIONS_BY_LEGACY_ROLE] ?? []),
    ],
  ]),
) as unknown as Record<LegacyAccessRole, readonly Permission[]>;

legacyAccessRolePermissions.legacy_complement_transport_authorizations = [
  ...(LEGACY_ACCESS_ROLE_PERMISSIONS.legacy_complement_transport_authorizations as readonly Permission[]),
  ...M09_FOUNDATION_PERMISSIONS_BY_LEGACY_ROLE.legacy_complement_transport_authorizations,
  ...PARTY_PERMISSIONS_BY_LEGACY_ROLE.legacy_complement_transport_authorizations,
];

export const ROLE_PERMISSIONS = {
  super_admin: SUPER_ADMIN_PERMISSIONS,
  tenant_admin: TENANT_ADMIN_PERMISSIONS,
  manager: [
    "faq:read",
    "faq:manage",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "legacy_archive:read",
    "legacy_archive:read_financial",
    "legacy_archive:read_yard",
    "legacy_archive:read_media",
    // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: manager = read).
    "billing:read",
    "dashboard:read",
    "users.read",
    "audit.read",
    "audit:read",
    // Ω2-e (Parâmetros): Configurações é território admin. Manager só LÊ (matriz: Configurações manager R);
    // o update fica com super_admin/tenant_admin via catálogo integral.
    "tenant_settings:read",
    "os.manage",
    "os.read",
    "inventory.read",
    "finance.read",
    "fiscal_documents:read",
    "fiscal_config:manage",
    "notifications:read",
    "notifications:update",
    // Ω4C PR-04 — manager cria/gere notificações agendadas (gestão).
    "notifications:create",
    "work_orders:read",
    "work_orders:comment",
    "work_orders:create",
    "work_orders:update",
    "work_orders:assign",
    "work_orders:status",
    "work_orders:cancel",
    "work_orders:mileage_correct",
    // B-O6R-07a (Ω6R-SEC-002) — o manager é o aprovador default (APPROVAL_LIMITS.md l.38-42). É a ÚNICA
    // concessão explícita deste bloco: tenant_admin/super_admin/platform_admin recebem por herança
    // (TENANT_ADMIN_PERMISSIONS = catálogo sem `platform:`; os dois admins = PERMISSION_CATALOG inteiro),
    // que é como recebem todos os demais `work_orders:*` — medido, não presumido.
    "work_orders:approve",
    "customers:read",
    "customers:create",
    "customers:update",
    "vehicles:read",
    "teams:read",
    "vehicles:create",
    "vehicles:update",
    "teams:create",
    "teams:update",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "financial_institutions:manage",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "document_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "screen:patios:processo:fotos",
    "charging:read",
    "charging:project",
    "charging:reverse_settlement",
    "impound_payments:cancel",
    "impound_payments:read",
    "impound_payments:requery",
    "screen:billing_catalog",
    "screen:financial_receipt_detail",
    "screen:impound_charges",
    "screen:impound_online_payment",
    "screen:impound_settlement",
    "service_quotes:read",
    "work_order_financials:read",
    "financial_accounts:read",
    "financial_titles:read",
    // Ω4C PR-03 — manager LÊ o Extrato do profissional (não escreve; write = finance+admins).
    "professional_statements:read",
    "financial_entries:read",
    "cheques:read",
    // Ω4-6 — manager LÊ o fechamento de período (não fecha/reabre).
    "financial_period:read",
    "service_catalog:create",
    "price_tables:create",
    "branches:create",
    "suppliers:create",
    "operator_profiles:create",
    "tags:create",
    "pois:create",
    "tariffs:create",
    "yard:create",
    "jurisdiction:create",
    "impound:create",
    "charging:create",
    // Ω5P PR-10a — gestão registra a quitação (dinheiro) e conduz o dossiê/ato de liberação I5.
    "charging:settle",
    // B-PATIO-REC-01 — gerar a cobrança on-line da taxa de pátio (= charging:settle).
    "charging:online_payment",
    "release:process",
    "release:approve",
    // Ω5P PR-13b — gestão registra/lê a avaliação sigilosa do leilão (art. 28; = impound:transition).
    "auction:appraise",
    "auction:manage",
    "auction:pickup",
    "auction:record_result",
    "auction:reclaim",
    // Ω-VID PR-04 — gestão pode mergear identidades de veículo de terceiro (D-Ω-VID-01, aprovado pela junta).
    "vehicle_identity:merge",
    "service_quotes:create",
    "work_order_financials:create",
    "service_catalog:update",
    "price_tables:update",
    "branches:update",
    "suppliers:update",
    "operator_profiles:update",
    "tags:update",
    "vehicle_types:manage",
    "document_types:manage",
    "holidays:manage",
    "pois:update",
    "tariffs:update",
    "yard:update",
    "jurisdiction:update",
    "impound:update",
    "impound:correct_entry_date",
    "late_entry:grant",
    "impound:transition",
    "impound:inspect",
    "impound:photos_upload_documents",
    "impound:photos_upload_repairs",
    "screen:patios:processo:fotos:invalidar",
    "impound:allocate",
    "impound:notify",
    "parties:read",
    "parties:read_personal",
    "screen:registry.parties",
    "service_quotes:update",
    "service_quotes:approve",
    "work_order_financials:update",
    "fuel_logs:read",
    "fuel_logs:create",
    "fuel_logs:update",
    "maintenance_orders:read",
    "maintenance_orders:create",
    "maintenance_orders:update",
    "fines:read",
    "fines:create",
    "fines:update",
    "insurance_policies:read",
    "insurance_policies:create",
    "insurance_policies:update",
    "damages:read",
    "damages:create",
    "damages:update",
    // F7a (Estoque core): manager gerencia itens e movimenta (navigation-matrix: manager E).
    "inventory_items:read",
    "inventory_items:create",
    "inventory_items:update",
    "stock_movements:read",
    "stock_movements:create",
    // F7b (Estoque avançado): manager conduz contagens cíclicas (quem conta).
    "cycle_counts:read",
    "cycle_counts:create",
    // PR-SCALE-1 — Pedidos de Compra: manager pede/aprova (RBAC_MATRIX "Purchasing"=request/approve) → read+create;
    // Reports (RBAC_MATRIX "Reports and analytics" dá escopo de relatório a todos os papéis).
    "purchase_orders:read",
    "purchase_orders:create",
    "reports:read",
    "reports:money:read",
    "reports:export",
    "field_location:read",
    "field_location:history",
    "field_operator:read",
    "field_dispatch:read",
    "field_dispatch:create",
    "field_dispatch:update",
    "field_dispatch:cancel",
    "field_dispatch:reassign",
    // Ω4C PR-12 — manager LÊ o console de Telemetria (gestão).
    "telemetry:read",
    "commissions:read",
    "commissions:manage_policy",
    "commissions:calculate",
    "commissions:approve",
    "expense_report:read",
    "expense_report:read_own",
    "expense_report:create",
    "expense_report:update",
    "expense_report:submit",
    "expense_report:approve_manager",
    "expense_report:return",
    "expense_policy:read",
    "expense_receipt:attach",
    "expense_sync:write",
    "tenant_checklists:read",
    "checklist_runs:read",
    // D-CHK-DISPATCH-CREATE — manager NÃO cria run (create só operator+admins, conforme RBAC_MATRIX:44
    // "read/complete-by-scope"). `checklist_runs:update` e `checklist_runs:acknowledge` eram EXCEDENTES à
    // célula l.44 (P-RBAC-CHECKLIST-DRIFT) — convergido no B-SAN3-04a (item 15): revogados aqui e, no banco
    // já provisionado, pela lista nomeada DELIBERATE_REVOCATIONS (scripts/provision-rbac.ts, passo 3-bis).
    // `complete` fica: a matriz o nomeia ("complete-by-scope"; escopo → P-SAN3-04A-CHECKLIST-POR-ESCOPO-ESCRITORIO).
    "checklist_runs:complete",
    // CHECKLIST P1 PR-03 (D-CHK-P1-REOPEN-RBAC) — o GESTOR reabre a vistoria concluída (nova versão auditada).
    // É o único papel não-admin com a permissão: quem preenche no campo não destrava a própria assinatura.
    "checklist_runs:reopen",
    // B-LEG-M12-08 — a main já publicou as chaves M11-03; FIN/GEST lê, cria e edita.
    "cost_centers:read",
    "cost_centers:create",
    "cost_centers:update",
    "financial_categories:read",
    "financial_categories:create",
    "financial_categories:update",
  ],
  technician: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "dashboard:read",
    // PR-SCALE-1 — Reports (RBAC_MATRIX "Reports and analytics" dá escopo de relatório a todos os papéis).
    "reports:read",
    "os.read",
    "inventory.read",
    "notifications:read",
    "notifications:update",
    "customers:read",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "fuel_logs:read",
    "maintenance_orders:read",
    "fines:read",
    "damages:read",
    "damages:create",
    "work_orders:read",
    "work_orders:comment",
    "work_orders:update",
    "work_orders:status",
    "field_location:send",
    "commissions:read_own",
    "expense_report:read_own",
    "expense_report:create",
    "expense_report:update",
    "expense_report:submit",
    "expense_receipt:attach",
    "expense_sync:write",
    "checklist_runs:read",
    // D-CHK-DISPATCH-CREATE — paridade de campo com field_technician: o technician (STANDARD) responde a run
    // pré-criada, NÃO cria (create só operator+admins). read/update/complete/acknowledge mantidos.
    "checklist_runs:update",
    "checklist_runs:complete",
    "checklist_runs:acknowledge",
    // B-LEG-M10-01a — o app do guincho e as suas três telas (D-DONO-1611-APP-SO-GUINCHO).
    "mobile:tow:access",
    "screen:mobile.workOrders",
    "screen:mobile.towExecution",
    "screen:mobile.towInspection",
  ],
  field_dispatcher: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "dashboard:read",
    // PR-SCALE-1 — Reports (escopo de relatório a todos os papéis). NÃO recebe purchase_orders (Purchasing=none p/ despacho).
    "reports:read",
    "os.read",
    "customers:read",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "financial_institutions:manage",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "fuel_logs:read",
    "maintenance_orders:read",
    "fines:read",
    // F6 (Mapa real): despachante ve o badge "sem seguro" no pin (screen-element-map §Mapa)
    "insurance_policies:read",
    "work_orders:read",
    "work_orders:comment",
    "work_orders:create",
    "work_orders:assign",
    "work_orders:status",
    "field_location:read",
    "field_location:history",
    "field_operator:read",
    "field_operator:action",
    "field_dispatch:read",
    "field_dispatch:create",
    "field_dispatch:update",
    "field_dispatch:cancel",
    "field_dispatch:reassign",
    // Ω4C PR-12 — o operador de despacho LÊ o console de Telemetria (opera o campo).
    "telemetry:read",
    "notifications:read",
    "notifications:update",
    // Ω4C PR-04 — o operador de despacho cria/gere notificações agendadas (operação).
    "notifications:create",
  ],
  viewer: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "dashboard:read",
    "users.read",
    "os.read",
    "inventory.read",
    "finance.read",
    "notifications:read",
    "customers:read",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "financial_accounts:read",
    "financial_titles:read",
    // Ω4C PR-03 — viewer LÊ o Extrato do profissional (read-only).
    "professional_statements:read",
    "financial_entries:read",
    "cheques:read",
    // Ω4-6 — viewer LÊ o fechamento de período (read-only).
    "financial_period:read",
    "fuel_logs:read",
    "maintenance_orders:read",
    "fines:read",
    "insurance_policies:read",
    "damages:read",
    // F7a (Estoque core): viewer só lê (mirror vehicles:read grants).
    "inventory_items:read",
    "stock_movements:read",
    // F7b (Estoque avançado): viewer lê contagens cíclicas (read-only).
    "cycle_counts:read",
    // PR-SCALE-1 — Pedidos de Compra: viewer consulta (espelha inventory_items:read) → só read;
    // Reports (escopo de relatório a todos os papéis).
    "purchase_orders:read",
    "reports:read",
    "work_orders:read",
    "field_location:read",
    "field_operator:read",
    "field_dispatch:read",
    "tenant_checklists:read",
    "checklist_runs:read",
  ],
  platform_admin: PLATFORM_ADMIN_PERMISSIONS,
  operator: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "legacy_archive:read",
    "legacy_archive:read_yard",
    "legacy_archive:read_media",
    "dashboard:read",
    "os.manage",
    "os.read",
    "inventory.read",
    "notifications:read",
    "notifications:update",
    // Ω4C PR-04 — o operador (despacho web) cria/gere notificações agendadas (operação).
    "notifications:create",
    "customers:read",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "financial_institutions:manage",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "parties:external_lookup",
    "screen:patios:processo:fotos",
    "impound:photos_upload_repairs",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "service_quotes:create",
    "work_order_financials:create",
    "service_quotes:update",
    "service_quotes:approve",
    "work_order_financials:update",
    "fuel_logs:read",
    "fuel_logs:create",
    "fuel_logs:update",
    "maintenance_orders:read",
    "maintenance_orders:create",
    "maintenance_orders:update",
    "fines:read",
    "insurance_policies:read",
    "damages:read",
    "damages:create",
    // F7a (Estoque core): operator movimenta estoque mas NÃO gerencia itens
    // (navigation-matrix F7: operator E(mov)).
    "inventory_items:read",
    "stock_movements:read",
    "stock_movements:create",
    // F7b (Estoque avançado): operator conta (contagem cíclica), mas não recalcula ABC.
    "cycle_counts:read",
    "cycle_counts:create",
    // PR-SCALE-1 — Pedidos de Compra: operator REQUISITA (cria) e consulta. RBAC_MATRIX "Purchasing"=request
    // → capacidade de submeter/criar a requisição de compra (mesmo "request" de Inventory movements/Workflow).
    // Decisão D-SCALE-RBAC-PURCHASING (controle/decisoes.md): request→create enquanto não houver perm dedicada
    // de requisição×aprovação. Reports (escopo de relatório a todos os papéis).
    "purchase_orders:read",
    "purchase_orders:create",
    "reports:read",
    "work_orders:read",
    // B-SAN3-04a (A6) — RBAC_MATRIX.md:45 "create/edit": o Operador CRIA a OS (docs/03-atores-papeis.md:268, V/C/E;
    // o front já lhe oferecia "Nova OS" pelo alias os.manage — o backend passa a dizer o mesmo).
    "work_orders:create",
    "work_orders:comment",
    "work_orders:update",
    "work_orders:status",
    // Ω3F-7a — o Operador (despacho web = BASE) corrige o km que o app enviou.
    "work_orders:mileage_correct",
    "field_location:send",
    // Ω-ACESSO — o Operador opera o Mapa Operacional (despacha e acompanha campo): lê as localizações.
    "field_location:read",
    "field_dispatch:read",
    "field_dispatch:update",
    "commissions:read_own",
    "expense_report:read_own",
    "expense_report:create",
    "expense_report:update",
    "expense_report:submit",
    "expense_receipt:attach",
    "expense_sync:write",
    "checklist_runs:read",
    "checklist_runs:create",
    "checklist_runs:update",
    "checklist_runs:complete",
  ],
  finance: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "legacy_archive:read",
    "legacy_archive:read_financial",
    "legacy_archive:export",
    "legacy_archive:read_yard",
    "legacy_archive:read_media",
    "legacy_import:read",
    "legacy_import:read_holds",
    "legacy_import:read_reconciliation",
    // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: finance = full; a escrita é da plataforma, então aqui é leitura).
    "billing:read",
    "finance.manage",
    "finance.read",
    "fiscal_documents:read",
    // B-LEG-M03-01 — preserva a tela de Serviços já concedida ao Financeiro; o novo gate exige poder + tela.
    "screen:billing_catalog",
    "screen:financial_receipt_detail",
    "os.read",
    // B-SAN3-04a — P1/P2 do dono (D-SAN3-PLANO-OPCAO-B; CE-3/CE-5): RBAC_MATRIX.md:45 OS = read; :38 Clientes = read;
    // :41 Serviços = read. O Financeiro lê OS (fatura na aba da OS — B-SAN3-25) e monta orçamento.
    "work_orders:read",
    "customers:read",
    "service_catalog:read",
    // B-SAN3-04a — item 15: RBAC_MATRIX.md:43 modelos = read; :44 execuções = read (leitura incondicional, nada "por escopo").
    "tenant_checklists:read",
    "checklist_runs:read",
    "notifications:read",
    "notifications:update",
    "fuel_logs:read",
    "maintenance_orders:read",
    "fines:read",
    "fines:create",
    "fines:update",
    "insurance_policies:read",
    "insurance_policies:create",
    "insurance_policies:update",
    "damages:read",
    // F7a (Estoque core): finance só lê (navigation-matrix F7: finance R).
    "inventory_items:read",
    "stock_movements:read",
    // F7b (Estoque avançado): finance lê contagens cíclicas (read-only).
    "cycle_counts:read",
    // PR-SCALE-1 — Pedidos de Compra: finance consulta (RBAC_MATRIX "Purchasing"=budget-check) → só read;
    // Reports (finance-scoped).
    "purchase_orders:read",
    "reports:read",
    "reports:money:read",
    "reports:export",
    "commissions:read",
    "commissions:calculate",
    "commissions:approve",
    "commissions:adjust",
    "commissions:settle",
    "commissions:audit",
    "expense_report:read",
    "expense_report:approve_finance",
    "expense_report:return",
    "expense_report:reject",
    "expense_report:pay",
    "expense_policy:read",
    "expense_audit:read",
    "service_quotes:read",
    "work_order_financials:read",
    "financial_accounts:read",
    "financial_titles:read",
    // Ω4C PR-03 — a tesouraria LÊ e ESCREVE o Extrato do profissional (folha do profissional).
    "professional_statements:read",
    "financial_entries:read",
    "cheques:read",
    "document_types:read",
    "holidays:read",
    // Ω4-6 — a tesouraria LÊ e FECHA a competência; reopen (desfazer o controle) fica só com admins.
    "financial_period:read",
    "financial_period:close",
    "service_quotes:create",
    "work_order_financials:create",
    "financial_accounts:create",
    "financial_titles:create",
    "professional_statements:create",
    "financial_entries:create",
    "cheques:create",
    "service_quotes:update",
    "service_quotes:approve",
    "work_order_financials:update",
    "financial_accounts:update",
    "financial_titles:update",
    // B-LEG-M04-02a — a tesouraria opera contas, títulos e baixas (PLANO/M04.md:305): exclui pela chave
    // PRÓPRIA, não mais pela de editar. Os lados continuam cobertos pela geral.
    "financial_titles:delete",
    "professional_statements:update",
    "financial_entries:update",
    "holidays:manage",
    "financial_entries:reverse",
    "cheques:update",
    // B-LEG-M12-08 — a main já publicou as chaves M11-03; FIN/GEST lê, cria e edita.
    "cost_centers:read",
    "cost_centers:create",
    "cost_centers:update",
    "financial_categories:read",
    "financial_categories:create",
    "financial_categories:update",
    "document_types:manage",
  ],
  inventory: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "inventory.manage",
    "inventory.read",
    // F7a (Estoque core): inventory é DONO do estoque — gerencia itens e movimenta
    // (navigation-matrix F7: inventory F).
    "inventory_items:read",
    "inventory_items:create",
    "inventory_items:update",
    "stock_movements:read",
    "stock_movements:create",
    // F7b (Estoque avançado): inventory é DONO do estoque — conduz contagens cíclicas.
    "cycle_counts:read",
    "cycle_counts:create",
    // PR-SCALE-1 — Pedidos de Compra: inventory é DONO do estoque (RBAC_MATRIX "Purchasing"=stock-driven-request)
    // → read+create; Reports (inventory-scoped).
    "purchase_orders:read",
    "purchase_orders:create",
    "reports:read",
    "os.read",
    "notifications:read",
    "notifications:update",
    // B-SAN3-04a — item 15 (cél. 1 do item 56): RBAC_MATRIX.md:43 modelos = read; :44 execuções = "read/answer-by-scope"
    // → SÓ read. A parte "answer" é POR ESCOPO e o backend não aplica escopo por atribuição ao Estoque
    // (checklist.service.ts sem `assigned`/`not_assigned_to_actor`) — fail-closed: P-SAN3-04A-CHECKLIST-ESCOPO-ESTOQUE
    // (dono B-O6R-07c, que cria o escopo por objeto na vistoria).
    "tenant_checklists:read",
    "checklist_runs:read",
  ],
  field_technician: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "dashboard:read",
    // PR-SCALE-1 — Reports (field-scoped na RBAC_MATRIX). NÃO recebe purchase_orders (Purchasing=none p/ campo).
    "reports:read",
    "os.read",
    "inventory.read",
    "notifications:read",
    "notifications:update",
    "customers:read",
    // B-LEG-M02-01 / C03 — capacidade estreita: só a porta server-driven de vistoria do pátio.
    "impound:yard_checklist_create",
    "screen:patios:processo:fotos",
    "impound:photos_upload_documents",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "fuel_logs:read",
    "fuel_logs:create",
    "fuel_logs:update",
    "maintenance_orders:read",
    "fines:read",
    "damages:read",
    "damages:create",
    "work_orders:read",
    "work_orders:comment",
    "work_orders:update",
    "work_orders:status",
    "field_location:send",
    "field_dispatch:read",
    "field_dispatch:update",
    "commissions:read_own",
    "expense_report:read_own",
    "expense_report:create",
    "expense_report:update",
    "expense_report:submit",
    "expense_sync:write",
    // B-RDV-COMPROVANTE (§G.3, DONO P4) — o técnico de campo anexa o comprovante que fotografou ao
    // PRÓPRIO item de despesa (rota multipart própria; o lote continua recusando o tipo).
    "expense_receipt:attach",
    // D-CHK-DISPATCH-CREATE — "answer-assigned" (RBAC_MATRIX:44) para o guincheiro = RESPONDER a uma run
    // pré-criada pelo despacho: read (baixar a run da OS) + update (responder/marcar avaria/anexar) + complete
    // (concluir) + acknowledge (assinatura de ciência). NÃO recebe `checklist_runs:create` — a criação da run é
    // do despacho (efeito de domínio de field_dispatch:create) e dos caminhos operator/admins.
    // B-SAN3-04a — item 15 (C2-04): RBAC_MATRIX.md:43 modelos = read para o Técnico de Campo (baixa o modelo publicado).
    "tenant_checklists:read",
    "checklist_runs:read",
    "checklist_runs:update",
    "checklist_runs:complete",
    "checklist_runs:acknowledge",
    // B-LEG-M10-01a — o app do guincho e as suas três telas (D-DONO-1611-APP-SO-GUINCHO).
    "mobile:tow:access",
    "screen:mobile.workOrders",
    "screen:mobile.towExecution",
    "screen:mobile.towInspection",
  ],
  auditor: [
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "legacy_archive:read",
    "legacy_archive:read_financial",
    "legacy_archive:read_yard",
    "legacy_archive:read_people",
    "legacy_archive:read_access_log",
    "legacy_archive:read_media",
    // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: auditor = read).
    "billing:read",
    "dashboard:read",
    "users.read",
    "audit.read",
    "audit:read",
    // Ω4C PR-11 (D-Ω4C-SESS-PERM) — auditor LÊ sessões ativas/acessos (investigação), mas NÃO revoga
    // (sessions:revoke fica só com tenant_admin/super_admin/platform_admin — não escala).
    "sessions:read",
    // Ω2-e (Parâmetros): auditor lê as Configurações do tenant (somente leitura).
    "tenant_settings:read",
    "os.read",
    "inventory.read",
    "finance.read",
    "fiscal_documents:read",
    "notifications:read",
    "customers:read",
    "vehicles:read",
    "teams:read",
    "service_catalog:read",
    "price_tables:read",
    "branches:read",
    "suppliers:read",
    "financial_institutions:read",
    "operator_profiles:read",
    "tags:read",
    "vehicle_types:read",
    "holidays:read",
    "pois:read",
    "tariffs:read",
    "yard:read",
    "jurisdiction:read",
    "impound:read",
    "charging:read",
    "service_quotes:read",
    "work_order_financials:read",
    "financial_accounts:read",
    "financial_titles:read",
    // Ω4C PR-03 — auditor LÊ o Extrato do profissional (read-only).
    "professional_statements:read",
    "financial_entries:read",
    "cheques:read",
    // Ω4-6 — auditor LÊ o fechamento de período (read-only).
    "financial_period:read",
    "fuel_logs:read",
    "maintenance_orders:read",
    "fines:read",
    "insurance_policies:read",
    "damages:read",
    // F7a (Estoque core): auditor lê itens e o razão de movimentos (matrix F7: auditor R).
    "inventory_items:read",
    "stock_movements:read",
    // F7b (Estoque avançado): auditor lê contagens cíclicas (read-only).
    "cycle_counts:read",
    // PR-SCALE-1 — Pedidos de Compra: auditor consulta (RBAC_MATRIX "Purchasing"=read) → só read;
    // Reports (audit-full-read).
    "purchase_orders:read",
    "reports:read",
    "reports:money:read",
    "work_orders:read",
    "field_location:read",
    "field_location:history",
    "field_operator:read",
    "field_dispatch:read",
    // Ω4C PR-12 — auditor LÊ o console de Telemetria (investigação/read-only).
    "telemetry:read",
    "commissions:read",
    "commissions:audit",
    "expense_report:read",
    "expense_policy:read",
    "expense_audit:read",
    "tenant_checklists:read",
    "checklist_runs:read",
  ],
  // PR-SCALE-1 — support: reports:read (support-scoped) + purchase_orders:read (RBAC_MATRIX "Purchasing"=support-view
  // = leitura constrangida, só read). NÃO recebe purchase_orders:create.
  // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: support = support-view → billing:read).
  support: ["billing:read", "dashboard:read", "geographic:read", "reports:read", "purchase_orders:read", "users.read", "audit.read", "audit:read", "os.read", "notifications:read", "tenant_checklists:read", "checklist_runs:read", "faq:read", "screen:ajuda:duvidas", "screen:ajuda:manuais"],
  ...legacyAccessRolePermissions,
} as const satisfies Record<Role, readonly Permission[]>;

// B-SAN3-04a (item 15, P-RBAC-CHECKLIST-DRIFT) — REVOGAÇÕES DELIBERADAS, NOMEADAS. `scripts/provision-rbac.ts` é
// aditivo e nunca remove concessão (revogar às cegas em deploy derrubaria acesso concedido de propósito). Tirar uma
// permissão do catálogo, portanto, NÃO a tira de uma base já provisionada (produção, dev). Esta lista é a exceção
// controlada: cada item é uma revogação DECIDIDA, com a decisão que a nomeia; o passo 3-bis do provisionamento a
// aplica no papel GLOBAL (`tenant_id IS NULL`), de forma idempotente (2ª execução remove 0), e a relata; `--dry-run`
// só relata. O `satisfies` recusa papel ou permissão fora do catálogo: revogação órfã não compila.
export const DELIBERATE_REVOCATIONS = [
  {
    role: "super_admin",
    permission: "financial_entries:reverse",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA — decisoes-dono.md:1206",
  },
  {
    role: "platform_admin",
    permission: "financial_entries:reverse",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA — decisoes-dono.md:1206",
  },
  {
    role: "legacy_unit_authority_manager",
    permission: "charging:settle",
    decision: "B-LEG-M03-01 — autoridade pode lançar encargos, mas não quitar",
  },
  {
    role: "manager",
    permission: "checklist_runs:update",
    decision: "B-SAN3-04a/item 15 — RBAC_MATRIX.md:44 \"read/complete-by-scope\" não nomeia update",
  },
  {
    role: "manager",
    permission: "checklist_runs:acknowledge",
    decision: "B-SAN3-04a/item 15 — RBAC_MATRIX.md:44 \"read/complete-by-scope\" não nomeia acknowledge",
  },
  {
    role: "legacy_complement_notify_presentations",
    permission: "parties:update",
    decision: "B-LEG-M08-05P — P3 do dono (04/12): o complemento só corrige endereço",
  },
] as const satisfies readonly { role: Role; permission: Permission; decision: string }[];

export function buildPermissionIndex<T extends string>(keys: readonly T[]): ReadonlyMap<string, T> {
  const index = new Map<string, T>();

  for (const key of keys) {
    const normalizedKey = normalizePermission(key);
    const existingKey = index.get(normalizedKey);

    if (existingKey !== undefined) {
      throw new Error(`Permission keys collide after normalization: ${existingKey} / ${key}`);
    }

    index.set(normalizedKey, key);
  }

  return index;
}

const permissionCatalog = buildPermissionIndex(PERMISSION_CATALOG);
// Só entrada ASCII é comparada com o catálogo. `toLowerCase` dobra o sinal Kelvin (U+212A) em "k" e `trim`
// remove espaços fora do ASCII: grafia assim não é do catálogo e não passa a valer por normalização.
const nonAsciiPattern = /[\u0080-\uffff]/;
const roleCatalog = new Set<string>(DEFAULT_ROLES);

export function listRoleDefinitions(): RoleDefinition[] {
  return DEFAULT_ROLES.map((role) => ({
    role,
    permissions: [...ROLE_PERMISSIONS[role]],
  }));
}

export function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

export function normalizePermission(permission: string): string {
  return permission.trim().toLowerCase();
}

export function isValidRole(role: string): role is Role {
  return roleCatalog.has(normalizeRole(role));
}

export function validateRole(role: string): Role {
  const normalizedRole = normalizeRole(role);

  if (!roleCatalog.has(normalizedRole)) {
    throw new Error(`Invalid role: ${role}`);
  }

  return normalizedRole as Role;
}

export function canonicalizePermission(permission: string): Permission | undefined {
  if (nonAsciiPattern.test(permission)) {
    return undefined;
  }

  return permissionCatalog.get(normalizePermission(permission));
}

export function isValidPermission(permission: string): permission is Permission {
  return canonicalizePermission(permission) !== undefined;
}

export function validatePermission(permission: string): Permission {
  const canonicalPermission = canonicalizePermission(permission);

  if (canonicalPermission === undefined) {
    throw new Error(`Invalid permission: ${permission}`);
  }

  return canonicalPermission;
}

export function getRolePermissions(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function resolvePermissionsForRoles(
  roles: readonly Role[],
): Permission[] {
  return uniquePermissions(
    roles.flatMap((role) => [...ROLE_PERMISSIONS[role]]),
  );
}

export function uniquePermissions(
  permissions: readonly Permission[],
): Permission[] {
  return [...new Set(permissions)];
}

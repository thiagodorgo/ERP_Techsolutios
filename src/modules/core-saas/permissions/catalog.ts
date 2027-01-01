import {
  FLEET_SCREEN_PERMISSION_KEYS,
  FINANCE_SUBSCREEN_READ,
  LEGACY_ACCESS_PERMISSION_KEYS,
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_ACCESS_ROLE_PERMISSIONS,
  LOCATION_SCREEN_KEYS,
  type LegacyAccessRole,
} from "./legacy-access.catalog.js";
import { ADMIN_INHERITANCE_BASELINE } from "./admin-inheritance.baseline.js";
import { applyFleetProfileDefaults, FLEET_ADMIN_PERMISSIONS } from "./fleet-profile-policy.js";

// B-LEG-M13-02 — telas de Relatorios de movimento e de remocoes (DONO Q1..Q5=A).
const SCREEN_REPORTS_PROCESS_MOVEMENTS = "screen:reports.processMovements" as const;
const SCREEN_REPORTS_REMOVALS = "screen:reports.removals" as const;
const SCREEN_REPORTS_STOCK = "screen:reports.stock" as const;
const SCREEN_REPORTS_BILLING = "screen:reports.billing" as const;
const MONEY_REPORT_SCREEN_KEYS = ["screen:reports.financialTitles", "screen:reports.monthlyAuthority"] as const;
const MONEY_REPORT_ACTION_KEYS = ["reports:read", "reports:money:read"] as const;
const SCREEN_REPORTS_NOTICE_EDICT = "screen:reports.noticeEdict" as const;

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
  "platform:payout-share:manage",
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
  "screen:tenant.legacyRollback",
  "legacy_import:hold_resolve",
  "legacy_import:read_holds",
  "legacy_import:read_reconciliation",
  "legacy_import:write",
  // B-LEG-M14-14 (D-DONO-1812-PERMISSOES-LEGADO, decisoes-dono.md:2000) — o administrador da
  // organização executa a carga do legado na própria organização. Nasce bloqueada para super_admin e platform_admin.
  "legacy_import:run",
  // B-GRV-MIGRACAO-MIDIA — envio da virada (banco e mídia) por link temporário multipart (decisoes-dono.md:1742).
  // Nasce BLOQUEADA para super_admin e platform_admin (LEGACY_MEDIA_UPLOAD_ADMIN_BORN_BLOCKED); só tenant_admin a
  // recebe, por inserção nominal; a rota exige também requireRole("tenant_admin").
  "legacy_import:media_upload",
  "tenant.manage",
  "users.manage",
  "users.read",
  "users:read",
  // B-USERS-CONCESSAO-PAINEL — conceder e retirar SÓ o papel `organization_view`, sem `users.manage`. Dos três
  // administradores, só `tenant_admin` (ADMIN_EXPLICIT_GRANTS, decisoes-dono.md:1216); `manager` por linha explícita.
  "users:grant_organization_view",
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
  "provider_connections:read",
  "provider_connections:manage",
  // Chave da tela Integrações: só quem lê as conexões. Fica fora da lista dos perfis do sistema antigo.
  "screen:tenant.integrations",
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
  "payouts:read",
  "payouts:manage_rules",
  // B-LEG-M05-10 — SEÇÃO "Repasse do pátio" na ficha do pátio, sem menu nem rota próprios: por isso fica fora do registro
  // de telas e não é derivada. Só tenant_admin (ADMIN_EXPLICIT_GRANTS) e finance (Q14); gestor, auditor e plataforma não.
  "screen:patios.yardPayoutRules",
  "screen:finance.payouts",
  "payouts:reconcile",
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
  "impound:notice_edict",
  "impound:read",
  "impound:read_dashboard",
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
  "charging:entry_items",
  // Ω5P PR-10a (D-Ω5P-07) — registrar QUITAÇÃO (settled_* — ATO DE DINHEIRO; reconcilia por estorno + SETTLEMENT).
  // Distribuição gestão+admins (= charging:create); NUNCA altera amount (ledger amount-imutável).
  "charging:settle",
  "charging:cash_out",
  "charging:cash_out_approve",
  // B-PAGINA-DO-CAIXA F2 — tela Caixa (menu Pátios): só para quem já quita; sozinha não abre dado nenhum.
  "screen:patios.cash",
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
  // B-FROTA-COMPRAS fatia (a) — marcar/desmarcar oficina e editar especialidades do fornecedor. Nasce BLOQUEADA:
  // fora de DEFAULT_ADMIN_PERMISSIONS (nenhum administrador a herda) e sem grão por papel; só concessão explícita.
  "suppliers:workshop",
  "operator_profiles:update",
  "tags:update",
  "pois:update",
  "tariffs:update",
  "yard:update",
  "jurisdiction:update",
  "impound:update",
  // impound:transition logo após update (eixo próprio da FSM — D-Ω5P-IMP-05).
  "impound:transition",
  // B-LEG-M10-03d — confirmar a recepção no pátio é ato próprio (≠ dirigir a FSM inteira). gestão+admins+operador;
  // guincheiro não recebe (decisoes-dono.md:1579, 29/12).
  "impound:receive",
  "impound:hold",
  // Ω5P PR-06 (D-Ω5P-REC-06) — impound:inspect (vistoria de recepção I3 — operador de recepção) + impound:allocate
  // (allocate/vacate/move de vaga I1 — operador de pátio). Distribuição espelha impound:transition (gestão+admins).
  "impound:inspect",
  // B-LEG-M10-04b — canal estreito do guincho: registrar a vistoria de entrada e as fotos de chegada.
  // NÃO nasce em nenhum papel (o administrador concede por indivíduo, com motivo e vigência).
  "impound:record_entry_inspection",
  // B-LEG-M02-06b — capacidades estreitas por etapa. Não reutilizar a chave de tela como autorização de escrita.
  "impound:photos_upload_documents",
  "impound:photos_upload_repairs",
  // B-LEG-M02-01 — porta dedicada para criar a vistoria de pátio server-driven. Não reutiliza
  // impound:inspect nem checklist_runs:create, pois ambas abrem superfícies genéricas adicionais.
  "impound:yard_checklist_create",
  "impound:yard_exit_checklist_execute",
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
  // B-LEG-M06-09 (F1) — envio de lote ao leiloeiro. Por papel só tenant_admin, manager e os gestores/supervisor do
  // legado (B-PERM-LEILAO-ENVIO-ADMIN, decisoes-dono.md:1963); fora de DEFAULT_ADMIN_PERMISSIONS (plataforma nunca).
  "auction:send_lot",
  // B-LEG-M06-05a (decisoes-dono.md:1129, ideia 5 de :1140) — corrigir a autorização de retirada do arrematante.
  // Chave INDIVIDUAL: nasce no catálogo e na tabela de permissões com ZERO grants (nenhum papel, perfil ou
  // composição a herda, nem os três admins); só concessão individual vigente e explícita, deny prevalece.
  "auction:pickup_authorization_revoke",
  "auction:pickup_report_export",
  // B-LEG-M06-07 — retorno do leilão: lançar o valor da venda e conferir o lançamento de OUTRA pessoa. Vai aos mesmos
  // papéis de auction:record_result; a segunda pessoa é regra do serviço e do banco, não da permissão.
  "auction:record_return",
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
  "maintenance_orders:workshop",
  "fines:read",
  "fines:create",
  "fines:update",
  "insurance_policies:read",
  "insurance_policies:create",
  "insurance_policies:update",
  "damages:read",
  "damages:create",
  "damages:update",
  "damages:approve_discount",
  "inventory_items:read",
  "inventory_items:create",
  "inventory_items:update",
  "stock_movements:read",
  "stock_movements:create",
  "cycle_counts:read",
  "cycle_counts:create",
  "purchase_orders:read",
  "purchase_orders:create",
  "purchase_orders:update",
  "purchase_orders:receive",
  "purchase_orders:approve",
  // B-FROTA-COMPRAS fatia (b) — cotação de compra (ler, criar/editar/enviar, decidir). Nascem BLOQUEADAS: fora de
  // DEFAULT_ADMIN_PERMISSIONS (PURCHASE_QUOTE_BORN_BLOCKED) e sem grão por papel; só concessão explícita por pessoa.
  "purchase_quotes:read",
  "purchase_quotes:create",
  "purchase_quotes:approve",
  "purchase_quotes:share",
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
  SCREEN_REPORTS_PROCESS_MOVEMENTS,
  SCREEN_REPORTS_REMOVALS,
  "reports:money:read",
  SCREEN_REPORTS_STOCK,
  SCREEN_REPORTS_BILLING,
  SCREEN_REPORTS_NOTICE_EDICT,
  ...MONEY_REPORT_SCREEN_KEYS,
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
  // d15colsrv (D-DONO-2912-VISTORIA-DE-COLETA-PELA-WEB + TRES-REGRAS) — executar a vistoria de COLETA/ENTREGA
  // pela web, do Gestor de unidade para cima, com justificativa obrigatória. É a chave da branch de exceção:
  // super_admin/platform_admin (catálogo integral), tenant_admin (herança), manager e legacy_unit_manager
  // (linhas explícitas). Supervisor de pátio só consulta — não recebe. Só a branch de coleta/entrega autoriza;
  // as demais fases (custódia/genérica) continuam com a chave antiga da ação.
  "checklist_runs:execute_collection_exception",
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
  "screen:registry.authorityUnits", // B-LEG-M09-02 (02b): a tela Órgãos e unidades, com as jurisdições
  "provider_vehicles:read",
  "provider_vehicles:create",
  "provider_vehicles:update",
  "tow_drivers:read",
  "tow_drivers:create",
  "tow_drivers:update",
  // Pedidos de remoção enviados pelos órgãos (decisoes-dono.md:1951 e :3034): ver a fila; completar, juntar e aceitar.
  "authority_removals:read",
  "authority_removals:receive",
  "work_orders:claim",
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
  "mobile:tow:intake",
  "screen:mobile.workOrders",
  "screen:mobile.towExecution",
  "screen:mobile.towInspection",
  "parties:update_address",
  // B-LEG-M02-12 (12a) — tela de emissão/impressão dos termos do ato (PLANO/B-LEG-M02-12 §4.4). Nasce
  // BLOQUEADA PARA TODOS os papéis, inclusive super_admin/platform_admin/tenant_admin: entra no catálogo
  // como DELEGATED_ONLY (concessão individual, com motivo e vigência), ZERO linhas em role_permissions.
  "screen:patios:termos:imprimir",
  // B-LEG-M05-08a — Veículos a apresentar (repasse-leilao-023/024/025). Chaves NOVAS que nascem BLOQUEADAS para
  // super_admin e platform_admin (decisoes-dono.md ideia 5): ver PRESENTATION_ADMIN_BORN_BLOCKED.
  // tenant_admin foi LIBERADO por decisão explícita do dono (decisoes-dono.md:1393, M05-08 = A) via a lista
  // PRESENTATION_PERMISSIONS_BY_ROLE.tenant_admin — os demais papéis recebem por concessão explícita.
  "presentation:read",
  "presentation:manage",
  "presentation:void",
  "screen:patios.presentations",
  ...LEGACY_ACCESS_PERMISSION_KEYS,
  ...(Object.keys(FINANCE_SUBSCREEN_READ) as (keyof typeof FINANCE_SUBSCREEN_READ)[]),
] as const;

export type Permission = (typeof PERMISSION_CATALOG)[number];

export const M01_ADMIN_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "impound:hold",
  "impound:void",
  "release:revert",
]);
const M01_ADMIN_ROLES = new Set<Role>(["super_admin", "platform_admin", "tenant_admin"]);
export function applyM01AdminBornBlock<T extends string>(permissions: readonly T[], roles: readonly string[]): T[] {
  if (!roles.some((role) => M01_ADMIN_ROLES.has(role as Role))) return [...permissions];
  return permissions.filter((permission) => !M01_ADMIN_BORN_BLOCKED.has(permission as Permission));
}

// B-GRV-MIGRACAO-MIDIA — `legacy_import:media_upload` nasce bloqueada para super_admin e platform_admin, no efetivo
// FINAL (papel, união de papéis e grant `allow`). tenant_admin é liberado por decisão do dono (decisoes-dono.md:1742)
// e NÃO entra nos papéis bloqueados: papel misto super_admin+tenant_admin continua bloqueado porque basta um papel
// bloqueado entre os do ator. Os born-blocks existentes (apresentação, M01) ficam intocados.
export const LEGACY_MEDIA_UPLOAD_ADMIN_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "legacy_import:media_upload",
]);
export const LEGACY_MEDIA_UPLOAD_BORN_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>(["super_admin", "platform_admin"]);
export function applyLegacyMediaUploadBornBlock<T extends string>(permissions: readonly T[], roles: readonly string[]): T[] {
  if (!roles.some((role) => LEGACY_MEDIA_UPLOAD_BORN_BLOCKED_ROLES.has(role as Role))) return [...permissions];
  return permissions.filter((permission) => !LEGACY_MEDIA_UPLOAD_ADMIN_BORN_BLOCKED.has(permission as Permission));
}

// B-J4-FINANCEIRO-DIA (plano-B-J4-FINANCEIRO-DIA, EMENDA R2) — `financial_entries:reverse` (Estornar) nasce
// bloqueada para super_admin e platform_admin no efetivo FINAL (papel, união de papéis e grant `allow`).
// Alex mantém o direito (decisoes-dono.md:1204-1206: "Só Admin da org mantém"): tenant_admin, finance e
// legacy_finance ficam intocados — os dois últimos por lista explícita de papel de negócio. super_admin/
// platform_admin respondem 403. Papel misto: ver D-DONO-2012-ESTORNO-PAPEL-MISTO logo abaixo (com tenant_admin,
// finance ou legacy_finance o estorno fica). O par persistente é entregue pela migração DELETE correspondente.
export const FINANCIAL_ENTRIES_REVERSE_ADMIN_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "financial_entries:reverse",
]);
export const FINANCIAL_ENTRIES_REVERSE_BORN_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>(["super_admin", "platform_admin"]);
// D-DONO-2012-ESTORNO-PAPEL-MISTO (20/12, resposta (b)): papel de plataforma SOZINHO não estorna, nem com allow
// individual; JUNTO com um papel da organização que tem o estorno por papel (tenant_admin, finance, legacy_finance)
// o estorno fica — a regra do B-SEG-PERM (T-R7-BORN). Papel de plataforma não tira o que o papel da organização dá.
export const FINANCIAL_ENTRIES_REVERSE_KEEPER_ROLES: ReadonlySet<Role> = new Set<Role>(["tenant_admin", "finance", "legacy_finance"]);
export function applyFinancialEntriesReverseBornBlock<T extends string>(permissions: readonly T[], roles: readonly string[]): T[] {
  if (!roles.some((role) => FINANCIAL_ENTRIES_REVERSE_BORN_BLOCKED_ROLES.has(role as Role))) return [...permissions];
  if (roles.some((role) => FINANCIAL_ENTRIES_REVERSE_KEEPER_ROLES.has(role as Role))) return [...permissions];
  return permissions.filter((permission) => !FINANCIAL_ENTRIES_REVERSE_ADMIN_BORN_BLOCKED.has(permission as Permission));
}

// B-LEG-M03-08a — `charging:reverse_settlement` (estornar a quitação do pátio) segue a mesma regra do estorno do
// Financeiro (D-DONO-2012-ESTORNO-PAPEL-MISTO): papel de plataforma SOZINHO não estorna, nem com concessão individual;
// junto com um papel da organização que tem o estorno POR PAPEL, fica. `finance` e `legacy_finance` NÃO estão na lista:
// eles não têm esta chave, e plataforma + Financeiro estornaria só com o que a plataforma dá.
export const SETTLEMENT_REVERSE_BORN_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>(["super_admin", "platform_admin"]);
export const SETTLEMENT_REVERSE_KEEPER_ROLES: ReadonlySet<Role> = new Set<Role>([
  "tenant_admin",
  "manager",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
]);
export function applySettlementReverseBornBlock<T extends string>(permissions: readonly T[], roles: readonly string[]): T[] {
  if (!roles.some((role) => SETTLEMENT_REVERSE_BORN_BLOCKED_ROLES.has(role as Role))) return [...permissions];
  if (roles.some((role) => SETTLEMENT_REVERSE_KEEPER_ROLES.has(role as Role))) return [...permissions];
  return permissions.filter((permission) => permission !== "charging:reverse_settlement"); // SETTLEMENT_REVERSE_BORN_BLOCK
}

// Saída do balcão: plataforma sozinha não recebe nem por grant; papel da organização mantém sua própria concessão.
export function applyCashOutBornBlock<T extends string>(permissions: readonly T[], roles: readonly string[]): T[] {
  if (!roles.some((role) => SETTLEMENT_REVERSE_BORN_BLOCKED_ROLES.has(role as Role))) return [...permissions];
  const mayRegister = roles.some((role) => SETTLEMENT_REVERSE_KEEPER_ROLES.has(role as Role) || role === "legacy_release_operator");
  const mayApprove = roles.some((role) => SETTLEMENT_REVERSE_KEEPER_ROLES.has(role as Role));
  return permissions.filter((permission) => (permission !== "charging:cash_out" || mayRegister) && (permission !== "charging:cash_out_approve" || mayApprove));
}

// Permissões que NUNCA entram por papel (nem super_admin/platform_admin): só o administrador da
// organização concede a uma pessoa, dentro da própria organização, com motivo, vigência e expiração.
export const DELEGATED_ONLY_PERMISSIONS = [
  "impound:record_entry_inspection",
  "screen:patios:termos:imprimir",
  "fiscal_documents:refresh",
  "fiscal_documents:cancel",
  "fiscal_documents:archive_rejected",
  "fiscal_documents:manual_entry",
  "screen:reports.vehicleMargin",
  "screen:reports.paymentReceipts",
] as const;

// B-LEG-M10-04b (D-DONO 12/12) e B-LEG-M02-12 (12a) — chaves DELEGATED_ONLY não são herdadas por
// nenhum papel. super_admin e platform_admin recebem o catálogo MENOS essas chaves; tenant_admin deriva.
// B-LEG-M10-05p (D-DONO) — `legacy_import:write` também NÃO é herdada por super_admin: só tenant_admin
// e platform_admin a recebem nominalmente (ver TENANT_ADMIN_PERMISSIONS e ROLE_PERMISSIONS.platform_admin).
// B-LEG-M10-03b (R4 ramo A / R3) — `mobile:tow:intake` é catalog-only: nenhum papel a recebe por derivação
// (nem super_admin, platform_admin ou tenant_admin); só a concessão nominal individual a entrega ao guincheiro.
// B-FROTA-DANO-APROVACAO (D-DONO-1812-PERMISSOES-LEGADO) — `damages:approve_discount` nasce BLOQUEADA na
// herança de super_admin e platform_admin (a decisão do desconto é só do administrador da organização);
// tenant_admin a recebe por inserção nominal em `TENANT_ADMIN_PERMISSIONS` (ver abaixo).
// Cotação continua fora da herança automática; as concessões nominais de 01/01 são registradas abaixo.
export const PURCHASE_QUOTE_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "purchase_quotes:read",
  "purchase_quotes:create",
  "purchase_quotes:approve",
  "purchase_quotes:share",
]);

export const PURCHASE_ORDER_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "purchase_orders:update",
  "purchase_orders:receive",
  "purchase_orders:approve",
]);

export const DEFAULT_ADMIN_PERMISSIONS: Permission[] = PERMISSION_CATALOG.filter(
  (key) =>
    !(DELEGATED_ONLY_PERMISSIONS as readonly string[]).includes(key) &&
    key !== "legacy_import:write" &&
    key !== "legacy_import:run" &&
    !LEGACY_MEDIA_UPLOAD_ADMIN_BORN_BLOCKED.has(key) &&
    !M01_ADMIN_BORN_BLOCKED.has(key) &&
    key !== "damages:approve_discount" &&
    key !== "mobile:tow:intake" &&
    key !== "work_orders:claim" &&
    key !== "auction:send_lot" &&
    key !== "auction:pickup_authorization_revoke" &&
    key !== "users:grant_organization_view" &&
    key !== "suppliers:workshop" &&
    key !== "maintenance_orders:workshop" &&
    !PURCHASE_QUOTE_BORN_BLOCKED.has(key) &&
    !PURCHASE_ORDER_BORN_BLOCKED.has(key),
);

function withoutFleetScreenPermissions(permissions: readonly Permission[]): Permission[] {
  const fleetScreens = new Set<string>([...FLEET_SCREEN_PERMISSION_KEYS, ...LOCATION_SCREEN_KEYS]);
  return permissions.filter((permission) => !fleetScreens.has(permission));
}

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

// B-USERS-CONCESSAO-PAINEL — papel ADICIONAL: não é função, é concessão. Só alarga a LEITURA de OS de quem já tem papel
// de campo; não dá chave nem escrita. Entra só pela rota estreita `/users/:userId/organization-view`.
export const ADDITIONAL_ROLES = ["organization_view"] as const;

export const DEFAULT_ROLES = [
  ...STANDARD_ROLES,
  ...LEGACY_ROLES,
  ...LEGACY_ACCESS_ROLE_KEYS,
  ...ADDITIONAL_ROLES,
] as const;

export const ORGANIZATION_VIEW_ROLE = "organization_view" as const satisfies Role;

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
  organization_view: "tenant",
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

export function isPlatformAdminRole(role: string): boolean {
  return normalizeRole(role) === "platform_admin";
}

export function isTenantAssignableRole(role: string): role is TenantAssignableRole {
  return tenantAssignableRoleSet.has(normalizeRole(role));
}

// B-PERM-LEILAO-ENVIO-ADMIN R2 (Q-LEILAO-2 do dono, 19/12) — chaves que um ator com papel de PLATAFORMA só obtém pela
// FONTE PAPEL de um papel da ORGANIZAÇÃO. Nem allow individual nem linha de role_permissions do próprio papel de
// plataforma as entregam. Quem não tem papel de plataforma não é afetado (o allow individual segue valendo).
export const ORG_ROLE_SOURCE_ONLY_PERMISSIONS: ReadonlySet<string> = new Set(["auction:send_lot"]);
export function orgRoleSourceOnlyViolations(
  effective: readonly string[],
  roles: readonly string[],
  orgRoleSourcePermissions: ReadonlySet<string>,
): string[] {
  if (!roles.some((role) => isPlatformRole(role))) return [];
  return effective.filter((key) => ORG_ROLE_SOURCE_ONLY_PERMISSIONS.has(key) && !orgRoleSourcePermissions.has(key));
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

// B-LEG-M05-08a (R-1866, em-1915, EMENDA 2) — "permissão nova nasce BLOQUEADA para os administradores".
// DUAS fontes de decisão, e só estas: as chaves bloqueadas e os papéis bloqueados. O catálogo de papel (filtro
// abaixo), o resolvedor persistente e o modo memória consomem o MESMO predicado; nada de segunda lista.
export const PRESENTATION_ADMIN_BORN_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "presentation:read",
  "presentation:manage",
  "presentation:void",
  "screen:patios.presentations",
]);

// tenant_admin foi LIBERADO (decisoes-dono.md:1393, M05-08 = A): super_admin e platform_admin seguem fail-closed.
export const PRESENTATION_BORN_BLOCKED_ROLES: ReadonlySet<Role> = new Set<Role>([
  "super_admin",
  "platform_admin",
]);

// Predicado absoluto: qualquer papel bloqueado entre os papéis do ator bloqueia as 4 chaves no efetivo FINAL,
// venha a chave do papel, da união com outro papel ou de grant `allow` (permanente ou temporário).
export function isPresentationBornBlockedActor(roles: readonly string[]): boolean {
  return roles.some((role) => PRESENTATION_BORN_BLOCKED_ROLES.has(role as Role));
}

// Função única que aplica o born-block a uma lista de permissões. Sem papel bloqueado devolve a lista intacta.
export function applyPresentationBornBlock<T extends string>(
  permissions: readonly T[],
  roles: readonly string[],
): T[] {
  if (!isPresentationBornBlockedActor(roles)) return [...permissions];
  return permissions.filter(
    (permission) => !PRESENTATION_ADMIN_BORN_BLOCKED.has(permission as unknown as Permission),
  );
}

const withoutPresentationAdminKeys = (permissions: readonly Permission[]): Permission[] =>
  permissions.filter((permission) => !PRESENTATION_ADMIN_BORN_BLOCKED.has(permission));

// B-LEG-M10-05p — inserção nominal ancorada (nunca append). Localiza a âncora exata, lança se ela
// estiver ausente ou se a chave já existir, e constrói a lista por slice antes/depois da âncora.
function insertAfter(
  permissions: readonly Permission[],
  key: Permission,
  after: Permission,
): Permission[] {
  const anchor = permissions.indexOf(after);
  if (anchor === -1) throw new Error(`insertAfter: âncora ausente "${after}"`);
  if (permissions.includes(key)) throw new Error(`insertAfter: chave duplicada "${key}"`);
  return [...permissions.slice(0, anchor + 1), key, ...permissions.slice(anchor + 1)];
}

// B-PERM-LEILAO-ENVIO-ADMIN — `auction:send_lot` por papel SÓ para tenant_admin (decisoes-dono.md:1963, decisão 18,
// confirmada pelo dono em 19/12: "O administrador da organização deve poder enviar lote para leilão").
// Continua fora de DEFAULT_ADMIN_PERMISSIONS: super_admin e platform_admin seguem sem a chave.
function withTenantAdminAuctionSendLot(permissions: readonly Permission[]): Permission[] {
  return insertAfter(permissions, "auction:send_lot", "auction:reclaim");
}

// B-USERS-CONCESSAO-PAINEL (decisoes-dono.md:1216) — dar e tirar a Visão da organização: dos três administradores, só
// tenant_admin, por nome.
function withTenantAdminOrganizationView(permissions: readonly Permission[]): Permission[] {
  return insertAfter(permissions, "users:grant_organization_view", "users:read");
}

function withTenantAdminPurchaseOrderApprove(permissions: readonly Permission[]): Permission[] {
  return insertAfter(permissions, "purchase_orders:approve", "purchase_orders:create");
}

// B-GRV-MIGRACAO-MIDIA — `legacy_import:media_upload` sai de DEFAULT_ADMIN_PERMISSIONS (born-block) e volta SÓ para
// tenant_admin por inserção nominal logo após `legacy_import:write` (decisoes-dono.md:1742).
// B-J4-FINANCEIRO-DIA — no trem de 20/12 (D-DONO-2012-ESTORNO-PAPEL-MISTO), `financial_entries:reverse` volta a ser
// herdada de DEFAULT_ADMIN_PERMISSIONS (na posição do catálogo, logo após `financial_entries:update`) e o portão de
// fonte do B-SEG-PERM (ADMIN_POST_MARK_WITHDRAWN) a retira de super_admin e platform_admin; tenant_admin conserva.
const TENANT_ADMIN_PERMISSIONS = withTenantAdminOrganizationView(withTenantAdminPurchaseOrderApprove(withTenantAdminAuctionSendLot(
  insertAfter(
    insertAfter(
      insertAfter(
        insertAfter(
          withoutPresentationAdminKeys(
            DEFAULT_ADMIN_PERMISSIONS.filter((permission) => !permission.startsWith("platform:")),
          ),
          "damages:approve_discount",
          "damages:update",
        ),
        "legacy_import:write",
        "legacy_import:read_reconciliation",
      ),
      "legacy_import:media_upload",
      "legacy_import:write",
    ),
    "legacy_import:run",
    "legacy_import:write",
  ),
)));

// Distribuição aprovada das 4 chaves (PLANO/M05.md:330-352, R-1866): 28 pares não-administradores + tenant_admin
// (decisao do dono M05-08 = A, decisoes-dono.md:1393) — 32 pares ao todo. super_admin/platform_admin seguem bloqueados.
// A ordem de cada lista é a de apensar ao FIM da lista do papel (o evento RBAC `grant` sem `after`).
const PRESENTATION_READ_KEYS = ["presentation:read", "screen:patios.presentations"] as const;
const PRESENTATION_MANAGE_KEYS = [...PRESENTATION_READ_KEYS, "presentation:manage"] as const;
const PRESENTATION_VOID_KEYS = [...PRESENTATION_MANAGE_KEYS, "presentation:void"] as const;
export const PRESENTATION_PERMISSIONS_BY_ROLE = {
  tenant_admin: [...PRESENTATION_VOID_KEYS],
  manager: ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"],
  operator: [...PRESENTATION_READ_KEYS],
  legacy_consultation: [...PRESENTATION_READ_KEYS],
  legacy_management_consultation: [...PRESENTATION_READ_KEYS],
  legacy_yard_operator: [...PRESENTATION_READ_KEYS],
  legacy_release_operator: [...PRESENTATION_READ_KEYS],
  legacy_yard_supervisor: [...PRESENTATION_MANAGE_KEYS],
  legacy_unit_manager: [...PRESENTATION_VOID_KEYS],
  legacy_unit_authority_manager: [...PRESENTATION_VOID_KEYS],
  legacy_complement_notify_presentations: [...PRESENTATION_MANAGE_KEYS],
} as const satisfies Partial<Record<Role, readonly Permission[]>>;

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
  legacy_consultation: ["authority_units:read", "screen:registry.authorityUnits", "provider_vehicles:read", "tow_drivers:read", "authority_removals:read"],
  legacy_management_consultation: ["authority_units:read", "screen:registry.authorityUnits", "provider_vehicles:read", "tow_drivers:read", "authority_removals:read"],
  legacy_yard_operator: ["authority_units:read", "screen:registry.authorityUnits", "provider_vehicles:read", "tow_drivers:read", "authority_removals:read", "authority_removals:receive"],
  legacy_release_operator: ["authority_units:read", "screen:registry.authorityUnits", "provider_vehicles:read", "tow_drivers:read", "authority_removals:read"],
  legacy_yard_supervisor: [
    "authority_units:read",
    "screen:registry.authorityUnits",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
    "authority_removals:read",
    "authority_removals:receive",
  ],
  legacy_unit_manager: [
    "authority_units:read",
    "authority_units:create",
    "authority_units:update",
    "screen:registry.authorityUnits",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
    "authority_removals:read",
    "authority_removals:receive",
  ],
  legacy_unit_authority_manager: [
    "authority_units:read",
    "authority_units:create",
    "authority_units:update",
    "screen:registry.authorityUnits",
    "provider_vehicles:read",
    "provider_vehicles:create",
    "provider_vehicles:update",
    "tow_drivers:read",
    "tow_drivers:create",
    "tow_drivers:update",
    "authority_removals:read",
    "authority_removals:receive",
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
      // D-DONO-0101: execução da vistoria de chegada; o alcance continua validado por objeto.
      ...(role === "legacy_yard_operator" ? [
        "impound:yard_checklist_create",
        "checklist_runs:acknowledge",
        "checklist_runs:update",
        "checklist_runs:complete",
      ] as const : []),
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

// B-LEG-M13-02 — telas de relatório de pátio para os papéis do sistema antigo do §4.2. O legado não tem
// "reports:read"; as telas entram logo após o último relatório de pátio do perfil (reports:yard_removals).
const LEGACY_REPORT_SCREEN_ROLES = [
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
] as const satisfies readonly LegacyAccessRole[];

for (const role of LEGACY_REPORT_SCREEN_ROLES) {
  const permissions = [...legacyAccessRolePermissions[role]];
  const reportsAnchor = permissions.indexOf("reports:yard_removals");
  if (reportsAnchor < 0) throw new Error(`Perfil sem relatórios de pátio para ancorar as telas: ${role}`);
  permissions.splice(reportsAnchor + 1, 0, SCREEN_REPORTS_PROCESS_MOVEMENTS, SCREEN_REPORTS_REMOVALS);
  legacyAccessRolePermissions[role] = permissions;
}

// B-LEG-M05-08a — as 4 chaves de apresentação entram ao FIM da lista de cada perfil legado aprovado.
for (const role of LEGACY_ACCESS_ROLE_KEYS) {
  const grants = (PRESENTATION_PERMISSIONS_BY_ROLE as Partial<Record<Role, readonly Permission[]>>)[role];
  if (grants) legacyAccessRolePermissions[role] = [...legacyAccessRolePermissions[role], ...grants];
}

for (const role of ["legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const) {
  legacyAccessRolePermissions[role] = [...legacyAccessRolePermissions[role], "impound:hold"];
}

// d15colsrv (D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS regra 1) — o Gestor de unidade (`legacy_unit_manager`)
// executa a vistoria de coleta/entrega pela web, com justificativa. Supervisor de pátio só consulta (NÃO
// recebe — o guard novo barra 403) e o Gestor de unidade — autoridade fica de fora (rótulo distinto e escopo do
// portal da autoridade, não do pátio; precedente RBAC_MATRIX.md:261).
legacyAccessRolePermissions.legacy_unit_manager = [
  ...legacyAccessRolePermissions.legacy_unit_manager,
  "checklist_runs:execute_collection_exception",
];

// B-SEG-PERM-NOVA-BLOQUEADA — filtro de herança admin (R7.3).
export type AdminRole = "super_admin" | "platform_admin" | "tenant_admin";

export const ALL_ADMIN_ROLES: readonly AdminRole[] = ["super_admin", "platform_admin", "tenant_admin"];

export type AdminExplicitGrant = {
  permission: string;
  roles: readonly AdminRole[];
  decisionRef: string;
};

const ADMIN_GRANT_REF_REGEX = /^(?:B-PROVEDORES-POR-PATIO-P3|B-LEG-M04-07a|8e01d80f6|decisoes-dono\.md:(491|722|3767|1186|1206|1212|1216|1217|1393|1386|1437|1579|1608|1648-1658|1742|1951|1963|1970|2000|2027|2169|2193|2201-2202|2277-2281|2631|2834|2848|2916|2996|3424|3429|4170|4181|4211-4225))$/;

export const ADMIN_EXPLICIT_GRANTS: readonly AdminExplicitGrant[] = [
  { permission: "screen:registry.vehicles", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4170" },
  { permission: "screen:fleet.purchase-quotes", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4181" },
  { permission: "purchase_quotes:read", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4181" },
  { permission: "purchase_quotes:create", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4181" },
  { permission: "purchase_quotes:share", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4181" },
  { permission: "purchase_quotes:approve", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:4181" },
  { permission: "platform:payout-share:manage", roles: ["super_admin", "platform_admin"], decisionRef: "decisoes-dono.md:491" },
  { permission: "checklist_runs:execute_collection_exception", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:3767" },
  { permission: "auction:pickup_report_export", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:3424" },
  { permission: "auction:record_return", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2848" },
  ...Object.keys(FINANCE_SUBSCREEN_READ).map((permission) => ({
    permission, roles: ALL_ADMIN_ROLES, decisionRef: "B-LEG-M04-07a",
  })),
  // /relatorios/financeiro e /relatorios/autoridade-mensal já exigiam reports:read e reports:money:read.
  { permission: "screen:reports.financialTitles", roles: ALL_ADMIN_ROLES, decisionRef: "8e01d80f6" },
  { permission: "screen:reports.monthlyAuthority", roles: ALL_ADMIN_ROLES, decisionRef: "8e01d80f6" },
  { permission: "impound:notice_edict", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2996" },
  { permission: "impound:receive", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1579" },
  { permission: "screen:tenant.legacyRollback", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:722" },
  { permission: "provider_connections:read", roles: ALL_ADMIN_ROLES, decisionRef: "B-PROVEDORES-POR-PATIO-P3" },
  { permission: "provider_connections:manage", roles: ALL_ADMIN_ROLES, decisionRef: "B-PROVEDORES-POR-PATIO-P3" },
  { permission: "screen:tenant.integrations", roles: ALL_ADMIN_ROLES, decisionRef: "B-PROVEDORES-POR-PATIO-P3" },
  { permission: "charging:entry_items", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2277-2281" },
  { permission: "payouts:read", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:manage_rules", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:reconcile", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1217" },
  { permission: "screen:finance.payouts", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:patios.yardPayoutRules", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1186" },
  { permission: "users:grant_organization_view", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1216" },
  { permission: "financial_entries:reverse", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1206" },
  { permission: "charging:cash_out", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2916" },
  { permission: "charging:cash_out_approve", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2916" },
  // B-PAGINA-DO-CAIXA F2 — a tela Caixa é da organização: dos três administradores, só o da organização a recebe.
  { permission: "screen:patios.cash", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2834" },
  { permission: "presentation:read", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1393" },
  { permission: "presentation:manage", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1393" },
  { permission: "presentation:void", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1393" },
  { permission: "screen:patios.presentations", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1393" },
  { permission: "authority_removals:read", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1951" },
  { permission: "authority_removals:receive", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1951" },
  { permission: "legacy_import:media_upload", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1742" },
  { permission: "impound:read_dashboard", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "impound:read_judicial_removals", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "impound:read_other_destinations", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "screen:patios.judicialRemovals", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "screen:patios.otherDestinations", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "screen:patios:processo:nfse", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  // B-LEG-M07-03 (03a-2) — entre os administradores, só o da organização recebe a tela de CT-e (P-03-2).
  { permission: "screen:patios:processo:cte", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1386" },
  // B-LEG-M02-13 (13b) — D-DONO-1412-RESPOSTAS: a seção Ficha de Avaliação NÃO nasce bloqueada; os três admins veem.
  { permission: "screen:patios:processo:ficha-avaliacao", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1437" },
  { permission: "screen:reports.processMovements", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "screen:reports.removals", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1648-1658" },
  { permission: "legacy_import:write", roles: ["tenant_admin", "platform_admin"], decisionRef: "decisoes-dono.md:1608" },
  { permission: "legacy_import:run", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2000" },
  { permission: "screen:registry.authorityCredentials", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2169" },
  { permission: "screen:registry.providerVehicles", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:1970" },
  // B-CADASTROS-COMPLETOS (F9): a tela Guincheiros usa a MESMA régua da tela-modelo de reboques — os três
  // administradores recebem a chave de tela (a rota/menu continuam exigindo tow_drivers:read). Ref: a regra
  // geral do dono para telas de cadastro dos administradores (mesma fonte de costCenters/financialClassifications).
  { permission: "screen:registry.guincheiros", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2201-2202" },
  // F19 — Configuração fiscal: tela de cadastro pela mesma regra; ler e gravar seguem em fiscal_config:manage, que os três já têm.
  { permission: "screen:tenant.fiscalConfiguration", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2201-2202" },
  { permission: "auction:send_lot", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1963" },
  // D-DONO-1812-PERMISSOES-LEGADO: o administrador da organização cobre o Operador de pátio ausente na saída.
  { permission: "impound:yard_exit_checklist_execute", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2000" },
  { permission: "damages:approve_discount", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2027" },
  { permission: "purchase_orders:approve", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2193" },
  // D-DONO-2012-ADMIN-TELAS-CADASTRO (decisoes-dono.md:2201-2202, 20/12): "sim, libera para os três administradores".
  { permission: "screen:registry.costCenters", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2201-2202" },
  { permission: "screen:registry.financialClassifications", roles: ALL_ADMIN_ROLES, decisionRef: "decisoes-dono.md:2201-2202" },
  // D-DONO-2212-RODADA-11 item 3 (decisoes-dono.md:2631, 22/12): "administrador, gestor, financeiro, auditor". Só o
  // administrador da organização; os dois da plataforma não foram citados e ficam de fora.
  { permission: "screen:reports.stock", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2631" },
  // D-DONO-2712-FATURAMENTO-QUEM-VE: os mesmos quatro perfis do Estoque em custódia; a plataforma fica de fora.
  { permission: "screen:reports.billing", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:3429" },
  // B-LEG-M05-07 — a tela do edital mensal segue a permissão impound:notice_edict: administrador da organização e gestor.
  { permission: "screen:reports.noticeEdict", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2996" },
  // B-LEG-M09-02 (02b) — Órgãos e unidades: cadastro da organização; quem já lê unidades ou jurisdições vê a tela.
  { permission: "screen:registry.authorityUnits", roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:1212" },
  // D-DONO-0101-FROTA-TABELA-APROVADA: aprovação fechada somente para o administrador da organização.
  ...FLEET_ADMIN_PERMISSIONS
    .filter(permission => !["screen:registry.vehicles", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", "purchase_quotes:approve"].includes(permission))
    .filter(permission => !["screen:registry.providerVehicles", "screen:registry.guincheiros", "damages:approve_discount", "purchase_orders:approve"].includes(permission))
    .map(permission => ({ permission: permission as Permission, roles: ["tenant_admin"] as const, decisionRef: "decisoes-dono.md:4211-4225" })),
];

export const ADMIN_POST_MARK_WITHDRAWN = [
  // A saída do veículo é ato da organização: a chave para no administrador dela.
  { permission: "impound:yard_exit_checklist_execute", role: "super_admin", decisionRef: "decisoes-dono.md:2000" },
  { permission: "impound:yard_exit_checklist_execute", role: "platform_admin", decisionRef: "decisoes-dono.md:2000" },
  // Triagem: as duas chaves são reservadas ao administrador da organização, não à plataforma.
  { permission: "authority_removals:read", role: "super_admin", decisionRef: "decisoes-dono.md:1951" },
  { permission: "authority_removals:receive", role: "super_admin", decisionRef: "decisoes-dono.md:1951" },
  { permission: "authority_removals:read", role: "platform_admin", decisionRef: "decisoes-dono.md:1951" },
  { permission: "authority_removals:receive", role: "platform_admin", decisionRef: "decisoes-dono.md:1951" },
  { permission: "financial_entries:reverse", role: "super_admin", decisionRef: "decisoes-dono.md:1206" },
  { permission: "financial_entries:reverse", role: "platform_admin", decisionRef: "decisoes-dono.md:1206" },
  // B-LEG-M03-08a — estornar a quitação do pátio devolve o mesmo dinheiro: a regra do estorno do Financeiro vale aqui
  // (leitura declarada no plano). Esta chave estava na herança do marco; a retirada nominal vence a baseline.
  { permission: "charging:reverse_settlement", role: "super_admin", decisionRef: "decisoes-dono.md:1206" },
  { permission: "charging:reverse_settlement", role: "platform_admin", decisionRef: "decisoes-dono.md:1206" },
  // B-CAIXA-SAIDAS — tirar dinheiro do caixa do pátio e autorizar a saída são atos da organização, nunca da plataforma.
  { permission: "charging:cash_out", role: "super_admin", decisionRef: "decisoes-dono.md:2916" },
  { permission: "charging:cash_out_approve", role: "super_admin", decisionRef: "decisoes-dono.md:2916" },
  { permission: "charging:cash_out", role: "platform_admin", decisionRef: "decisoes-dono.md:2916" },
  { permission: "charging:cash_out_approve", role: "platform_admin", decisionRef: "decisoes-dono.md:2916" },
  { permission: "screen:patios.cash", role: "super_admin", decisionRef: "decisoes-dono.md:2834" },
  { permission: "screen:patios.cash", role: "platform_admin", decisionRef: "decisoes-dono.md:2834" },
  // B-LEG-M05-01 — repasse do pátio é da organização: as duas chaves param no tenant_admin (ADMIN_EXPLICIT_GRANTS).
  { permission: "payouts:read", role: "super_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:manage_rules", role: "super_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:read", role: "platform_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:manage_rules", role: "platform_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:patios.yardPayoutRules", role: "super_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:patios.yardPayoutRules", role: "platform_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:finance.payouts", role: "super_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "screen:finance.payouts", role: "platform_admin", decisionRef: "decisoes-dono.md:1186" },
  { permission: "payouts:reconcile", role: "super_admin", decisionRef: "decisoes-dono.md:1217" },
  { permission: "payouts:reconcile", role: "platform_admin", decisionRef: "decisoes-dono.md:1217" },
  { permission: "screen:reports.stock", role: "super_admin", decisionRef: "decisoes-dono.md:2631" },
  { permission: "screen:reports.stock", role: "platform_admin", decisionRef: "decisoes-dono.md:2631" },
  { permission: "screen:reports.billing", role: "super_admin", decisionRef: "decisoes-dono.md:3429" },
  { permission: "screen:reports.billing", role: "platform_admin", decisionRef: "decisoes-dono.md:3429" },
  // B-LEG-M05-07 — o edital mensal é do administrador da organização e do gestor, nunca da plataforma.
  { permission: "impound:notice_edict", role: "super_admin", decisionRef: "decisoes-dono.md:2996" },
  { permission: "impound:notice_edict", role: "platform_admin", decisionRef: "decisoes-dono.md:2996" },
  { permission: "screen:reports.noticeEdict", role: "super_admin", decisionRef: "decisoes-dono.md:2996" },
  { permission: "screen:reports.noticeEdict", role: "platform_admin", decisionRef: "decisoes-dono.md:2996" },
  // B-LEG-M09-02 (02b) — a tela Órgãos e unidades é da organização; as permissões de dado não mudam.
  { permission: "screen:registry.authorityUnits", role: "super_admin", decisionRef: "decisoes-dono.md:1212" },
  { permission: "screen:registry.authorityUnits", role: "platform_admin", decisionRef: "decisoes-dono.md:1212" },
  // B-LEG-M07-03 (03a-2) — a tela de CT-e é da organização: a plataforma não a herda (P-03-2).
  { permission: "screen:patios:processo:cte", role: "super_admin", decisionRef: "decisoes-dono.md:1386" },
  { permission: "screen:patios:processo:cte", role: "platform_admin", decisionRef: "decisoes-dono.md:1386" },
] as const;

export function isAdminRole(role: string): role is AdminRole {
  return role === "super_admin" || role === "platform_admin" || role === "tenant_admin";
}

const ADMIN_INHERITANCE_BASELINE_SET: ReadonlySet<string> = new Set(ADMIN_INHERITANCE_BASELINE);

export function isAdminPermissionAllowedForRole(role: AdminRole, permission: Permission): boolean {
  if (ADMIN_POST_MARK_WITHDRAWN.some((item) => item.role === role && item.permission === permission)) return false;
  const hasNominalGrant = ADMIN_EXPLICIT_GRANTS.some((grant) => grant.permission === permission && grant.roles.includes(role));
  // O desdobramento exige a inscrição nominal e as duas ações do relatório.
  if ((MONEY_REPORT_SCREEN_KEYS as readonly Permission[]).includes(permission)) {
    return hasNominalGrant && MONEY_REPORT_ACTION_KEYS.every((action) => isAdminPermissionAllowedForRole(role, action));
  }
  return ADMIN_INHERITANCE_BASELINE_SET.has(permission) || hasNominalGrant;
}

{
  const seen = new Set<string>();
  for (const grant of ADMIN_EXPLICIT_GRANTS) {
    if (seen.has(grant.permission)) {
      throw new Error(`ADMIN_EXPLICIT_GRANTS: chave duplicada ${grant.permission}`);
    }
    seen.add(grant.permission);
    for (const role of grant.roles) {
      if (!isAdminRole(role)) {
        throw new Error(`ADMIN_EXPLICIT_GRANTS: papel fora dos três admins em ${grant.permission}: ${role}`);
      }
    }
    if (!ADMIN_GRANT_REF_REGEX.test(grant.decisionRef)) {
      throw new Error(`ADMIN_EXPLICIT_GRANTS: referência fora do regex em ${grant.permission}: ${grant.decisionRef}`);
    }
  }
}

export const ADMIN_ROLE_PERMISSIONS_UNGATED = {
  super_admin: withoutFleetScreenPermissions(withoutPresentationAdminKeys(DEFAULT_ADMIN_PERMISSIONS)),
  tenant_admin: withoutFleetScreenPermissions([
    ...TENANT_ADMIN_PERMISSIONS,
    ...PRESENTATION_PERMISSIONS_BY_ROLE.tenant_admin,
  ]),
  platform_admin: insertAfter(
    withoutFleetScreenPermissions(withoutPresentationAdminKeys(DEFAULT_ADMIN_PERMISSIONS)),
    "legacy_import:write",
    "legacy_import:read_reconciliation",
  ),
} as const;

const BASE_ROLE_PERMISSIONS = {
  super_admin: ADMIN_ROLE_PERMISSIONS_UNGATED.super_admin.filter((permission) => isAdminPermissionAllowedForRole("super_admin", permission)),
  tenant_admin: ADMIN_ROLE_PERMISSIONS_UNGATED.tenant_admin.filter((permission) => isAdminPermissionAllowedForRole("tenant_admin", permission)),
  manager: [
    "faq:read",
    "impound:notice_edict",
    "authority_removals:read",
    "authority_removals:receive",
    "faq:manage",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "payouts:read",
    "screen:finance.payouts", // B-LEG-M05-10 (F1)
    "legacy_archive:read",
    "legacy_archive:read_financial",
    "legacy_archive:read_yard",
    "legacy_archive:read_media",
    // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: manager = read).
    "billing:read",
    "dashboard:read",
    "users.read",
    "users:grant_organization_view", // B-USERS-CONCESSAO:manager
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
    "fiscal_documents:issue",
    "screen:patios:processo:nfse",
    "screen:patios:processo:cte",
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
    "screen:registry.authorityUnits",
    "impound:read",
    "screen:patios:processo:fotos",
    "screen:patios:processo:ficha-avaliacao", // B-LEG-M02-13 (13b)
    // B-LEG-M01-01b — gestão lê as filas de saída R/O (EM-3c). tenant_admin/super_admin/platform_admin herdam
    // pelo catálogo integral; os perfis de pátio do legado recebem via YARD_WORK.
    "impound:read_other_destinations",
    "impound:read_judicial_removals",
    "impound:read_dashboard",
    "charging:read",
    "charging:project",
    "charging:reverse_settlement",
    "charging:cash_out_approve",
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
    "charging:entry_items", // B-J5-PERM-OPERADOR gestor
    // Ω5P PR-10a — gestão registra a quitação (dinheiro) e conduz o dossiê/ato de liberação I5.
    "charging:settle",
    "charging:cash_out",
    "screen:patios.cash", // B-PAGINA-DO-CAIXA F2
    // B-PATIO-REC-01 — gerar a cobrança on-line da taxa de pátio (= charging:settle).
    "charging:online_payment",
    "release:process",
    "release:approve",
    // Ω5P PR-13b — gestão registra/lê a avaliação sigilosa do leilão (art. 28; = impound:transition).
    "auction:appraise",
    "auction:manage",
    "auction:pickup",
    "auction:record_result",
    "auction:record_return",
    "auction:reclaim",
    // B-PERM-LEILAO-ENVIO-ADMIN — decisão 18 + R1 (gestor envia)
    "auction:send_lot",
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
    "impound:receive",
    "impound:inspect",
    "impound:photos_upload_documents",
    "impound:photos_upload_repairs",
    "screen:patios:processo:fotos:invalidar",
    "impound:allocate",
    "impound:notify",
    "parties:read",
    "parties:read_personal",
    "parties:external_lookup", // B-LEG-M01-13g manager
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
    "purchase_orders:update",
    "purchase_orders:receive",
    "reports:read",
    SCREEN_REPORTS_PROCESS_MOVEMENTS,
    "screen:reports.removals",
    "reports:money:read",
    ...MONEY_REPORT_SCREEN_KEYS,
    SCREEN_REPORTS_STOCK,
    SCREEN_REPORTS_BILLING,
    SCREEN_REPORTS_NOTICE_EDICT,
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
    // d15colsrv (D-DONO-2912-...) — o GESTOR executa a vistoria de coleta/entrega pela web com justificativa.
    // É a exceção explícita: o manager não tem create/update/acknowledge, e esta chave só abre a branch de
    // coleta/entrega — não as demais fases.
    "checklist_runs:execute_collection_exception",
    // B-LEG-M12-08 — a main já publicou as chaves M11-03; FIN/GEST lê, cria e edita.
    "cost_centers:read",
    "cost_centers:create",
    "cost_centers:update",
    "financial_categories:read",
    "financial_categories:create",
    "financial_categories:update",
    ...PRESENTATION_PERMISSIONS_BY_ROLE.manager,
    "impound:hold",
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:read_dashboard",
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
    "authority_removals:read",
    "authority_removals:receive",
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:read_dashboard",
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
    "authority_removals:read", // TRI:m-08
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:read_dashboard",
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
  platform_admin: ADMIN_ROLE_PERMISSIONS_UNGATED.platform_admin.filter((permission) => isAdminPermissionAllowedForRole("platform_admin", permission)),
  operator: [
    // D-DONO-0101: escritório recebe no caixa compartilhado do pátio; sem estorno ou saídas.
    "charging:settle",
    "screen:impound_settlement",
    "screen:patios.cash",
    "screen:financial_receipt_detail",
    // D-DONO-0101: somente estas duas concessões novas para o operador.
    "impound:yard_checklist_create",
    "checklist_runs:acknowledge",
    "faq:read",
    "authority_removals:read",
    "authority_removals:receive",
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:receive",
    "parties:external_lookup",
    "screen:patios:processo:fotos",
    "screen:patios:processo:ficha-avaliacao", // B-LEG-M02-13 (13b)
    "impound:photos_upload_repairs",
    "impound:read_dashboard",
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
    "purchase_orders:update",
    "reports:read",
    SCREEN_REPORTS_PROCESS_MOVEMENTS,
    SCREEN_REPORTS_REMOVALS,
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
    // B-MAPA-OPERADOR-ALOCA (D-DONO-1512-OPERADOR-ALOCA) — o Operador aloca OS no Mapa (cria despacho atribuído).
    "field_dispatch:create",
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
    ...PRESENTATION_PERMISSIONS_BY_ROLE.operator,
  ],
  finance: [
    // D-DONO-0101-FINANCEIRO-CONSULTA-FICHA e D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA: a ficha é só leitura
    // (`finance-dossier-reader.ts`); no caixa o Financeiro abre, recebe e consulta.
    "impound:read",
    "screen:patios.processes",
    "charging:read",
    "screen:impound_charges",
    "charging:settle",
    "screen:impound_settlement",
    "screen:patios.cash",
    "faq:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "payouts:read",
    "payouts:manage_rules",
    "screen:patios.yardPayoutRules", // B-LEG-M05-10 (Q14)
    "screen:finance.payouts", // B-LEG-M05-10 (F1)
    "payouts:reconcile",
    "legacy_archive:read",
    "legacy_archive:read_financial",
    "legacy_archive:export",
    "legacy_archive:read_yard",
    "legacy_archive:read_media",
    "legacy_import:read",
    "screen:tenant.legacyRollback",
    "legacy_import:read_holds",
    "legacy_import:read_reconciliation",
    // B-ASS-04 — RBAC_MATRIX.md:50 (Billing: finance = full; a escrita é da plataforma, então aqui é leitura).
    "billing:read",
    "finance.manage",
    "finance.read",
    "fiscal_documents:read",
    "fiscal_documents:issue",
    "screen:patios:processo:nfse",
    "screen:patios:processo:cte",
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
    "purchase_orders:approve",
    "reports:read",
    "reports:money:read",
    ...MONEY_REPORT_SCREEN_KEYS,
    SCREEN_REPORTS_STOCK,
    SCREEN_REPORTS_BILLING,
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
    "purchase_orders:receive",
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
    "work_orders:claim",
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:read_dashboard",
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
    "provider_connections:read",
    "screen:tenant.integrations",
    "faq:read",
    "authority_removals:read",
    "screen:ajuda:duvidas",
    "screen:ajuda:manuais",
    "geographic:read",
    "payouts:read",
    "screen:finance.payouts", // B-LEG-M05-10 (F1)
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
    "screen:registry.authorityUnits",
    "impound:read",
    "impound:read_dashboard",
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
    SCREEN_REPORTS_PROCESS_MOVEMENTS,
    SCREEN_REPORTS_REMOVALS,
    "reports:money:read",
    ...MONEY_REPORT_SCREEN_KEYS,
    SCREEN_REPORTS_STOCK,
    SCREEN_REPORTS_BILLING,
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
  organization_view: [], // B-USERS-CONCESSAO:sem-chave
} as const satisfies Record<Role, readonly Permission[]>;

// Mantém a concessão da tela igual à leitura efetiva do papel, inclusive para o provisionador.
const rolePermissions: Record<Role, readonly Permission[]> = { ...BASE_ROLE_PERMISSIONS };
// D-DONO-0101: somente estas telas de Frota vêm no perfil. As demais continuam nominais.
// O gestor do grupo já acessa a organização como tenant_admin. `manager` não identifica o gestor pai.
// Sem limite de gasto persistido (d01-gestorpai), Financeiro NÃO recebe approve.
const operationalProfilePermissions: Partial<Record<Role, readonly Permission[]>> = {
  tenant_admin: ["screen:registry.vehicles", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", "purchase_quotes:approve"],
  manager: ["screen:registry.vehicles", "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share"],
  // D-DONO-0101-FROTA-TABELA-APROVADA (posterior): o Operador do escritório não tem Pedidos de compra.
  operator: ["screen:registry.vehicles"],
  field_dispatcher: ["screen:registry.vehicles"],
  finance: ["screen:fleet.purchase-orders", "screen:fleet.purchase-quotes", "purchase_quotes:read"],
  inventory: ["screen:fleet.purchase-orders", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share"],
};
const financeSubscreenKeys = Object.keys(FINANCE_SUBSCREEN_READ) as (keyof typeof FINANCE_SUBSCREEN_READ)[];
// Provisiona as concessões persistidas para manter os acessos dos perfis padrão de cadastro.
const registryScreenGrants = [
  ["authority_credentials:manage", "screen:registry.authorityCredentials"],
  ["provider_vehicles:read", "screen:registry.providerVehicles"],
  ["provider_vehicles:create", "screen:registry.providerVehicles"],
] as const satisfies readonly (readonly [Permission, Permission])[];
for (const role of DEFAULT_ROLES) {
  const permissions = rolePermissions[role];
  const screens = financeSubscreenKeys.filter((screen) =>
    FINANCE_SUBSCREEN_READ[screen].every((read) => permissions.includes(read)),
  );
  rolePermissions[role] = [...new Set([
    ...permissions.filter((key) => !Object.hasOwn(FINANCE_SUBSCREEN_READ, key) && !(LOCATION_SCREEN_KEYS as readonly string[]).includes(key)),
    ...(operationalProfilePermissions[role] ?? []),
    ...screens,
    ...registryScreenGrants.filter(([action]) => permissions.includes(action)).map(([, screen]) => screen),
  ])];
  // O índice normalizado é inicializado depois desta montagem. Aqui as chaves são literais e fechadas.
  rolePermissions[role] = applyFleetProfileDefaults(rolePermissions[role], [role]).map(permission => {
    if (!(PERMISSION_CATALOG as readonly string[]).includes(permission)) {
      throw new Error(`Frota: chave fora do catálogo em ${role}: ${permission}`);
    }
    return permission as Permission;
  });
}
export const ROLE_PERMISSIONS: Readonly<typeof rolePermissions> = rolePermissions;

// B-SAN3-04a (item 15, P-RBAC-CHECKLIST-DRIFT) — REVOGAÇÕES DELIBERADAS, NOMEADAS. `scripts/provision-rbac.ts` é
// aditivo e nunca remove concessão (revogar às cegas em deploy derrubaria acesso concedido de propósito). Tirar uma
// permissão do catálogo, portanto, NÃO a tira de uma base já provisionada (produção, dev). Esta lista é a exceção
// controlada: cada item é uma revogação DECIDIDA, com a decisão que a nomeia; o passo 3-bis do provisionamento a
// aplica no papel GLOBAL (`tenant_id IS NULL`), de forma idempotente (2ª execução remove 0), e a relata; `--dry-run`
// só relata. O `satisfies` recusa papel ou permissão fora do catálogo: revogação órfã não compila.
export const DELIBERATE_REVOCATIONS = [
  { role: "legacy_yard_operator", permission: "charging:settle", decision: "D-DONO-0101-OPERADOR-DE-PATIO-SEM-CAIXA" },
  { role: "legacy_yard_operator", permission: "screen:impound_settlement", decision: "D-DONO-0101-OPERADOR-DE-PATIO-SEM-CAIXA" },
  { role: "legacy_yard_operator", permission: "screen:patios.cash", decision: "D-DONO-0101-OPERADOR-DE-PATIO-SEM-CAIXA" },
  { role: "super_admin", permission: "charging:cash_out", decision: "B-CAIXA-SAIDAS — Plataforma não registra saídas da organização." },
  { role: "platform_admin", permission: "charging:cash_out", decision: "B-CAIXA-SAIDAS — Plataforma não registra saídas da organização." },
  { role: "super_admin", permission: "charging:cash_out_approve", decision: "B-CAIXA-SAIDAS — Plataforma não autoriza saídas da organização." },
  { role: "platform_admin", permission: "charging:cash_out_approve", decision: "B-CAIXA-SAIDAS — Plataforma não autoriza saídas da organização." },
  {
    role: "super_admin",
    permission: "charging:reverse_settlement",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA (decisoes-dono.md:1206), estendida à quitação do pátio pelo B-LEG-M03-08a — plataforma sozinha não estorna",
  },
  {
    role: "platform_admin",
    permission: "charging:reverse_settlement",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA (decisoes-dono.md:1206), estendida à quitação do pátio pelo B-LEG-M03-08a — plataforma sozinha não estorna",
  },
  {
    role: "super_admin",
    permission: "fiscal_documents:cancel",
    decision: "B-LEG-M07-04a-2 — ação fiscal somente por concessão individual",
  },
  {
    role: "platform_admin",
    permission: "fiscal_documents:cancel",
    decision: "B-LEG-M07-04a-2 — ação fiscal somente por concessão individual",
  },
  {
    role: "tenant_admin",
    permission: "fiscal_documents:cancel",
    decision: "B-LEG-M07-04a-2 — ação fiscal somente por concessão individual",
  },
  {
    role: "legacy_complement_manage_fiscal_documents",
    permission: "fiscal_documents:cancel",
    decision: "B-LEG-M07-04a-2 — complemento não concede ação fiscal",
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
  {
    role: "super_admin",
    permission: "financial_entries:reverse",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA — chave nova nasce bloqueada para o administrador (decisoes-dono.md:1206)",
  },
  {
    role: "platform_admin",
    permission: "financial_entries:reverse",
    decision: "B-SEG-PERM-NOVA-BLOQUEADA — chave nova nasce bloqueada para o administrador (decisoes-dono.md:1206)",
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
  // EMENDA 2 (B-LEG-M05-08a): o born-block é aplicado à UNIÃO, não por papel — papel misto não o contorna.
  return applyM01AdminBornBlock(
    applyLegacyMediaUploadBornBlock(
      applyCashOutBornBlock(
        applySettlementReverseBornBlock(
          applyFinancialEntriesReverseBornBlock(
            applyPresentationBornBlock(uniquePermissions(roles.flatMap((role) => [...ROLE_PERMISSIONS[role]])), roles),
            roles,
          ),
          roles,
        ),
        roles,
      ),
      roles,
    ),
    roles,
  );
}

export function uniquePermissions(
  permissions: readonly Permission[],
): Permission[] {
  return [...new Set(permissions)];
}

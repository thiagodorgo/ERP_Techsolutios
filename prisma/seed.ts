import "dotenv/config";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { PrismaClient } from "@prisma/client";

import {
  DEFAULT_ROLES,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  LocalAuthCredentialRepository,
  LocalAuthCredentialService,
} from "../src/modules/auth/index.js";
import { withTenantRls } from "../src/database/rls.js";
import { assertSeedAllowed } from "./seed-guard.js";
import { SUBSCRIPTION_PLAN_SEEDS } from "../src/modules/subscription-billing/plans/plan-catalog.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";

// P-SAN-SEED-GUARD (Ω-INFRA-3): aborta se NODE_ENV=production sem opt-in explícito (seed é demo).
assertSeedAllowed();

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required to run prisma/seed.ts.");
}

const adapter = createPgAdapter(connectionString);
const prisma = new PrismaClient({ adapter });

const permissionDescriptions = {
  "platform:cloud-charge-rules:read": "Consultar regras comerciais de markup cloud no Console da Plataforma.",
  "platform:cloud-charge-rules:write": "Criar e editar regras comerciais de markup cloud no Console da Plataforma.",
  "platform:cloud-charges:read": "Consultar calculos e charges cloud por tenant no Console da Plataforma.",
  "platform:cloud-charges:calculate": "Executar calculo de charges cloud com markup por tenant.",
  "platform:cloud-cost-allocation:read": "Consultar runs e alocacoes de custo cloud por tenant.",
  "platform:cloud-cost-allocation:run": "Executar motor de alocacao de custo cloud por tenant.",
  "platform:cloud-costs:read": "Consultar custos AWS CUR brutos importados no Console da Plataforma.",
  "platform:cloud-costs:import": "Importar custos AWS CUR via fonte segura sem credenciais reais.",
  "platform:cloud-usage:read": "Consultar uso cloud medido por tenant no Console da Plataforma.",
  "platform:dashboard:read": "Consultar visao geral do Console da Plataforma.",
  "platform:tenants:read": "Consultar tenants no Console da Plataforma.",
  "platform:audit:read": "Consultar auditoria global do Console da Plataforma.",
  "platform:billing:read": "Consultar planos, versoes e assinaturas de cobranca no Console da Plataforma.",
  "platform:billing:manage": "Criar e editar planos, versoes e assinaturas de cobranca no Console da Plataforma.",
  "platform:legacy-import:read": "Consultar lotes e mapas da migração do sistema antigo na plataforma.",
  "platform:legacy-import:run": "Executar, pausar e retomar a migração do sistema antigo na plataforma.",
  "legacy_archive:read": "Consultar o arquivo do sistema antigo da própria organização.",
  "legacy_archive:read_financial": "Consultar o recorte financeiro e fiscal do arquivo do sistema antigo.",
  "legacy_archive:export": "Solicitar e executar exportação aprovada do arquivo do sistema antigo.",
  "legacy_archive:promote": "Promover registro encerrado do arquivo do sistema antigo a trabalho novo, com aprovação de outro administrador.",
  "legacy_archive:read_yard": "Consultar a tela de veículos e pátio do arquivo do sistema antigo.",
  "legacy_archive:read_people": "Consultar a tela de pessoas e perfis do arquivo do sistema antigo.",
  "legacy_archive:read_access_log": "Consultar a tela de acessos do arquivo do sistema antigo.",
  "legacy_archive:read_media": "Consultar metadados e arquivos verificados do acervo antigo.",
  "legacy_import:read": "Consultar lotes e pendências da migração da própria organização.",
  "legacy_import:hold_resolve": "Decidir pendências da migração da própria organização com motivo e auditoria.",
  "legacy_import:read_holds": "Acessar a tela da área de espera da migração.",
  "tenant.manage": "Gerenciar configuracoes, filiais e dados administrativos do tenant.",
  "users.manage": "Criar e alterar usuarios do tenant.",
  "users.read": "Consultar usuarios do tenant.",
  "users:read": "Consultar usuarios do tenant no padrao RBAC namespace.",
  "roles.manage": "Consultar e manter papeis e permissoes.",
  "audit.read": "Consultar trilhas de auditoria do tenant.",
  "audit:read": "Consultar trilhas de auditoria do tenant no padrao RBAC namespace.",
  "dashboard:read": "Consultar dashboard e visao operacional do tenant.",
  "tenant_settings:read": "Consultar configuracoes administrativas do tenant.",
  "tenant_settings:update": "Criar e atualizar Parametros (configuracoes key-value) do tenant.",
  "work_orders:read": "Consultar ordens de servico.",
  "work_orders:create": "Criar ordens de servico.",
  "work_orders:update": "Atualizar dados editaveis de ordens de servico.",
  "work_orders:assign": "Atribuir operador ou usuario a ordens de servico.",
  "work_orders:status": "Alterar status operacional de ordens de servico.",
  "work_orders:cancel": "Cancelar ordens de servico.",
  "work_orders:mileage_correct": "Corrigir a quilometragem da OS (base).",
  "work_orders:delete": "Excluir ordens de servico quando permitido por regra futura.",
  "work_orders:comment": "Registrar comentario livre na timeline da ordem de servico.",
  "field_location:read": "Consultar localizacao operacional de campo.",
  "field_location:send": "Enviar localizacao operacional de campo.",
  "field_location:history": "Consultar historico de localizacao de campo.",
  "field_operator:read": "Consultar operadores em campo.",
  "field_operator:action": "Executar acoes sobre operadores em campo.",
  "field_dispatch:read": "Consultar despachos operacionais.",
  "field_dispatch:create": "Criar despachos operacionais.",
  "field_dispatch:update": "Atualizar despachos operacionais.",
  "field_dispatch:cancel": "Cancelar despachos operacionais com motivo.",
  "field_dispatch:reassign": "Reatribuir despachos operacionais para outro operador.",
  "logistics:read": "Consultar visao logistica do tenant.",
  "logistics_routes:read": "Consultar rotas logisticas.",
  "billing:read": "Consultar cobrancas do tenant.",
  "invoices:read": "Consultar faturas do tenant.",
  "payments:read": "Consultar pagamentos do tenant.",
  "reports:read": "Consultar Relatórios e análises da organização.",
  "purchase_orders:read": "Consultar Pedidos de Compra da organização.",
  "purchase_orders:create": "Criar Pedidos de Compra da organização.",
  "commissions:read": "Consultar politicas, eventos-base e resultados do motor de comissoes do tenant.",
  "commissions:read_own": "Consultar apenas informacoes proprias de comissao quando a visao individual estiver disponivel.",
  "commissions:manage_policy": "Criar e manter politicas e regras-base de comissao do tenant.",
  "commissions:calculate": "Registrar eventos-base e executar a base operacional do motor de comissoes.",
  "commissions:approve": "Aprovar resultados e ciclos de comissao quando a etapa estiver disponivel.",
  "commissions:adjust": "Registrar ajustes controlados de comissao quando a etapa estiver disponivel.",
  "commissions:settle": "Marcar ciclos de comissao como liquidados quando a etapa estiver disponivel.",
  "commissions:audit": "Consultar trilha e diagnostico operacional do motor de comissoes.",
  "expense_report:read": "Consultar Prestações de Contas permitidas do tenant.",
  "expense_report:read_own": "Consultar apenas Prestações de Contas próprias.",
  "expense_report:create": "Criar Prestação de Contas no modulo Gestao de Despesas.",
  "expense_report:update": "Atualizar Prestação de Contas em status editavel.",
  "expense_report:submit": "Submeter Prestação de Contas para aprovacao.",
  "expense_report:approve_manager": "Aprovar Prestação de Contas operacionalmente como manager.",
  "expense_report:approve_finance": "Validar Prestação de Contas financeiramente.",
  "expense_report:return": "Devolver Prestação de Contas para correcao com motivo.",
  "expense_report:reject": "Rejeitar Prestação de Contas com justificativa.",
  "expense_report:pay": "Agendar ou registrar pagamento/devolucao futura de Prestação de Contas.",
  "expense_policy:read": "Consultar politicas e categorias de Gestao de Despesas.",
  "expense_policy:manage": "Gerenciar politicas de Gestao de Despesas.",
  "expense_receipt:attach": "Anexar metadados de recibos a itens de despesa.",
  "expense_sync:write": "Enviar lote idempotente de acoes mobile de despesas.",
  "expense_audit:read": "Consultar trilha e diagnostico de Gestao de Despesas.",
  "os.manage": "Gerenciar ordens de servico.",
  "os.read": "Consultar ordens de servico.",
  "inventory.manage": "Gerenciar estoque e movimentacoes.",
  "inventory.read": "Consultar estoque.",
  "finance.manage": "Gerenciar informacoes financeiras.",
  "finance.read": "Consultar informacoes financeiras.",
  "finance:read": "Consultar informacoes financeiras no padrao RBAC namespace.",
  "notifications:read": "Consultar a propria caixa de notificacoes internas.",
  "notifications:update": "Marcar notificacoes proprias como lidas ou arquivadas.",
  "notifications:create": "Criar e cancelar notificacoes agendadas (privada, publica ou personalizada) do tenant.",
  "sessions:read": "Consultar sessoes ativas e o historico de acessos dos usuarios do tenant.",
  "sessions:revoke": "Encerrar (revogar) a sessao de um usuario do tenant, forcando novo login.",
  "telemetry:read": "Consultar o console de Telemetria (acessos, quilometragem, rastreamento, recusas e dispositivos) dos profissionais do tenant.",
  "authority_credentials:manage": "Provisionar as credenciais da autoridade solicitante (portal da autoridade): criar, rotacionar senha, suspender e revogar. Credencial propria, isolada do login do ERP.",
  "tenant_checklists:read": "Consultar checklists configuraveis do tenant.",
  "tenant_checklists:create": "Criar checklists configuraveis do tenant.",
  "tenant_checklists:update": "Editar, ativar e inativar checklists configuraveis do tenant.",
  "tenant_checklists:publish": "Publicar versoes de checklist configuravel.",
  "checklist_runs:read": "Consultar execucoes, comparacoes, respostas e evidencias de checklist.",
  "checklist_runs:create": "Iniciar execucoes de checklist publicado.",
  "checklist_runs:update": "Registrar respostas, anexos, marcadores e divergencias de checklist.",
  "checklist_runs:complete": "Concluir execucoes de checklist.",
  "checklist_runs:acknowledge": "Registrar ciencia de responsabilidade em execucoes de checklist.",
  "price_tables:read": "Consultar Tabelas de Valores (precos) do tenant.",
  "price_tables:create": "Criar Tabelas de Valores do tenant.",
  "price_tables:update": "Editar, publicar, arquivar e inativar Tabelas de Valores do tenant.",
  "tariffs:read": "Consultar Tarifas (itens de preco) das Tabelas de Valores do tenant.",
  "tariffs:create": "Criar Tarifas nas Tabelas de Valores do tenant.",
  "tariffs:update": "Editar e inativar Tarifas das Tabelas de Valores do tenant.",
  "yard:read": "Consultar Patios, areas e vagas (local de guarda fisico) do tenant.",
  "yard:create": "Criar Patios, areas e vagas do tenant.",
  "yard:update": "Editar Patios, areas e vagas (inclusive bloqueio operacional de vaga) do tenant.",
  "jurisdiction:read": "Consultar Perfis normativos (prazos legais, diaria, teto, exigencias de liberacao) do tenant.",
  "jurisdiction:create": "Criar Perfis normativos (convenio publico ou contrato privado) do tenant.",
  "jurisdiction:update": "Editar e inativar Perfis normativos do tenant.",
  "impound:read": "Consultar Processos de custodia, timeline de eventos e verificacao da cadeia de integridade do tenant.",
  "impound:create": "Abrir Processos de custodia (registro-prova da entrada do bem) do tenant.",
  "impound:update": "Corrigir metadados do bem/origem do Processo de custodia do tenant.",
  "impound:transition": "Movimentar o estado do Processo de custodia (recepcao, liberacao, leilao) do tenant.",
  "impound:inspect": "Registrar e completar a vistoria de recepcao (dados minimos + fotos obrigatorias) do Processo de custodia do tenant.",
  "impound:allocate": "Alocar, liberar e mover a vaga do patio para o Processo de custodia do tenant.",
  "impound:notify": "Registrar emissao/dispensa de notificacoes legais do processo de custodia.",
  "charging:read": "Consultar encargos (remocao, diarias, adicionais, ajustes) e a memoria de calculo do Processo de custodia do tenant.",
  "charging:create": "Lancar encargos adicionais e ajustes (append-only) no Processo de custodia do tenant; a diaria e acumulada pelo SISTEMA.",
  "charging:settle": "Registrar a quitacao (pagamento) dos encargos exigiveis do Processo de custodia do tenant; reconcilia diarias sobre-acumuladas por estorno. Nunca altera valor.",
  "release:process": "Montar o dossie de liberacao (quem retira + checklist de requisitos) do Processo de custodia do tenant.",
  "release:approve": "Registrar a autorizacao da autoridade para a liberacao do veiculo (Processo de custodia) do tenant.",
  "auction:appraise": "Registrar e consultar a avaliacao sigilosa do leilao (valor de avaliacao e lance minimo, art. 28) do Processo de custodia do tenant.",
  "auction:integration_manage": "Configurar a integracao autenticada com o parceiro de leilao da organizacao.",
  "auction:manage": "Preparar e conduzir lotes e rodadas do leilao da organizacao.",
  "auction:pickup": "Autorizar e registrar a retirada fisica pelo arrematante na organizacao.",
  "auction:record_result": "Registrar ou importar o resultado do leilao da organizacao.",
  "auction:reclaim": "Resgatar antes da venda um processo em lote (LOTTED -> ACTIVE_CUSTODY), com fundamento registrado.",
  "service_quotes:read": "Consultar Orcamentos (precos congelados) do tenant.",
  "service_quotes:create": "Criar Orcamentos congelando o preco da Tarifa vigente.",
  "service_quotes:update": "Editar (quantidade/notas em rascunho) e mudar situacao de Orcamentos.",
  "service_quotes:approve": "Aprovar Orcamento gerando a OS (idempotente) e compartilhar o link do Orcamento.",
  "work_order_financials:read": "Consultar o Financeiro da OS (itens lancados e total agregado).",
  "work_order_financials:create": "Lancar itens no Financeiro da OS congelando o preco da Tarifa vigente.",
  "work_order_financials:update": "Editar (quantidade/descricao/notas) e remover (exclusao logica) itens do Financeiro da OS.",
  "financial_accounts:read": "Consultar Contas financeiras (caixa/banco/carteira) do tenant.",
  "financial_accounts:create": "Criar Contas financeiras do tenant.",
  "financial_accounts:update": "Editar e desativar (exclusao logica) Contas financeiras do tenant.",
  "financial_titles:read": "Consultar Titulos financeiros (a pagar/receber) do tenant.",
  "financial_titles:create": "Criar Titulos financeiros (a pagar/receber) do tenant.",
  "financial_titles:update": "Editar, mudar situacao e excluir (logica) Titulos financeiros do tenant.",
  "professional_statements:read": "Consultar o Extrato do profissional (razao financeiro por profissional) do tenant.",
  "professional_statements:create": "Lancar AJUSTE manual no Extrato do profissional do tenant.",
  "professional_statements:update": "Editar a descricao e retirar (exclusao logica) lancamentos do Extrato do profissional do tenant.",
  "financial_entries:read": "Consultar Caixa/Extrato e saldo das Contas financeiras do tenant.",
  "financial_entries:create": "Lancar caixa (entrada/saida) e liquidar Titulos financeiros do tenant.",
  "financial_entries:update": "Editar, estornar e excluir (logica) lancamentos de caixa do tenant.",
  "cheques:read": "Consultar Cheques (recebidos/emitidos) e seu ciclo de vida do tenant.",
  "cheques:create": "Registrar Cheques (recebidos/emitidos) do tenant.",
  "cheques:update": "Depositar, compensar (posta caixa), devolver e cancelar Cheques do tenant.",
  "financial_period:read": "Consultar o fechamento financeiro por competencia (status, snapshot e pendencias) do tenant.",
  "financial_period:close": "Fechar a competencia financeira (trava retroativa) do tenant.",
  "financial_period:reopen": "Reabrir competencia financeira fechada (exige justificativa) do tenant.",
  "branches:read": "Consultar Filiais do tenant.",
  "branches:create": "Criar Filiais do tenant.",
  "branches:update": "Editar e inativar Filiais do tenant (status inactive).",
  "suppliers:read": "Consultar Fornecedores do tenant.",
  "suppliers:create": "Criar Fornecedores do tenant.",
  "suppliers:update": "Editar e inativar Fornecedores do tenant.",
  "operator_profiles:read": "Consultar Profissionais (perfis dos operadores de campo) do tenant.",
  "operator_profiles:create": "Criar Profissionais (perfil profissional de operador de campo) do tenant.",
  "operator_profiles:update": "Editar, gerir consentimento e inativar Profissionais do tenant.",
  "tags:read": "Consultar Tags (marcadores/etiquetas) do tenant.",
  "tags:create": "Criar Tags do tenant.",
  "tags:update": "Editar e inativar Tags do tenant.",
  "pois:read": "Consultar POIs (pontos de interesse geograficos) do tenant.",
  "pois:create": "Criar POIs do tenant.",
  "pois:update": "Editar e inativar POIs do tenant.",
} satisfies Record<Permission, string>;

async function main(): Promise<void> {
  // Ω-ACESSO — módulos provisionados ao tenant demo (governam a visibilidade dos itens de menu com
  // requiredModules; field_operations habilita o Mapa Operacional). Sem isto o menu vem vazio (modules []).
  // B-SAN3-18 (R2-04 da Emenda 1) — com o gate de módulo, o servidor RECUSA a área que a organização não tem. A lista
  // é a de antes, sem o apelido `checklists` (a chave canônica `tenant_checklist` já está aqui), MAIS toda chave que o
  // gate ou o menu cobram (`ALL_MODULE_CLASSES`, src/modules/navigation/route-modules.ts): sem isso a demo perderia
  // Estoque, Clientes, Fornecedores, Aprovações, Frota, Pátios, Telemetria, Cadastros, Orçamentos e Despesas.
  // Array LITERAL, uma chave por linha (tests/san3-18-module-vocabulary.test.ts lê este texto e confere que cobre
  // `ALL_MODULE_CLASSES`).
  const DEMO_TENANT_MODULES = [
    "dashboard",
    "work_orders",
    "field_operations",
    "logistics",
    "finance",
    "tenant_checklist",
    "notifications",
    "users",
    "audit",
    "inventory",
    "customers",
    "suppliers",
    "approvals",
    "vehicles",
    "patios",
    "telemetry",
    "master_data",
    "quotes",
    "expense_management",
  ];
  const tenant = await prisma.tenant.upsert({
    where: {
      slug: "demo",
    },
    update: {
      name: "Organização Demonstração",
      status: "active",
      modules: DEMO_TENANT_MODULES,
    },
    create: {
      name: "Organização Demonstração",
      slug: "demo",
      status: "active",
      modules: DEMO_TENANT_MODULES,
    },
  });

  // B-ASS-02: catálogo de desenvolvimento. Produção recebe os mesmos seis códigos pela M1-d;
  // versões e preços nunca nascem no seed e permanecem sob cadastro explícito da plataforma.
  for (const plan of SUBSCRIPTION_PLAN_SEEDS) {
    await prisma.subscriptionPlan.upsert({
      where: { code: plan.code },
      update: {
        kind: plan.kind,
        name: plan.name,
        description: plan.description,
        active: plan.active,
      },
      create: {
        code: plan.code,
        kind: plan.kind,
        name: plan.name,
        description: plan.description,
        active: plan.active,
        created_by: null,
      },
    });
  }

  const permissions = new Map<Permission, { id: string }>();
  const roles = new Map<Role, { id: string }>();

  for (const permission of PERMISSION_CATALOG) {
    // Fallback: permissões novas (ex.: frota/estoque da Rodada F) podem não ter
    // descrição no mapa — `description` é NOT NULL, então geramos uma genérica.
    const description = permissionDescriptions[permission] ?? `Permissão ${permission}.`;
    const permissionRecord = await prisma.permission.upsert({
      where: {
        key: permission,
      },
      update: {
        description,
      },
      create: {
        key: permission,
        description,
      },
      select: {
        id: true,
      },
    });

    permissions.set(permission, permissionRecord);
  }

  // B-SAN3-04a (item 14, P-033) e B-SAN3-07 (item 47, P-SAN3-04A-SEED-PAPEIS-LEGADOS): uma base preparada como a CI
  // (migrate + seed, sem db:provision-rbac) só tem linha global para os papéis que este laço semeia, e o gate lê o
  // BANCO em CORE_SAAS_PERSISTENCE=prisma. Semeia-se DEFAULT_ROLES menos `platform_admin`, a MESMA regra de
  // scripts/provision-rbac.ts: os 12 papéis de sistema de produção, com as concessões do catálogo. `platform_admin` é
  // pseudo-papel do plano de controle (claims do JWT) e nunca tem linha em banco. Mudança aditiva: nada é removido.
  const SEEDED_SYSTEM_ROLES = DEFAULT_ROLES.filter((role) => role !== "platform_admin");

  for (const role of SEEDED_SYSTEM_ROLES) {
    const roleRecord = await upsertSystemRole(role);
    roles.set(role, roleRecord);

    for (const permission of ROLE_PERMISSIONS[role]) {
      const permissionRecord = permissions.get(permission);

      if (!permissionRecord) {
        throw new Error(`Permission not seeded: ${permission}`);
      }

      await prisma.rolePermission.upsert({
        where: {
          role_id_permission_id: {
            role_id: roleRecord.id,
            permission_id: permissionRecord.id,
          },
        },
        update: {},
        create: {
          role_id: roleRecord.id,
          permission_id: permissionRecord.id,
        },
      });
    }
  }

  const tenantAdminRole = roles.get("tenant_admin");
  const superAdminRole = roles.get("super_admin");

  if (!tenantAdminRole) {
    throw new Error("tenant_admin role was not seeded.");
  }

  if (!superAdminRole) {
    throw new Error("super_admin role was not seeded.");
  }

  await withTenantRls(prisma, tenant.id, async (tx) => {
    const branch = await tx.branch.upsert({
      where: {
        tenant_id_code: {
          tenant_id: tenant.id,
          code: "MAIN",
        },
      },
      update: {
        name: "Filial Principal",
        status: "active",
      },
      create: {
        tenant_id: tenant.id,
        name: "Filial Principal",
        code: "MAIN",
        status: "active",
      },
    });

    // Ω2-e — Parâmetros default do tenant demo (upsert idempotente por [tenant_id, key]).
    const demoTenantSettings = [
      { key: "organization.theme", value: "enterprise_blue", category: "appearance" },
      { key: "organization.currency", value: "BRL", category: "general" },
      { key: "organization.timezone", value: "America/Sao_Paulo", category: "general" },
      { key: "organization.business_name", value: "Organização Demonstração", category: "general" },
    ];

    for (const setting of demoTenantSettings) {
      await tx.tenantSetting.upsert({
        where: {
          tenant_id_key: {
            tenant_id: tenant.id,
            key: setting.key,
          },
        },
        update: {
          value: setting.value,
          category: setting.category,
        },
        create: {
          tenant_id: tenant.id,
          key: setting.key,
          value: setting.value,
          category: setting.category,
        },
      });
    }

    const admin = await tx.user.upsert({
      where: {
        tenant_id_email: {
          tenant_id: tenant.id,
          email: "admin.demo@example.com",
        },
      },
      update: {
        name: "Admin Demo",
        status: "active",
        branch_id: branch.id,
      },
      create: {
        tenant_id: tenant.id,
        branch_id: branch.id,
        name: "Admin Demo",
        email: "admin.demo@example.com",
        status: "active",
      },
    });

    // B-LEG-M02-01 — quatro modelos versionados do pátio. Cada componente conserva tabela+coluna de origem;
    // os dois sentidos apontam para o mesmo schema e viram execuções distintas pela fase da run.
    for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
      const existingTemplate = await tx.checklistTemplate.findFirst({
        where: { tenant_id: tenant.id, name: definition.name, deleted_at: null },
        select: { id: true },
      });
      const template = existingTemplate
        ? await tx.checklistTemplate.update({
            where: { id: existingTemplate.id },
            data: {
              description: "Modelo padrão versionado da vistoria de entrada e saída do pátio.",
              type: "custom",
              status: "published",
              schema: { kind: "yard_inspection", vehicleInspectionType: definition.vehicleInspectionType },
              updated_by: admin.id,
              published_at: new Date(),
            },
          })
        : await tx.checklistTemplate.create({
            data: {
              tenant_id: tenant.id,
              name: definition.name,
              description: "Modelo padrão versionado da vistoria de entrada e saída do pátio.",
              type: "custom",
              status: "published",
              version: 1,
              schema: { kind: "yard_inspection", vehicleInspectionType: definition.vehicleInspectionType },
              created_by: admin.id,
              updated_by: admin.id,
              published_at: new Date(),
            },
          });

      for (const [orderIndex, component] of definition.components.entries()) {
        await tx.checklistTemplateComponent.upsert({
          where: {
            tenant_id_template_id_component_key: {
              tenant_id: tenant.id,
              template_id: template.id,
              component_key: component.key,
            },
          },
          update: {
            type: component.type,
            label: component.label,
            order_index: orderIndex,
            config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
          },
          create: {
            tenant_id: tenant.id,
            template_id: template.id,
            component_key: component.key,
            type: component.type,
            label: component.label,
            required: false,
            order_index: orderIndex,
            config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
            validation_rules: {},
            visibility_rules: {},
          },
        });
      }

      for (const role of ["custody_yard", "custody_exit"] as const) {
        const existingRule = await tx.checklistApplicabilityRule.findFirst({
          where: {
            tenant_id: tenant.id,
            vehicle_inspection_type: definition.vehicleInspectionType,
            role,
            is_active: true,
            deleted_at: null,
          },
          select: { id: true },
        });
        if (!existingRule) {
          await tx.checklistApplicabilityRule.create({
            data: {
              tenant_id: tenant.id,
              template_id: template.id,
              vehicle_inspection_type: definition.vehicleInspectionType,
              role,
              is_active: true,
              notes: "Modelo padrão da vistoria de pátio por tipo de veículo.",
              created_by: admin.id,
              updated_by: admin.id,
            },
          });
        }
      }
    }

    const existingAdminAssignment = await tx.userRoleAssignment.findFirst({
      where: {
        tenant_id: tenant.id,
        user_id: admin.id,
        role_id: tenantAdminRole.id,
        branch_id: null,
      },
      select: {
        id: true,
      },
    });

    if (!existingAdminAssignment) {
      await tx.userRoleAssignment.create({
        data: {
          tenant_id: tenant.id,
          user_id: admin.id,
          role_id: tenantAdminRole.id,
          branch_id: null,
        },
      });
    }

    const localAuthCredentials = new LocalAuthCredentialService(
      new LocalAuthCredentialRepository(tx),
      {
        findByIdForTenant: (userId, tenantId) =>
          tx.user.findFirst({
            where: {
              id: userId,
              tenant_id: tenantId,
            },
            select: {
              id: true,
              tenant_id: true,
              email: true,
            },
          }),
      },
    );

    await localAuthCredentials.upsertCredentialForUser({
      tenant_id: tenant.id,
      user_id: admin.id,
      email: admin.email,
      password: readDemoAdminPassword(),
    });

    const platformAdmin = await tx.user.upsert({
      where: {
        tenant_id_email: {
          tenant_id: tenant.id,
          email: readPlatformAdminEmail(),
        },
      },
      update: {
        name: "Platform Admin Local",
        status: "active",
        branch_id: branch.id,
      },
      create: {
        tenant_id: tenant.id,
        branch_id: branch.id,
        name: "Platform Admin Local",
        email: readPlatformAdminEmail(),
        status: "active",
      },
    });

    const existingPlatformAdminAssignment = await tx.userRoleAssignment.findFirst({
      where: {
        tenant_id: tenant.id,
        user_id: platformAdmin.id,
        role_id: superAdminRole.id,
        branch_id: null,
      },
      select: {
        id: true,
      },
    });

    if (!existingPlatformAdminAssignment) {
      await tx.userRoleAssignment.create({
        data: {
          tenant_id: tenant.id,
          user_id: platformAdmin.id,
          role_id: superAdminRole.id,
          branch_id: null,
        },
      });
    }

    await localAuthCredentials.upsertCredentialForUser({
      tenant_id: tenant.id,
      user_id: platformAdmin.id,
      email: platformAdmin.email,
      password: readPlatformAdminPassword(),
    });

    const existingSeedAudit = await tx.auditLog.findFirst({
      where: {
        tenant_id: tenant.id,
        action: "seed.initialized",
        entity: "database",
        entity_id: tenant.id,
      },
      select: {
        id: true,
      },
    });

    if (!existingSeedAudit) {
      await tx.auditLog.create({
        data: {
          tenant_id: tenant.id,
          actor_user_id: admin.id,
          action: "seed.initialized",
          entity: "database",
          entity_id: tenant.id,
          metadata: {
            source: "prisma/seed.ts",
            auth_note: "Admins locais criados com senhas configuraveis por DEMO_ADMIN_PASSWORD e E2E_PLATFORM_PASSWORD.",
          },
        },
      });
    }
  });
}

async function upsertSystemRole(role: Role): Promise<{ id: string }> {
  const existingRole = await prisma.role.findFirst({
    where: {
      key: role,
      tenant_id: null,
    },
    select: {
      id: true,
    },
  });

  if (existingRole) {
    return prisma.role.update({
      where: {
        id: existingRole.id,
      },
      data: {
        name: formatRoleName(role),
        scope: "system",
      },
      select: {
        id: true,
      },
    });
  }

  return prisma.role.create({
    data: {
      key: role,
      name: formatRoleName(role),
      scope: "system",
    },
    select: {
      id: true,
    },
  });
}

function formatRoleName(role: string): string {
  return role
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function readDemoAdminPassword(): string {
  const configuredPassword = process.env.DEMO_ADMIN_PASSWORD?.trim();

  if (configuredPassword) {
    return configuredPassword;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("DEMO_ADMIN_PASSWORD is required when running seed in production.");
  }

  return "ChangeMe123!";
}

function readPlatformAdminEmail(): string {
  return process.env.E2E_PLATFORM_EMAIL?.trim().toLowerCase() || "platform.admin@erp.local";
}

function readPlatformAdminPassword(): string {
  const configuredPassword = process.env.E2E_PLATFORM_PASSWORD?.trim() || process.env.PLATFORM_ADMIN_PASSWORD?.trim();

  if (configuredPassword) {
    return configuredPassword;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("E2E_PLATFORM_PASSWORD or PLATFORM_ADMIN_PASSWORD is required when running seed in production.");
  }

  return "platform-admin-dev-password";
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

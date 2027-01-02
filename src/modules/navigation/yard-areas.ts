// B-DEPLOY-ACESSOS-INICIAIS, fatia F6 — a classe de cada rota de `/api/v1` para quem NÃO vê a empresa inteira.
//
//   - SEPARA: a pessoa entra e vê só o que é dela; `evidence` é o teste que prova;
//   - FECHADA: a área ainda não separa por pátio. Só a empresa inteira entra, até o bloco dono (`owner`) entregar;
//   - DA_ORGANIZACAO: o dado é da empresa ou da própria pessoa, sem pátio nele; as permissões da rota decidem;
//   - ABERTA: a pessoa entra e PODE ver a mais; trancar pararia o pátio. A conferência dos acessos iniciais (F1b)
//     cobra cada uma, e `owner` diz quem separa;
//   - FORA_DA_TRAVA: pública, sessão própria ou console da plataforma, que tem guarda própria.
//
// ROTA NOVA: escreva a linha dela aqui. Sem linha ela é tratada como FECHADA e `tests/b-deploy-trava-area.test.ts`
// fica vermelho. Na dúvida, ABERTA com dono; SEPARA exige o teste, com sessão real, em que o recurso de outro pátio
// responde como o inexistente. Quem separa uma área muda a linha dela no mesmo PR.

import { createDefaultAttachmentEntityResolver } from "../attachments/attachment-entity-resolver.js";
import { CEP_LOOKUP_PERMISSIONS } from "../registry/geo/cep.permissions.js";
import { normalizeRoutePath } from "./route-modules.js";

export type YardAreaClass = "SEPARA" | "FECHADA" | "DA_ORGANIZACAO" | "ABERTA" | "FORA_DA_TRAVA";

export type YardArea = {
  readonly method: string;
  readonly pattern: string;
  readonly area: string;
  readonly class: YardAreaClass;
  // Bloco que vai separar a área; `null` quando não há o que separar.
  readonly owner: string | null;
  // Permissões que levam à área: basta uma. `*` = qualquer sessão da organização.
  readonly reach: readonly string[];
  readonly reachAlternatives?: readonly (readonly string[])[];
  readonly evidence: string | null;
};

const ANY_SIGNED_IN: readonly string[] = ["*"];

export const UNKNOWN_AREA_CLOSED: YardArea = {
  method: "*", pattern: "**", area: "rota-sem-classe", class: "FECHADA", owner: "quem criou a rota", reach: ANY_SIGNED_IN, evidence: null,
};

function area(shared: Omit<YardArea, "method" | "pattern">, routes: readonly string[]): YardArea[] {
  return routes.map((route) => {
    const [method = "", pattern = ""] = route.split(" ");
    return { method, pattern, ...shared };
  });
}

function attachmentArea(
  verb: "GET" | "POST" | "DELETE",
  pattern: string,
): YardArea {
  const resolver = createDefaultAttachmentEntityResolver();
  const reachAlternatives = resolver.entityTypes().flatMap((type) => {
    const descriptor = resolver.descriptorFor(type);
    if (!descriptor) return [];
    if (verb === "GET") return [[descriptor.permRead, ...(descriptor.additionalReadPermissions ?? [])]];
    const action = verb === "POST" ? descriptor.permCreate : descriptor.permUpdate;
    return [[action, ...(descriptor.additionalWritePermissions ?? [])]];
  });
  return {
    method: verb, pattern, area: "anexos", class: "SEPARA", owner: null,
    reach: [...new Set(reachAlternatives.flat())], reachAlternatives, evidence: "tests/b-seg-anexo-posse-db.test.ts",
  };
}

export const YARD_AREAS: readonly YardArea[] = [
  ...area({
    area: "seguros-por-patio", class: "SEPARA", owner: null,
    reach: ["insurance_policies:read", "insurance_policies:create", "insurance_policies:update", "screen:fleet.insurance"],
    evidence: "tests/d01-frotacert-db.test.ts",
  }, [
    "GET /insurance-policies",
    "POST /insurance-policies",
    "GET /insurance-policies/:insurancePolicyId",
    "PATCH /insurance-policies/:insurancePolicyId",
  ]),
  // As rotas da conta a pagar do seguro pedem também a chave do Financeiro.
  ...area({
    area: "seguros-por-patio", class: "SEPARA", owner: null,
    reach: ["financial_titles:read", "financial_titles:create", "financial_titles:update", "insurance_policies:read", "screen:fleet.insurance"],
    evidence: "tests/d01-frotacert-db.test.ts",
  }, [
    "GET /insurance-policies/:id/payable",
    "POST /insurance-policies/:id/payable",
    "DELETE /insurance-policies/:id/payable",
    "GET /insurance-policies/:id/payable/installments",
    "GET /insurance-policies/payable-review",
    "GET /insurance-policies/:id/payable/installments/preview",
    "POST /insurance-policies/:id/payable/installments",
  ]),

  // O console da plataforma é o único prefixo inteiro: a guarda dele recusa quem é de organização.
  { method: "*", pattern: "/platform/**", area: "plataforma", class: "FORA_DA_TRAVA", owner: null, reach: [], evidence: null },

  { method: "GET", pattern: "/purchase-quotes/shared/:token", area: "cotacao-publica", class: "FORA_DA_TRAVA", owner: null, reach: [], evidence: null },

  // ---- Rotas que chegam em outro PR e já têm classe, para não nascerem trancadas ----
  // A lista mínima de veículos para alocar a OS (F3 deste bloco).
  { method: "GET", pattern: "/work-orders/vehicle-options", area: "viaturas-da-os", class: "DA_ORGANIZACAO",
    owner: "B-DEPLOY-ACESSOS-INICIAIS F3", reach: ["work_orders:create", "work_orders:assign", "field_dispatch:create"], evidence: null },

  { method: "PATCH", pattern: "/users/me/personal-data", area: "dados-pessoais-proprios", class: "DA_ORGANIZACAO",
    owner: null, reach: ANY_SIGNED_IN, evidence: null },

  // A consulta devolve dados públicos do CNPJ, com uso e auditoria registrados na organização.
  { method: "POST", pattern: "/branches/receita-lookup", area: "consulta-cnpj-da-filial", class: "DA_ORGANIZACAO",
    owner: null, reach: ["branches:update"], evidence: null },

  // CA-5: a sessão dá o alcance de pátios; reports:money:read decide apenas se aparecem valores.
  { method: "GET", pattern: "/me/vehicle-margins", area: "margem-de-veiculos", class: "SEPARA",
    owner: null, reach: ANY_SIGNED_IN, evidence: "tests/d15margfix-vehicle-margins-escopo.test.ts" },

  // Sugestão de endereço para o cadastro: o texto digitado vai ao provedor de mapas e volta endereço público; a resposta
  // não traz dado da organização nem de pátio (mesma classe do CEP).
  { method: "GET", pattern: "/geo/address-suggestions", area: "sugestao-de-endereco", class: "DA_ORGANIZACAO",
    owner: null, reach: ["geographic:read"], evidence: null },

  // B-CADASTROS-COMPLETOS F1 (R0) — o registro de critérios de criação é configuração da organização, sem pátio
  // e sem segredo; a mesma lista para qualquer sessão da organização. A linha de yard-areas era da F10e no plano;
  // antecipada aqui porque F1 monta a rota e `b-deploy-trava-area.test.ts` exige a classe de toda rota montada.
  { method: "GET", pattern: "/creation-requirements", area: "criterios-de-criacao", class: "DA_ORGANIZACAO",
    owner: null, reach: ANY_SIGNED_IN, evidence: null },

  // B-LEG-M05-01 F2: toda operação confere o pátio do caminho e a organização no servidor.
  ...area({ area: "repasses-do-patio", class: "SEPARA", owner: null, reach: ["payouts:read"],
    evidence: "tests/leg-m05-01-routes-db.test.ts" }, [
    "GET /payouts/yards/:yardId/recipients",
    "GET /payouts/yards/:yardId/rules",
    "GET /payouts/yards/:yardId/rules/history",
  ]),
  // F3: a conciliação usa o alcance do razão, pelo pátio da cobrança.
  { method: "GET", pattern: "/payouts/reconciliation/:intentId", area: "repasses-da-organizacao", class: "SEPARA", owner: null,
    reach: ["payouts:read", "screen:finance.payouts"],
    reachAlternatives: [["payouts:read", "screen:finance.payouts"]],
    evidence: "tests/leg-m05-03-reconcile-db.test.ts" },
  ...area({ area: "repasses-da-organizacao", class: "SEPARA", owner: null,
    reach: ["payouts:reconcile"], evidence: "tests/leg-m05-03-reconcile-db.test.ts" }, [
    "POST /payouts/charges/:chargeId/refunds",
    "POST /payouts/duplicate-refund-cases/:caseId/confirm",
    "POST /payouts/holds/:holdId/releases",
    "POST /payouts/reconciliation/:intentId",
  ]),
  // B-LEG-M05-10 (F1): lista, somas e detalhe recortam os pátios da pessoa no banco.
  ...area({ area: "repasses-da-organizacao", class: "SEPARA", owner: null,
    reach: ["payouts:read", "screen:finance.payouts"],
    reachAlternatives: [["payouts:read", "screen:finance.payouts"]],
    evidence: "tests/b-leg-m05-10-payout-ledger-db.test.ts" }, [
    "GET /payouts",
    "GET /payouts/summary",
    "GET /payouts/:payoutId",
  ]),
  ...area({ area: "repasses-do-patio", class: "SEPARA", owner: null, reach: ["payouts:manage_rules"],
    evidence: "tests/leg-m05-01-routes-db.test.ts" }, [
    "POST /payouts/yards/:yardId/recipients",
    "POST /payouts/yards/:yardId/recipients/:recipientId/confirm-account",
    "POST /payouts/yards/:yardId/rules",
    "POST /payouts/yards/:yardId/rules/:ruleId/activate",
  ]),
  ...area({ area: "repasses-do-patio", class: "SEPARA", owner: null, reach: ["payouts:read"],
    evidence: "tests/leg-m05-01-routes.test.ts" }, ["GET /payouts/yards/:yardId/tax-profile"]),
  ...area({ area: "repasses-do-patio", class: "SEPARA", owner: null, reach: ["payouts:manage_rules"],
    evidence: "tests/leg-m05-01-routes.test.ts" }, ["POST /payouts/yards/:yardId/tax-profile"]),

  // A busca de CEP devolve dado público, sem escrita e sem dado da organização: quem é restrito a pátio ou filial também
  // cadastra endereço. A rota pede uma das permissões das telas com endereço.
  { method: "GET", pattern: "/geo/cep/:cep", area: "busca-de-cep", class: "DA_ORGANIZACAO",
    owner: null, reach: CEP_LOOKUP_PERMISSIONS, evidence: null },

  // ---- O caixa do pátio e a baixa agrupada (B-J4): cada rota confere o pátio pedido e responde 404 fora do alcance ----
  { method: "POST", pattern: "/financial-title-settlement-batches", area: "baixa-agrupada", class: "SEPARA",
    owner: null, reach: ["financial_entries:create"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  { method: "POST", pattern: "/financial-title-settlement-batches/preview", area: "baixa-agrupada", class: "SEPARA",
    owner: null, reach: ["financial_entries:create"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  { method: "GET", pattern: "/financial-title-settlement-batches", area: "baixa-agrupada", class: "SEPARA",
    owner: null, reach: ["financial_entries:read"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  { method: "GET", pattern: "/financial-title-settlement-batches/:settlementBatchId", area: "baixa-agrupada", class: "SEPARA",
    owner: null, reach: ["financial_entries:read"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  // Os pátios em que a pessoa pode abrir OS: a mesma conta da criação, só id e nome.
  { method: "GET", pattern: "/work-orders/options/yards", area: "patios-da-os", class: "SEPARA",
    owner: null, reach: ["work_orders:create", "service_quotes:approve", "service_quotes:create", "service_quotes:update"], evidence: "tests/b-requisitos-os-patio-opcoes-db.test.ts" },
  // O catálogo de serviços é da organização inteira: a lista da OS não separa por pátio.
  { method: "GET", pattern: "/work-orders/options/services", area: "servicos-da-os", class: "DA_ORGANIZACAO",
    owner: null, reach: ["service_catalog:read", "work_orders:create"], evidence: null },
  { method: "POST", pattern: "/work-orders/field-vehicle/resolve-qr", area: "ordens-de-servico", class: "SEPARA",
    owner: null, reach: ["work_orders:read", "mobile:tow:access"], evidence: "tests/b-patio-etiqueta-qr-field-db.test.ts" },
  // Fotos do pedido da autoridade para o guincheiro: só a OS atribuída a quem lê.
  { method: "GET", pattern: "/work-orders/:workOrderId/authority-removal-photos", area: "ordens-de-servico", class: "SEPARA",
    owner: null, reach: ["work_orders:read", "mobile:tow:access"], evidence: "tests/b-app-autoridade-b2-photo-field-read-db.test.ts" },
  { method: "GET", pattern: "/work-orders/:workOrderId/authority-removal-photos/:photoRef", area: "ordens-de-servico", class: "SEPARA",
    owner: null, reach: ["work_orders:read", "mobile:tow:access"], evidence: "tests/b-app-autoridade-b2-photo-field-read-db.test.ts" },
  // Completar ou trocar o pátio da OS: o atual e o novo são conferidos sob trava; OS sem pátio, só a empresa inteira.
  { method: "PATCH", pattern: "/work-orders/:workOrderId/yard", area: "patios-da-os", class: "SEPARA",
    owner: null, reach: ["work_orders:update"], evidence: "tests/b-os-completar-patio-db.test.ts" },
  // O caixa do pátio (B-J4, PR do caixa): trancado, quem atende o balcão não abriria o caixa nem receberia em dinheiro.
  { method: "GET", pattern: "/financial-cash-sessions/current", area: "caixa-do-patio", class: "SEPARA",
    owner: null, reach: ["financial_entries:read"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  { method: "POST", pattern: "/financial-cash-sessions/open", area: "caixa-do-patio", class: "SEPARA",
    owner: null, reach: ["financial_entries:create"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  { method: "POST", pattern: "/financial-cash-sessions/:cashSessionId/close", area: "caixa-do-patio", class: "SEPARA",
    owner: null, reach: ["financial_entries:update"], evidence: "tests/b-j4-baixa-agrupada-caixa-db.test.ts" },
  // O caixa do balcão (B-FECHA-BALCAO-CAIXA C1a): quem quita abre, vê e fecha só o do pátio dele.
  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement"],
    evidence: "tests/b-fecha-balcao-caixa-db.test.ts",
  }, [
    "GET /yard-cash-sessions",
    "GET /yard-cash-sessions/:cashSessionId",
    "POST /yard-cash-sessions/open",
    "POST /yard-cash-sessions/:cashSessionId/close",
  ]),
  // O movimento do dia e o histórico do caixa (B-PAGINA-DO-CAIXA F1): mesmo recorte de pátio, provado no teste novo.
  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement", "screen:patios.cash"],
    evidence: "tests/b-pagina-do-caixa-db.test.ts",
  }, [
    "GET /yard-cash-sessions/movements",
    "GET /yard-cash-sessions/history",
  ]),
  { method: "POST", pattern: "/yard-cash-sessions/:cashSessionId/review", area: "caixa-do-patio", class: "SEPARA",
    owner: null, reach: ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "charging:reverse_settlement"],
    evidence: "tests/b-pagina-do-caixa-conferencia-db.test.ts" },

  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement", "charging:cash_out"],
    evidence: "tests/b-caixa-entrada-avulsa-db.test.ts",
  }, [
    "POST /yard-cash-sessions/:cashSessionId/cash-ins",
    "POST /yard-cash-sessions/cash-ins/:cashInId/reverse",
  ]),

  // Saídas do caixa: escopo validado pelo serviço na mesma transação. Registrar e estornar pedem uma chave; autorizar,
  // recusar, ver a fila e mexer no limite pedem a outra.
  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement", "charging:cash_out"],
    evidence: "tests/b-caixa-saidas-db.test.ts",
  }, [
    "POST /yard-cash-sessions/:cashSessionId/cash-outs",
    "POST /yard-cash-sessions/cash-outs/:cashOutId/reverse",
  ]),
  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement", "charging:cash_out_approve"],
    evidence: "tests/b-caixa-saidas-db.test.ts",
  }, [
    "GET /yard-cash-sessions/cash-outs/pending",
    "POST /yard-cash-sessions/cash-outs/:cashOutId/approve",
    "POST /yard-cash-sessions/cash-outs/:cashOutId/reject",
    "GET /yard-cash-sessions/cash-out-limit",
    "PATCH /yard-cash-sessions/cash-out-limit",
  ]),

  // Correção, pelo Financeiro, de saída de caixa já fechado: o serviço recusa a saída de pátio fora do alcance.
  ...area({
    area: "caixa-do-patio", class: "SEPARA", owner: null,
    reach: ["financial_entries:reverse"],
    evidence: "tests/b-caixa-saidas-db.test.ts",
  }, [
    "POST /yard-cash-sessions/cash-outs/:cashOutId/finance-reverse",
  ]),

  // Qual vistoria vale para qual veículo (F21): a regra de outro pátio não aparece e responde como a inexistente.
  ...area({
    area: "aplicabilidade-de-vistoria", class: "SEPARA", owner: null,
    reach: ["tenant_checklists:read", "tenant_checklists:create", "tenant_checklists:update"],
    evidence: "tests/b-cadsem-aplicabilidade-rotas-db.test.ts",
  }, [
    "GET /tenant/checklists/applicability",
    "POST /tenant/checklists/applicability",
    "PATCH /tenant/checklists/applicability/:ruleId",
  ]),

  // Títulos e cheques (B-SEG-FINANCEIRO-PATIO, parte A): lista, totais, detalhe e escrita pelo pátio gravado na linha.
  ...area({
    area: "titulos-do-patio", class: "SEPARA", owner: null,
    reach: [
      "financial_titles:read", "financial_titles:create", "financial_titles:update", "financial_titles:delete",
      "financial_receivables:read", "financial_receivables:create", "financial_receivables:update", "financial_receivables:delete",
      "financial_payables:read", "financial_payables:create", "financial_payables:update", "financial_payables:delete",
      "financial_entries:create",
    ],
    evidence: "tests/b-seg-financeiro-patio-db.test.ts",
  }, [
    "DELETE /financial-titles/:financialTitleId",
    "GET /financial-titles",
    "GET /financial-titles/:financialTitleId",
    "GET /financial-titles/:financialTitleId/history",
    "PATCH /financial-titles/:financialTitleId",
    "PATCH /financial-titles/:financialTitleId/status",
    "POST /financial-titles",
    "POST /financial-titles/:financialTitleId/classification",
    "POST /financial-titles/:financialTitleId/pay",
    "POST /financial-titles/installments",
    "POST /financial-titles/installments/preview",
  ]),
  ...area({
    area: "cheques-do-patio", class: "SEPARA", owner: null,
    reach: ["cheques:read", "cheques:create", "cheques:update", "cheques:unlink_title", "financial_entries:create"],
    evidence: "tests/b-seg-financeiro-patio-db.test.ts",
  }, [
    "DELETE /cheques/:chequeId",
    "GET /cheques",
    "GET /cheques/:chequeId",
    "PATCH /cheques/:chequeId",
    "POST /cheques",
    "POST /cheques/:chequeId/bounce",
    "POST /cheques/:chequeId/cancel",
    "POST /cheques/:chequeId/clear",
    "POST /cheques/:chequeId/deposit",
    "POST /cheques/:chequeId/unlink-title",
  ]),

  // B-SEG-FINANCEIRO-CARIMBO (F1) — carimbo do pátio: o dado cobre a organização inteira; só ela decide de que
  // pátio é o dinheiro que já existia. O alcance é cobrado no serviço (403 organization_scope_required).
  ...area({
    area: "carimbo-do-patio", class: "DA_ORGANIZACAO", owner: null,
    reach: ["financial_titles:update", "financial_entries:update"],
    evidence: null,
  }, [
    "GET /financial-yard-stamps/pending",
    "GET /financial-yard-stamps/batches",
    "POST /financial-yard-stamps/batches",
    "GET /financial-yard-stamps/batches/:batchId",
    "POST /financial-yard-stamps/batches/:batchId/exclude",
    "POST /financial-yard-stamps/batches/:batchId/apply",
    "POST /financial-yard-stamps/batches/:batchId/undo",
  ]),

  // ---- FORA DA TRAVA: público, sessão própria e console da plataforma ----
  ...area({
    area: "publico", class: "FORA_DA_TRAVA", owner: null,
    reach: [],
    evidence: null,
  }, [
    "GET /health",
    "GET /health/ready",
    "GET /health/worker",
    "POST /webhooks/billing/:provider",
  ]),
  ...area({
    area: "sessao-propria", class: "FORA_DA_TRAVA", owner: null,
    reach: [],
    evidence: null,
  }, [
    "POST /auth/login",
    "POST /auth/logout",
    "POST /auth/refresh",
    "POST /auth/active-tenant",
    "POST /auth/password",
    "POST /auth/password-recovery/request",
    "POST /auth/password-recovery/complete",
    "POST /auth/invitations/accept",
    "POST /auth/email-change/confirm",
    "POST /auth/mfa/challenge/enroll",
    "POST /auth/mfa/challenge/confirm",
    "POST /auth/mfa/enroll",
    "POST /auth/mfa/confirm",
    "POST /auth/mfa/recovery-codes",
    "POST /auth/mfa/verify",
    "GET /auth/identity-links",
    "POST /auth/identity-links",
    "DELETE /auth/identity-links/:id",
    "GET /me",
    "GET /me/tenants",
    "GET /me/account",
    "GET /me/phone",
    "GET /me/preferences",
    "PATCH /me/preferences",
    "GET /me/photo",
    "POST /me/photo",
    "DELETE /me/photo",
    "GET /me/security",
    "GET /me/sessions",
    "POST /me/sessions/revoke-others",
    "POST /me/sessions/:id/revoke",
    "GET /navigation/menu",
    "GET /mobile/bootstrap",
    "POST /mobile/location-consent",
    "POST /mobile/location-consent/revoke",
  ]),

  // ---- SEPARA: a pessoa entra e vê só o que é dela ----
  ...area({
    area: "pedidos-de-remocao", class: "SEPARA", owner: null,
    reach: ["authority_removals:read", "authority_removals:receive"],
    evidence: "tests/b-triagem-alcance-db.test.ts",
  }, [
    "GET /authority-removals",
    "GET /authority-removals/preferences",
    "PUT /authority-removals/preferences",
    "GET /authority-removals/:callId",
    "GET /authority-removals/:callId/handoff",
    "GET /authority-removals/:callId/options",
    "GET /authority-removals/:callId/photos",
    "GET /authority-removals/:callId/photos/:photoRef",
    "PATCH /authority-removals/:callId/triage",
    "POST /authority-removals/:callId/receive",
    "POST /authority-removals/:callId/merge",
  ]),
  ...area({
    area: "pedidos-de-remocao", class: "SEPARA", owner: null,
    reach: ["work_orders:claim"],
    evidence: "tests/leg-m09-04c-claim-race-db.test.ts",
  }, [
    "GET /authority-removals/claims",
    "POST /authority-removals/:callId/claim",
  ]),
  ...area({
    area: "alcance-e-convite", class: "SEPARA", owner: null,
    reach: ["users.manage"],
    evidence: "tests/b-grv-usuario-alvo-escopo-db.test.ts",
  }, [
    "GET /users/:userId/access-scope",
    "PUT /users/:userId/access-scope",
  ]),
  ...area({
    area: "alcance-e-convite", class: "SEPARA", owner: null,
    reach: ["users.manage"],
    evidence: "tests/b-usuario-convite-email-db.test.ts",
  }, [
    "POST /auth/users/:userId/invite",
  ]),
  // A tela de compras recebe só a lista de escolha (nome e situação), com o mesmo recorte.
  ...area({
    area: "patios", class: "SEPARA", owner: null,
    reach: ["financial_titles:create", "purchase_orders:create", "purchase_quotes:create", "yard:read"],
    evidence: "tests/B-LEG-M11-07-yard-404.test.ts",
  }, [
    "GET /yards",
  ]),
  ...area({
    area: "patios", class: "SEPARA", owner: null,
    reach: ["yard:create", "yard:read", "yard:update"],
    evidence: "tests/B-LEG-M11-07-yard-404.test.ts",
  }, [
    "POST /yards",
    "GET /yards/:yardId",
    "PATCH /yards/:yardId",
    "GET /yards/:yardId/occupancy",
    "GET /yards/:yardId/areas",
    "POST /yards/:yardId/areas",
    "GET /yard-areas/:areaId",
    "PATCH /yard-areas/:areaId",
    "GET /yard-areas/:areaId/spots",
    "POST /yard-areas/:areaId/spots",
    "GET /yard-spots/:spotId",
    "PATCH /yard-spots/:spotId",
  ]),
  // B-CADASTROS-COMPLETOS (F3) — grupo de pátios é dado da empresa (criar/mover grupo é de empresa inteira:
  // régua da filial, decisoes-dono.md:2623); as permissões da rota decidem. Sem pátio na linha. Na leitura o serviço
  // entrega a quem é restrito só os grupos ativos dos pátios que alcança.
  ...area({
    area: "grupos-de-patios", class: "DA_ORGANIZACAO", owner: null,
    reach: ["yard:read", "yard:create", "yard:update"],
    evidence: "tests/b-cad-yard-groups-isolamento-db.test.ts",
  }, [
    "GET /yard-groups",
    "POST /yard-groups",
    "PATCH /yard-groups/:groupId",
  ]),
  ...area({
    area: "painel-do-patio", class: "SEPARA", owner: null,
    reach: ["impound:read", "impound:read_dashboard"],
    evidence: "tests/patios-dashboard-analytics-db.test.ts",
  }, [
    "GET /patios/dashboard/summary",
  ]),
  ...area({
    area: "processos", class: "SEPARA", owner: null,
    reach: [
      "impound:allocate", "impound:create", "impound:hold", "impound:read", "impound:transition",
      "impound:update", "impound:void", "release:approve", "release:process",
    ],
    evidence: "tests/b-fecha-recepcao-ponta-a-ponta.test.ts",
  }, [
    "GET /impound-processes",
    "POST /impound-processes",
    "GET /impound-processes/:processId",
    "PATCH /impound-processes/:processId",
    "GET /impound-processes/exit-aggregates",
    "GET /impound-processes/branch-options",
    "GET /impound-processes/:processId/events",
    "GET /impound-processes/:processId/verify",
    "GET /impound-processes/:processId/issuing-letterhead",
    "POST /impound-processes/:processId/transitions",
    "POST /impound-processes/:processId/exits",
    "POST /impound-processes/:processId/hold",
    "POST /impound-processes/:processId/hold/release",
    "POST /impound-processes/:processId/void",
    "POST /impound-processes/:processId/reentry",
    "POST /impound-processes/:processId/judicial-exit",
    "GET /impound-processes/:processId/legal-restrictions",
    "POST /impound-processes/:processId/legal-restrictions",
    "PATCH /impound-processes/:processId/legal-restrictions/:restrictionId",
    "PATCH /impound-processes/:processId/operational-profile",
    "POST /impound-processes/:processId/spot",
    "DELETE /impound-processes/:processId/spot",
    "POST /impound-processes/:processId/spot/move",
    "GET /impound-processes/yard-transfers",
    "GET /impound-processes/:processId/yard-transfer-options",
    "POST /impound-processes/:processId/yard-transfers/:transferId/receive",
    "POST /impound-processes/:processId/yard-transfers/:transferId/cancel",
  ]),
  { method: "GET", pattern: "/impound-processes/spot-options", area: "processos", class: "SEPARA",
    owner: null, reach: ["impound:allocate"], evidence: "tests/b-fecha-recepcao-acesso.test.ts" },
  { method: "GET", pattern: "/impound-processes/:processId/reception-documents", area: "processos", class: "SEPARA",
    owner: null, reach: ["impound:read"], evidence: "tests/b-app-ponta-f6-documentos-recepcao-db.test.ts" },
  { method: "POST", pattern: "/impound-processes/:processId/reception-documents/confirm", area: "processos", class: "SEPARA",
    owner: null, reach: ["impound:receive"], evidence: "tests/b-app-ponta-f6-documentos-recepcao-db.test.ts" },
  { method: "POST", pattern: "/impound-processes/:processId/reception-pending", area: "processos", class: "SEPARA",
    owner: null, reach: ["impound:receive"], evidence: "tests/b-app-ponta-f7-receber-travas-db.test.ts" },
  ...area({
    area: "processos", class: "SEPARA", owner: null,
    reach: ["impound:update"],
    evidence: "tests/b-leg-m10-03-service-order-link-db.test.ts",
  }, [
    "PUT /impound-processes/:processId/service-order-link",
    "GET /impound-processes/:processId/service-order-link/options",
  ]),
  ...area({
    area: "entrada", class: "SEPARA", owner: null,
    reach: ["charging:read", "impound:create", "impound:read"],
    evidence: "tests/b-fecha-recepcao-acesso-db.test.ts",
  }, [
    "GET /impound-processes/entry-options",
    "GET /impound-processes/entry-charge-suggestion",
    "GET /impound-processes/entry-charge-preview",
  ]),
  ...area({
    area: "vistoria-do-processo", class: "SEPARA", owner: null,
    reach: [
      "impound:inspect", "impound:read", "impound:record_entry_inspection", "screen:patios:processo:fotos",
      "screen:patios:processo:fotos:invalidar",
    ],
    evidence: "tests/b-fecha-recepcao-ponta-a-ponta.test.ts",
  }, [
    "GET /impound-processes/:processId/inspection",
    "GET /impound-processes/:processId/inspection/suggestion",
    "PUT /impound-processes/:processId/inspection",
    "GET /impound-processes/:processId/inspection/versions",
    "POST /impound-processes/:processId/inspection/versions",
    "POST /impound-processes/:processId/inspection/photos",
    "POST /impound-processes/:processId/inspection/complete",
    "GET /impound-processes/:processId/inspection/photos/history",
    "GET /impound-processes/:processId/inspection/photos/:photoId/download",
    "POST /impound-processes/:processId/inspection/photos/:photoId/invalidate",
    "GET /impound-inspection-review",
  ]),
  ...area({
    area: "vistoria-do-processo", class: "SEPARA", owner: null,
    reach: ["checklist_runs:read", "impound:read", "impound:update", "impound:yard_checklist_create", "impound:yard_exit_checklist_execute"],
    evidence: "tests/b-leg-m02-03-yard-mobile-db.test.ts",
  }, [
    "GET /impound-processes/:processId/checklist-runs",
    "POST /impound-processes/:processId/checklist-runs",
    "POST /impound-processes/:processId/yard-exit-checklist",
    "POST /impound-processes/:processId/link-checklist-run",
    "GET /impound-processes/:processId/yard-checklist-comparison",
    "GET /mobile/yard-processes",
    "GET /mobile/yard-checklists/:processId/available",
  ]),
  ...area({
    area: "frota-do-patio-no-app", class: "SEPARA", owner: null,
    reach: ["impound:read", "impound:receive"],
    reachAlternatives: [["impound:read", "impound:receive"]],
    evidence: "tests/d01-patfrota-db.test.ts",
  }, [
    "GET /mobile/yard-fleet",
  ]),
  ...area({
    area: "navegacao-do-guincheiro", class: "SEPARA", owner: null,
    reach: ["mobile:tow:access", "work_orders:update"],
    reachAlternatives: [["mobile:tow:access", "work_orders:update"]],
    evidence: "tests/d01-navsrv-http.test.ts",
  }, [
    "POST /mobile/work-orders/:workOrderId/navigation-route",
  ]),
  ...area({
    area: "historico-de-custodia", class: "SEPARA", owner: null,
    reach: ["impound:read"],
    evidence: "tests/b-seg-recorte-f07c-custody-db.test.ts",
  }, [
    "GET /impound-processes/:processId/custody-history",
  ]),
  ...area({
    area: "documentos-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:notify", "impound:read", "release:process", "screen:patios:termos:imprimir", "impound:inspect"],
    evidence: "tests/b-seg-recorte-f06-children-db.test.ts",
  }, [
    "GET /impound-processes/:processId/documents",
    "POST /impound-processes/:processId/documents",
    "GET /impound-processes/:processId/documents/:documentId",
    "GET /impound-processes/:processId/documents/:documentId/versions",
    "GET /impound-processes/:processId/documents/:documentId/versions/:version",
    "POST /impound-processes/:processId/documents/:documentId/versions",
    "GET /impound-processes/:processId/qr-label",
    "GET /impound-qr/:code",
    "GET /impound-processes/:processId/received-documents",
    "POST /impound-processes/:processId/received-documents",
    "POST /impound-processes/:processId/received-documents/:documentId/void",
  ]),
  ...area({
    area: "documentos-do-processo", class: "SEPARA", owner: null,
    reach: ["release:process", "screen:patios:termos:imprimir", "impound:inspect"],
    evidence: "tests/b-seg-recorte-f06-children-db.test.ts",
  }, [
    "POST /impound-processes/:processId/documents/:documentType/issue-and-print",
  ]),
  ...area({
    area: "pessoas-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:read", "impound:update", "release:process"],
    evidence: "tests/b-seg-recorte-f04b-parties-db.test.ts",
  }, [
    "GET /impound-processes/:processId/parties",
    "POST /impound-processes/:processId/parties",
    "GET /impound-processes/:processId/parties/insights",
    "POST /impound-processes/:processId/parties/:roleId/end",
    "GET /impound-processes/:processId/exit-documents/prints",
    "GET /impound-processes/:processId/exit-documents/:documentType",
    "POST /impound-processes/:processId/exit-documents/:documentType/prints",
  ]),
  ...area({
    area: "consulta-externa-do-processo", class: "SEPARA", owner: null,
    reach: ["parties:external_lookup"],
    evidence: "tests/external-lookup-reads-db.test.ts",
  }, [
    "POST /impound-processes/:processId/external-owner-lookup",
    "GET /impound-processes/:processId/external-owner-lookups",
    "POST /impound-processes/:processId/external-vehicle-lookup",
  ]),
  ...area({
    area: "consulta-externa-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:read"],
    evidence: "tests/external-vehicle-lookup-db.test.ts",
  }, [
    "GET /impound-processes/:processId/external-vehicle-lookups",
  ]),
  ...area({
    area: "cobranca-e-quitacao", class: "SEPARA", owner: null,
    reach: [
      "charging:create", "charging:entry_items", "charging:read", "charging:reverse_settlement", "charging:settle", "impound:read",
      "screen:financial_receipt_detail",
      "screen:impound_charges", "screen:impound_settlement",
    ],
    evidence: "tests/charging-yard-scope-db.test.ts",
  }, [
    "GET /impound-processes/:processId/charges",
    "POST /impound-processes/:processId/charges",
    "GET /impound-processes/:processId/charges/statement",
    "GET /impound-processes/:processId/charges/settlement-preview",
    "POST /impound-processes/:processId/charges/removal",
    "POST /impound-processes/:processId/charges/settle",
    "GET /impound-processes/:processId/charge-comments",
    "POST /impound-processes/:processId/charge-comments",
    "GET /impound-processes/:processId/entry-charge-options",
    "GET /impound-processes/:processId/entry-charges",
    "POST /impound-processes/:processId/entry-charges",
    "GET /impound-processes/:processId/settlement-receipts",
    "GET /impound-processes/:processId/settlement-receipt/:id",
    "GET /impound-processes/:processId/settlement-receipt/:id/logo",
    "POST /impound-processes/:processId/settlement-receipt/:id/reverse",
    "GET /impound-processes/:processId/settlement-receipt/:id/reverse/spots",
  ]),
  // A Visão da organização (B-USERS-CONCESSAO-PAINEL): só dá ou tira de quem está no alcance de quem age.
  ...area({
    area: "visao-da-organizacao", class: "SEPARA", owner: null,
    reach: ["users:grant_organization_view"],
    evidence: "tests/users-concessao-visao-db.test.ts",
  }, [
    "PUT /users/:userId/organization-view",
    "DELETE /users/:userId/organization-view",
  ]),
  ...area({
    area: "vistoria-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:record_entry_inspection"],
    evidence: "tests/leilao-vistoria-antiga-db.test.ts",
  }, [
    "POST /impound-processes/:processId/legacy-inspection-confirmation",
  ]),
  ...area({
    area: "vistoria-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:read"],
    evidence: "tests/leilao-vistoria-antiga-db.test.ts",
  }, [
    "GET /impound-processes/:processId/legacy-inspection-confirmation",
  ]),
  // As fotos do sistema antigo no processo (B-LEILAO-ENVIO-E-RETORNO FA1): o recorte é o do processo.
  ...area({
    area: "fotos-antigas-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:read"],
    evidence: "tests/leg-fotos-antigo-processo-db.test.ts",
  }, [
    "GET /impound-processes/:processId/legacy-photos",
    "GET /impound-processes/:processId/legacy-photos/:photoId/file",
  ]),
  ...area({
    area: "cobranca-e-quitacao", class: "SEPARA", owner: null,
    reach: ["charging:online_payment", "impound_payments:read", "screen:impound_online_payment"],
    evidence: "tests/b-seg-recorte-f01-payments-db.test.ts",
  }, [
    "GET /impound-processes/:processId/online-payment",
    "POST /impound-processes/:processId/online-payment",
    "POST /impound-processes/:processId/online-payment/reissue",
    "GET /impound-processes/:processId/online-payments",
  ]),
  ...area({
    area: "cobranca-e-quitacao", class: "SEPARA", owner: null,
    reach: ["impound_payments:requery", "screen:impound_online_payment"],
    evidence: "tests/b-leg-m03-06c-requery-db.test.ts",
  }, [
    "POST /impound-processes/:processId/online-payment/requery",
  ]),
  ...area({
    area: "cobranca-e-quitacao", class: "SEPARA", owner: null,
    reach: ["impound_payments:read", "screen:impound_online_payment"],
    evidence: "tests/n9-onlretido-db.test.ts",
  }, [
    "GET /impound-payments/held",
  ]),
  ...area({
    area: "cobranca-e-quitacao", class: "SEPARA", owner: null,
    reach: ["charging:settle", "screen:impound_settlement"],
    evidence: "tests/n9-onlretido-db.test.ts",
  }, [
    "POST /impound-processes/:id/online-payments/:intentId/apply-held",
  ]),
  ...area({
    area: "liberacao", class: "SEPARA", owner: null,
    reach: ["impound:read", "impound:transition", "release:approve", "release:process", "release:revert"],
    evidence: "tests/b-grv-tela-operacao-db.test.ts",
  }, [
    "GET /impound-processes/:processId/release",
    "GET /impound-processes/:processId/release/term",
    "GET /impound-processes/:processId/release/carrier-check",
    "POST /impound-processes/:processId/release/start",
    "POST /impound-processes/:processId/release/recipient",
    "POST /impound-processes/:processId/release/transport",
    "POST /impound-processes/:processId/release/checks",
    "POST /impound-processes/:processId/release/approve",
    "POST /impound-processes/:processId/release/approve/undo",
    "POST /impound-processes/:processId/release/revert",
    "POST /impound-processes/:processId/release/consume",
    "POST /impound-processes/:processId/release/for-repair/start",
    "POST /impound-processes/:processId/release/for-repair/return",
  ]),
  ...area({
    area: "liberacao", class: "SEPARA", owner: null,
    reach: ["charging:settle", "impound:read", "release:process"],
    evidence: "tests/b-leg-m03-conferencia-registro-db.test.ts",
  }, [
    "GET /impound-processes/:processId/release/legacy-billed-period",
    "POST /impound-processes/:processId/release/legacy-billed-period",
    "GET /impound-processes/:processId/release/legacy-billed-period/review",
    "GET /impound-processes/legacy-billed-periods/queue",
  ]),
  // F4: o lote confere ambos os grants e revalida o alcance em cada item.
  { method: "POST", pattern: "/impound-processes/legacy-billed-periods/batch", area: "liberacao", class: "SEPARA", owner: null,
    reach: ["charging:settle", "release:process"],
    reachAlternatives: [["charging:settle", "release:process"]],
    evidence: "tests/b-leg-m03-conferencia-lote-db.test.ts" },
  ...area({
    area: "notificacoes-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:notify", "impound:read"],
    evidence: "tests/b-seg-recorte-f07a-notifications-db.test.ts",
  }, [
    "GET /impound-notifications",
    "GET /impound-notifications/to-notify",
    "GET /impound-processes/:processId/notifications",
    "POST /impound-processes/:processId/notifications/:notificationId/waive",
  ]),
  ...area({
    area: "notificacoes-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:notify"],
    evidence: "tests/b-leg-m05-06-register-performed-db.test.ts",
  }, [
    "POST /impound-processes/:processId/notifications/register-performed",
  ]),
  ...area({
    area: "notificacoes-do-processo", class: "SEPARA", owner: null,
    reach: ["impound:notify", "impound:read"],
    evidence: "tests/b-leg-m08-05-recorte-patio-db.test.ts",
  }, [
    "POST /impound-processes/:processId/notifications/:notificationId/issue",
    "POST /impound-processes/:processId/notifications/:notificationId/letter",
    "GET /impound-processes/:processId/notifications/:notificationId/dispatches",
    "POST /impound-processes/:processId/notifications/:notificationId/dispatches",
    "POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return",
    "POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void",
  ]),
  ...area({
    area: "apresentacoes", class: "SEPARA", owner: null,
    reach: ["presentation:manage", "presentation:read"],
    evidence: "tests/b-deploy-trava-area-db.test.ts",
  }, [
    "GET /impound-presentations",
    "GET /impound-processes/:processId/presentations/:presentationId",
    "GET /impound-processes/:processId/presentations/:presentationId/history",
    "PATCH /impound-processes/:processId/presentations/:presentationId",
    "POST /impound-processes/:processId/presentations/:presentationId/complete",
    "POST /impound-processes/:processId/presentations/:presentationId/corrections",
    "POST /impound-processes/:processId/presentations/:presentationId/notify",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:manage", "impound:transition"],
    evidence: "tests/b-seg-recorte-f04a-auction-db.test.ts",
  }, [
    "POST /impound-processes/:processId/auction/eligibility",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:pickup", "auction:pickup_authorization_revoke", "impound:read", "impound:transition"],
    evidence: "tests/b-leg-m06-05-auction-pickup-atomic-db.test.ts",
  }, [
    "GET /impound-processes/:processId/auction",
    "POST /impound-processes/:processId/auction/pickup",
    "POST /impound-processes/:processId/auction/pickup-authorization",
    "POST /impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:manage", "auction:record_result", "impound:read", "impound:transition"],
    evidence: "tests/b-leg-m06-01c-p-auction-scope-db.test.ts",
  }, [
    "GET /impound-processes/auction-funnel",
    "POST /auction-events/:eventId/publish",
    "POST /auction-events/:eventId/results",
    "POST /auction-events/:eventId/result-import",
    "GET /auction-events/:eventId/result-imports",
    "GET /auction-events/:eventId/result-differences",
    "POST /auction-events/:eventId/result-differences",
    "POST /auction-events/:eventId/result-differences/decide",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["impound:read", "screen:patios.auctions"],
    evidence: "tests/b-leg-m06-06-pickup-report-db.test.ts",
  }, [
    "GET /auction-pickups",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["impound:read", "screen:patios.auctions", "auction:pickup_report_export"],
    evidence: "tests/b-leg-m06-06-pickup-export-jobs-db.test.ts",
  }, [
    "GET /auction-pickups/export",
    "GET /auction-pickups/exports/:exportJobId",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:send_lot", "impound:read"],
    evidence: "tests/auction-lot-dispatch-db.test.ts",
  }, [
    "GET /auction-events/:eventId/lot-dispatches",
    "POST /auction-events/:eventId/lot-dispatches",
    "POST /auction-events/:eventId/lot-dispatches/:dispatchId/send",
    "POST /auction-events/:eventId/lot-dispatches/:dispatchId/resend",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:send_lot", "impound:read"],
    evidence: "tests/auction-return-db.test.ts",
  }, [
    "GET /auction-events/:eventId/lots/:lotId/sent-outside",
    "POST /auction-events/:eventId/lots/:lotId/sent-outside",
  ]),
  ...area({
    area: "leilao-ja-separado", class: "SEPARA", owner: null,
    reach: ["auction:record_return", "impound:read", "impound:transition"],
    evidence: "tests/auction-return-db.test.ts",
  }, [
    "GET /auction-events/:eventId/return",
    "POST /auction-events/:eventId/return/entries",
    "POST /auction-events/:eventId/return/entries/:entryId/confirm",
    "POST /auction-events/:eventId/return/entries/:entryId/send-back",
  ]),
  ...area({
    area: "tabelas-de-preco", class: "SEPARA", owner: null,
    reach: ["price_tables:create", "price_tables:read", "price_tables:update"],
    evidence: "tests/b-seg-recorte-f02-price-tables-db.test.ts",
  }, [
    "GET /price-tables",
    "POST /price-tables",
    "GET /price-tables/:priceTableId",
    "PATCH /price-tables/:priceTableId",
  ]),
  ...area({
    area: "tabelas-de-preco", class: "SEPARA", owner: null,
    reach: ["price_tables:create", "price_tables:read", "price_tables:update"],
    evidence: "tests/b-seg-rotas-planilha-patio-db.test.ts",
  }, [
    "GET /price-tables/yard-sheets",
    "POST /price-tables/yard-sheets",
    "GET /price-tables/yard-sheets/:sheetId",
    "GET /price-tables/yard-sheets/:sheetId/items",
    "POST /price-tables/yard-sheets/:sheetId/items",
    "PATCH /price-tables/yard-sheet-items/:itemId",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: [
      "fiscal_documents:archive_rejected", "fiscal_documents:cancel", "fiscal_documents:issue",
      "fiscal_documents:read", "fiscal_documents:refresh", "screen:finance.fiscalDocuments",
      "screen:patios:processo:nfse",
    ],
    evidence: "tests/b-nfse-tela-f5-db.test.ts",
  }, [
    "GET /impound-processes/:processId/charges/:chargeId/nfse",
    "POST /impound-processes/:processId/charges/:chargeId/nfse",
    "GET /impound-processes/:processId/charges/:chargeId/nfse/pdf",
    "GET /impound-processes/:processId/fiscal-documents",
    "GET /fiscal/process-summaries",
    "GET /impound-nfse/summary",
    "GET /fiscal/documents",
    "GET /fiscal/documents/:documentId",
    "POST /fiscal/documents/:documentId/refresh",
    "POST /fiscal/documents/:documentId/cancel",
    "POST /fiscal/documents/:documentId/archive",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read", "screen:finance.fiscalDocuments"],
    evidence: "tests/b-leg-m07-07-fiscal-routes-db.test.ts",
  }, [
    "GET /fiscal/documents/daily-summary",
    "GET /fiscal/documents/:id/print",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read", "reports:read", "reports:money:read", "reports:export", "screen:finance.fiscalDocuments"],
    evidence: "tests/b-leg-m07-07-fiscal-routes-db.test.ts",
  }, [
    "GET /fiscal/documents/report",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read", "screen:patios:processo:nfse"],
    evidence: "tests/b-leg-m07-02c0-nfse-read-db.test.ts",
  }, [
    "GET /impound-processes/:processId/nfse",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read"],
    evidence: "tests/b-leg-m07-03-cte-db.test.ts",
  }, [
    "GET /impound-processes/:processId/cte",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:issue", "screen:patios:processo:cte"],
    evidence: "tests/b-leg-m07-03-cte-route-source-db.test.ts",
  }, [
    "POST /impound-processes/:processId/cte",
    "GET /impound-processes/:processId/cte/transport-confirmation",
    "PUT /impound-processes/:processId/cte/transport-confirmation",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"],
    evidence: "tests/n9-notamao2-db.test.ts",
  }, [
    "GET /impound-processes/:processId/manual-fiscal-documents",
    "POST /impound-processes/:processId/manual-fiscal-documents",
    "POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"],
    evidence: "tests/n9-notamao3-db.test.ts",
  }, [
    "POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    "GET /impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    "GET /impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId",
  ]),
  ...area({
    area: "notas-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_documents:issue", "screen:patios:processo:nfse"],
    evidence: "tests/n9-f19-emissao-db.test.ts",
  }, [
    "GET /impound-processes/:processId/charges/:chargeId/nfse/eligibility",
  ]),
  ...area({
    area: "regras-fiscais", class: "DA_ORGANIZACAO", owner: null,
    reach: ["fiscal_config:manage"], evidence: null,
  }, [
    "POST /fiscal/cte-sequences",
  ]),
  ...area({
    area: "regras-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_config:manage", "fiscal_documents:read"],
    evidence: "tests/b-seg-rotas-fiscal-config-patio-db.test.ts",
  }, [
    "GET /fiscal/configuration",
    "POST /fiscal/issuer-settings",
    "POST /fiscal/tax-rules",
  ]),
  ...area({
    area: "regras-fiscais", class: "SEPARA", owner: null,
    reach: ["fiscal_config:manage"],
    evidence: "tests/n9-f19-vinculo-db.test.ts",
  }, [
    "GET /fiscal/yards/:yardId/charge-service-links",
    "PUT /fiscal/yards/:yardId/charge-service-links",
    "PUT /fiscal/service-classifications/:classificationId/municipal-evidence",
    "POST /fiscal/service-classifications/:classificationId/activate",
  ]),
  ...area({
    area: "compras", class: "SEPARA", owner: null,
    reach: ["purchase_orders:receive", "screen:fleet.purchase-orders"],
    evidence: "tests/b-frota-compras-db.test.ts",
  }, [
    "POST /purchase-orders/:purchaseOrderId/receive",
  ]),
  ...area({
    area: "compras", class: "SEPARA", owner: null,
    reach: [
      "purchase_orders:approve", "purchase_orders:create", "purchase_orders:read", "purchase_orders:update",
      "purchase_quotes:approve", "purchase_quotes:create", "purchase_quotes:read", "purchase_quotes:share",
      "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes",
    ],
    evidence: "tests/b-frota-compras-db.test.ts",
  }, [
    "GET /purchase-orders",
    "POST /purchase-orders",
    "GET /purchase-orders/:purchaseOrderId",
    "PATCH /purchase-orders/:purchaseOrderId",
    "POST /purchase-orders/:purchaseOrderId/approve",
    "POST /purchase-orders/:purchaseOrderId/reject",
    "GET /purchase-quotes",
    "POST /purchase-quotes",
    "GET /purchase-quotes/:quoteId",
    "PATCH /purchase-quotes/:quoteId",
    "POST /purchase-quotes/:quoteId/approve",
    "POST /purchase-quotes/:quoteId/reject",
    "POST /purchase-quotes/:quoteId/share",
    "POST /purchase-quotes/:quoteId/share/revoke",
  ]),
  // A tela de compras recebe só a lista de escolha (nome e situação).
  ...area({
    area: "prestadores", class: "SEPARA", owner: null,
    reach: ["financial_titles:create", "purchase_orders:create", "purchase_quotes:create", "suppliers:read"],
    evidence: "tests/leg-m09-03-supplier-access-db.test.ts",
  }, [
    "GET /suppliers",
  ]),
  ...area({
    area: "prestadores", class: "SEPARA", owner: null,
    reach: ["suppliers:create", "suppliers:read", "suppliers:update"],
    evidence: "tests/leg-m09-03-supplier-access-db.test.ts",
  }, [
    "POST /suppliers",
    "GET /suppliers/:supplierId",
    "PATCH /suppliers/:supplierId",
  ]),
  ...area({
    area: "equipes", class: "SEPARA", owner: null,
    reach: ["teams:create", "teams:read", "teams:update"],
    evidence: "tests/b-deploy-trava-area-db.test.ts",
  }, [
    "GET /teams",
    "POST /teams",
    "GET /teams/:teamId",
    "PATCH /teams/:teamId",
    "POST /teams/:teamId/members",
    "DELETE /teams/:teamId/members/:userId",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:export", "reports:read", "reports:yard_in_out", "reports:yard_removals"],
    evidence: "tests/b-leg-m13-02-process-movements-db.test.ts",
  }, [
    "GET /reports/process-movements",
    "GET /reports/process-movements/export",
    "GET /reports/process-movements/exports/:exportJobId",
    "GET /reports/removals",
    "GET /reports/removals/export",
    "GET /reports/removals/exports/:exportJobId",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["impound:read", "reports:export", "reports:read"],
    evidence: "tests/b-leg-m10-05f-release-queue-export.test.ts",
  }, [
    "GET /reports/release-queue/export",
    "GET /reports/release-queue/exports/:exportJobId",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:money:read", "reports:read"],
    evidence: "tests/b-leg-m13-03-stock.test.ts",
  }, [
    "GET /reports/stock",
  ]),
  // Projeção de caixa (B-LEG-M04-06): soma só os pátios e as contas que a pessoa alcança. O detalhe
  // (/items) tem o mesmo recorte e as mesmas duas chaves da série.
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:money:read", "reports:read"],
    evidence: "tests/b-leg-m04-06-cash-flow-projection.test.ts",
  }, [
    "GET /reports/cash-flow-projection",
    "GET /reports/cash-flow-projection/items",
  ]),
  // Resultado do mês (B-LEG-M13-07): mesmas duas chaves e o alcance da pessoa; sem fonte aprovada responde 503.
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:money:read", "reports:read"],
    evidence: "tests/b-leg-m13-07-result-route.test.ts",
  }, [
    "GET /reports/financial-result",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:export", "reports:money:read", "reports:read"],
    evidence: "tests/b-leg-m13-04-billing-db.test.ts",
  }, [
    "GET /reports/billing",
    "GET /reports/billing/export",
    "GET /reports/billing/exports/:exportJobId",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:money:read", "reports:read"],
    evidence: "tests/leg-m13-05-monthly-console-permissions-db.test.ts",
  }, [
    "GET /reports/monthly-authority-information",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:export", "reports:money:read", "reports:read"],
    evidence: "tests/leg-m13-05-monthly-authority.test.ts",
  }, [
    "GET /reports/monthly-authority-information/export",
    "GET /reports/monthly-authority-information/exports/:exportJobId",
  ]),
  // Recebimentos por destinatário (B-LEG-M13-05c): só as partes dos pátios que a pessoa alcança.
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:money:read", "reports:read"],
    evidence: "tests/leg-m13-05-payment-receipts-db.test.ts",
  }, [
    "GET /reports/payment-receipts",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["reports:export", "reports:money:read", "reports:read"],
    evidence: "tests/leg-m13-05-payment-receipts.test.ts",
  }, [
    "GET /reports/payment-receipts/export",
    "GET /reports/payment-receipts/exports/:exportJobId",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["impound:notice_edict", "reports:export", "reports:read"],
    evidence: "tests/leg-m13-05-edicts-db.test.ts",
  }, [
    "GET /reports/notification-edicts",
    "GET /reports/notification-edicts/print",
  ]),
  ...area({
    area: "relatorios-do-patio", class: "SEPARA", owner: null,
    reach: ["impound:notice_edict"],
    evidence: "tests/b-deploy-trava-area-db.test.ts",
  }, [
    "GET /reports/notification-edicts/monthly",
    "GET /reports/notification-edicts/monthly/pdf",
  ]),
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["legacy_archive:export", "legacy_archive:read"],
    evidence: "tests/leg-m11-08-archive-db.test.ts",
  }, [
    "GET /legacy-archive/export",
    "GET /legacy-archive/records",
    "GET /legacy-archive/records/:recordId",
    "GET /legacy-archive/summary",
    "POST /approvals/legacy-archive-exports",
  ]),
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["legacy_archive:read", "legacy_archive:read_media"],
    evidence: "tests/b-leg-m02-15c-fontes-acervo.test.ts",
  }, [
    "GET /legacy-archive/records/:recordId/attachments",
    "GET /legacy-archive/records/:recordId/attachments/:attachmentId/file",
  ]),
  // O acervo de repasses exige as três permissões e recorta antes de contar, paginar ou mostrar o detalhe.
  ...area({ area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"],
    reachAlternatives: [["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"]],
    evidence: "tests/b-leg-m05-04-payout-history-db.test.ts" }, [
    "GET /legacy-archive/payouts",
    "GET /legacy-archive/payouts/:groupId",
  ]),
  // B-LEG-M02-15b-fix (PR-2) — 13ª rota: contadores por origem. Recorta de fato por pátio (where no serviço),
  // então nasce SEPARA; o portão real (`read` + `read_yard`) continua no requirePermission da rota.
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["impound:read", "legacy_archive:read", "legacy_archive:read_yard"],
    evidence: "tests/b-leg-m02-15c-process-inspections-db.test.ts",
  }, [
    "GET /legacy-archive/processes/:processId/inspections",
  ]),
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["impound:read", "legacy_archive:read", "legacy_archive:read_media", "legacy_archive:read_yard"],
    evidence: "tests/b-leg-m02-15c-process-media-db.test.ts",
  }, [
    "GET /legacy-archive/processes/:processId/media",
    "GET /legacy-archive/processes/:processId/media/:attachmentId/file",
  ]),
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["legacy_archive:read", "legacy_archive:read_yard"],
    evidence: "tests/b-leg-m02-15b-fix-counters-route-db.test.ts",
  }, [
    "GET /legacy-archive/media-counters",
  ]),
  ...area({
    area: "acervo-antigo", class: "SEPARA", owner: null,
    reach: ["impound:create", "legacy_archive:promote", "legacy_archive:read"],
    evidence: "tests/legacy-archive-promotion.test.ts",
  }, [
    "POST /legacy-archive/records/:recordId/promotions",
    "POST /approvals/legacy-archive-promotions",
  ]),

  // ---- FECHADA: ainda não separa por pátio; só a empresa inteira entra, até o bloco dono entregar ----
  // 08g: os dois atos de regularização são reservados ao administrador com alcance da organização inteira.
  ...area({ area: "regularizacao-de-venda-importada", class: "FECHADA", owner: "B-LEG-M06-08 08g",
    reach: ["impound:read"], evidence: null }, [
    "POST /impound-processes/:processId/legacy-sale-regularization/request",
    "POST /impound-processes/:processId/legacy-sale-regularization/approve",
  ]),
  ...area({
    area: "leilao-por-processo", class: "FECHADA", owner: "B-SEG-RECORTE-PATIO F04a",
    reach: [
      "auction:appraise", "auction:manage", "auction:reclaim", "auction:record_result", "impound:read",
      "impound:transition",
    ],
    evidence: null,
  }, [
    "POST /impound-processes/:processId/auction/edicts",
    "POST /impound-processes/:processId/auction/reclassify-scrap",
    "POST /impound-processes/:processId/auction/reclassify-unrecoverable",
    "POST /impound-processes/:processId/auction/attempts",
    "POST /impound-processes/:processId/auction/appraisal",
    "POST /impound-processes/:processId/auction/prep",
    "POST /impound-processes/:processId/auction/lot",
    "POST /impound-processes/:processId/auction/sale",
    "POST /impound-processes/:processId/auction/close",
    "POST /impound-processes/:processId/auction/default",
    "POST /impound-processes/:processId/auction/reclaim",
    "POST /impound-processes/:processId/auction/deserted",
    "POST /impound-processes/:processId/auction/relot",
    "POST /impound-processes/:processId/auction/withdraw-settled",
    "GET /impound-processes/:processId/auction/settlement",
    "POST /impound-processes/:processId/auction/settlement",
    "POST /impound-processes/:processId/auction/settlement/claim-balance",
    "POST /impound-processes/:processId/auction/settlement/revert-funset",
  ]),
  ...area({
    area: "evento-de-leilao", class: "FECHADA", owner: "B-SEG-RECORTE-PATIO F05",
    reach: ["auction:manage", "impound:read"],
    evidence: null,
  }, [
    "POST /auction-events",
    "PATCH /auction-events/:eventId",
    "POST /auction-events/:eventId/cancel",
  ]),
  // Rotas do pós-venda do leilão. Recortam pelo pátio de quem pede, na leitura e na escrita: o que é de outro pátio
  // recebe a resposta do que não existe. Evento e arquivo com veículos de vários pátios mostram só a parte de quem pede.
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["charging:read", "charging:settle", "impound:read"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "GET /impound-processes/:processId/auction/accounting",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["charging:read", "charging:settle", "impound:read", "impound:transition"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "POST /impound-processes/:processId/auction/accounting",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["auction:record_result", "impound:transition"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "POST /impound-processes/:processId/auction/winner",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["impound:notify", "impound:read"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "POST /auction-receipt-imports",
    "GET /auction-receipt-imports",
    "GET /auction-receipt-imports/:importId",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["auction:record_result", "impound:read", "impound:transition"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "POST /auction-events/:eventId/payments/confirm",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["impound:read"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "GET /auction-events/:eventId/lot-notices",
  ]),
  ...area({
    area: "pos-venda-por-alcance", class: "SEPARA", owner: null,
    reach: ["auction:send_lot", "impound:read"], evidence: "tests/ag-leilao-pos-venda-patio-db.test.ts",
  }, [
    "POST /auction-events/:eventId/lot-notices/:noticeId/retry",
  ]),
  ...area({
    area: "eventos-de-leilao-por-alcance", class: "SEPARA", owner: null,
    reach: ["auction:manage", "impound:read"],
    evidence: "tests/n9-leilao-um-patio-db.test.ts",
  }, [
    "GET /auction-events",
    "GET /auction-events/summary",
    "GET /auction-events/writable-branches",
    "GET /auction-events/:eventId",
    "GET /auction-events/:eventId/lots",
    "GET /auction-events/:eventId/eligible",
    "POST /auction-events/:eventId/lots",
    "POST /auction-events/:eventId/lots/preview",
  ]),
  ...area({
    area: "retirada-de-lote-por-alcance", class: "SEPARA", owner: null,
    reach: ["auction:manage", "impound:transition"],
    evidence: "tests/n9-leilao-um-patio-db.test.ts",
  }, [
    "POST /auction-events/:eventId/lots/:lotId/withdraw",
  ]),
  ...area({
    area: "patios-do-lancamento", class: "SEPARA", owner: null,
    reach: ["financial_entries:create"],
    evidence: "tests/b-seg-financeiro-patio-db.test.ts",
  }, [
    "GET /financial-accounts/:financialAccountId/posting-yards",
  ]),
  // B-FROTA-INTERLIGADA F3 — a fatura é por pátio; o cadastro do cartão é da empresa inteira.
  ...area({
    area: "faturas-do-cartao-da-frota", class: "SEPARA", owner: null,
    reach: ["financial_titles:read", "financial_payables:read", "financial_receivables:read"],
    evidence: "tests/b-frota-interligada-f3-db.test.ts",
  }, [
    "GET /fleet-cards/invoices",
    "GET /fleet-cards/invoices/titles",
  ]),
  ...area({
    area: "cartoes-da-frota", class: "DA_ORGANIZACAO", owner: null,
    reach: ["financial_titles:read", "financial_payables:read", "financial_receivables:read", "fuel_logs:read", "screen:fleet.fuel"],
    evidence: null,
  }, [
    "GET /fleet-cards",
    "GET /fleet-cards/options",
  ]),
  ...area({
    area: "financeiro", class: "FECHADA", owner: "B-SEG-FINANCEIRO-PATIO",
    reach: ANY_SIGNED_IN,
    evidence: null,
  }, [
    "GET /financial-accounts",
    "POST /financial-accounts",
    "GET /financial-accounts/:financialAccountId",
    "PATCH /financial-accounts/:financialAccountId",
    "PUT /financial-accounts/:financialAccountId/yards",
    "DELETE /financial-accounts/:financialAccountId",
    "GET /financial-accounts/:financialAccountId/balance",
    "GET /financial-accounts/:financialAccountId/statement",
    "POST /fleet-cards",
    "PATCH /fleet-cards/:fleetCardId",
    "GET /financial-titles/next-document",
    "GET /financial-entries",
    "POST /financial-entries",
    "GET /financial-entries/:financialEntryId",
    "PATCH /financial-entries/:financialEntryId",
    "DELETE /financial-entries/:financialEntryId",
    "PATCH /financial-entries/:financialEntryId/reconcile",
    "POST /financial-entries/:financialEntryId/reverse",
    "GET /financial-entries/aggregate",
    "GET /financial-entries/reconciliation-policy",
    "GET /financial-settlements",
    "GET /financial-summary",
    "GET /financial-periods",
    "GET /financial-periods/:period",
    "POST /financial-periods/:period/close",
    "POST /financial-periods/:period/reopen",
    "GET /financial-categories",
    "POST /financial-categories",
    "GET /financial-categories/:financialCategoryId",
    "PATCH /financial-categories/:financialCategoryId",
    "GET /financial-categories/origin-usage",
    "GET /financial-categories/suggestion",
    "GET /cost-centers",
    "POST /cost-centers",
    "GET /cost-centers/:costCenterId",
    "PATCH /cost-centers/:costCenterId",
    "GET /cost-centers/usage",
    "POST /financial-institutions",
    "PATCH /financial-institutions/:financialInstitutionId",
    "GET /group-panel/scope",
    "GET /group-panel/summary",
    "GET /reports/financial-titles",
    "GET /reports/financial-titles/export",
    "GET /reports/exports/:exportJobId",
  ]),
  ...area({
    area: "valores-da-os-e-da-frota", class: "FECHADA", owner: "B-SEG-FINANCEIRO-PATIO",
    reach: [
      "financial_titles:create", "financial_titles:read", "financial_titles:update",
      "work_order_financials:create", "work_order_financials:read", "work_order_financials:update",
    ],
    evidence: null,
  }, [
    "GET /work-orders/:workOrderId/financial-items",
    "POST /work-orders/:workOrderId/financial-items",
    "PATCH /work-orders/:workOrderId/financial-items/:itemId",
    "DELETE /work-orders/:workOrderId/financial-items/:itemId",
    "POST /work-orders/:workOrderId/invoice",
    "GET /fuel-logs/:id/payable",
    "POST /fuel-logs/:id/payable",
    "DELETE /fuel-logs/:id/payable",
    "GET /maintenance-orders/:id/payable",
    "POST /maintenance-orders/:id/payable",
    "DELETE /maintenance-orders/:id/payable",
    "GET /fines/:id/payable",
    "POST /fines/:id/payable",
    "DELETE /fines/:id/payable",
  ]),
  ...area({
    area: "valores-da-os-e-da-frota", class: "FECHADA", owner: "B-SEG-FINANCEIRO-PATIO",
    reach: ["financial_titles:create", "fuel_logs:read", "screen:fleet.fuel"], evidence: null,
  }, [
    "GET /fuel-logs/payable-review",
    "POST /fuel-logs/payable-review",
  ]),
  ...area({
    area: "valores-da-os-e-da-frota", class: "FECHADA", owner: "B-SEG-FINANCEIRO-PATIO",
    reach: ["financial_titles:create", "maintenance_orders:read", "screen:fleet.maintenance"], evidence: null,
  }, [
    "GET /maintenance-orders/payable-review",
    "POST /maintenance-orders/payable-review",
  ]),
  ...area({
    area: "valores-da-os-e-da-frota", class: "FECHADA", owner: "B-SEG-FINANCEIRO-PATIO",
    reach: ["financial_titles:create", "fines:read", "screen:fleet.fines"], evidence: null,
  }, [
    "GET /fines/payable-review",
    "POST /fines/payable-review",
  ]),
  ...area({
    area: "tarifas", class: "SEPARA", owner: null,
    reach: ["screen:billing_catalog", "tariffs:create", "tariffs:read", "tariffs:update"],
    evidence: "tests/b-seg-recorte-f02b-tariffs-db.test.ts",
  }, [
    "GET /tariffs",
    "POST /tariffs",
    "GET /tariffs/:tariffId",
    "PATCH /tariffs/:tariffId",
  ]),
  ...area({
    area: "politicas-de-comissao", class: "SEPARA", owner: null,
    reach: ["commissions:manage_policy"],
    evidence: "tests/b-cadsem-patio-organizacao-db.test.ts",
  }, [
    "POST /commissions/policies",
  ]),
  ...area({
    area: "comissoes-por-alcance", class: "SEPARA", owner: null,
    reach: ["commissions:manage_policy", "commissions:read"],
    evidence: "tests/n7-alvob4-comissao-leitura-db.test.ts",
  }, [
    "GET /commissions/basis-events",
    "GET /commissions/calculations",
    "GET /commissions/overview",
    "GET /commissions/payees",
    "GET /commissions/payees/:userId/overview",
    "GET /commissions/rates",
    "PUT /commissions/rates/payees/:userId",
    "GET /commissions/rates/payees/:userId/history",
    "GET /commissions/statements",
    "GET /commissions/statements/summary",
  ]),
  ...area({
    area: "liquidacao-de-comissoes-por-alcance", class: "SEPARA", owner: null,
    reach: ["commissions:settle"],
    evidence: "tests/b-seg-usuario-alvo-comissao-dinheiro-db.test.ts",
  }, [
    "POST /commissions/settlements",
  ]),
  ...area({
    area: "comissoes-e-extrato", class: "FECHADA", owner: "B-SEG-USUARIO-ALVO",
    reach: [
      "commissions:calculate", "commissions:read",
      "professional_statements:create", "professional_statements:read", "professional_statements:update",
      "screen:fleet.statement", "screen:fleet.statementDetail",
    ],
    evidence: null,
  }, [
    "POST /commissions/basis-events",
    "GET /commissions/policies",
    "POST /commissions/reconcile",
    "GET /professional-statements",
    "POST /professional-statements",
    "GET /professional-statements/:groupId",
    "PATCH /professional-statements/:groupId",
    "DELETE /professional-statements/:groupId",
  ]),
  ...area({
    area: "estoque-e-orcamentos", class: "FECHADA", owner: "B-SEG-ORCAMENTO-ESTOQUE-PATIO",
    reach: [
      "cycle_counts:create", "cycle_counts:read", "inventory_items:create", "inventory_items:read",
      "inventory_items:update", "stock_movements:create", "stock_movements:read",
    ],
    evidence: null,
  }, [
    "GET /inventory-items/:itemId/custody-summary",
    "POST /inventory-items/abc-recalculate",
    "GET /inventory-items/consumption-ranking",
    "POST /stock-movements/:movementId/reverse",
    "POST /cycle-counts",
    "POST /cycle-counts/:cycleCountId/cancel",
    "POST /cycle-counts/:cycleCountId/close",
    "PATCH /cycle-counts/:cycleCountId/entries/:entryId",
  ]),
  // O alcance considera o pátio do orçamento e o pátio efetivo da OS quando ela existe.
  ...area({
    area: "orcamento-por-patio", class: "SEPARA", owner: "B-SEG-ORCAMENTO-ESTOQUE-PATIO",
    reach: ["service_quotes:approve", "service_quotes:create", "service_quotes:read", "service_quotes:update"],
    evidence: "tests/b-seg-orcamento-estoque-patio-db.test.ts",
  }, [
    "GET /service-quotes",
    "POST /service-quotes",
    "GET /service-quotes/:serviceQuoteId",
    "GET /service-quotes/options/work-order-yard",
    "PATCH /service-quotes/:serviceQuoteId",
    "POST /service-quotes/:serviceQuoteId/approve",
    "POST /service-quotes/:serviceQuoteId/reject",
    "POST /service-quotes/:serviceQuoteId/share",
    "PATCH /service-quotes/:serviceQuoteId/status",
    "GET /service-quotes/:serviceQuoteId/items",
    "POST /service-quotes/:serviceQuoteId/items",
    "PATCH /service-quotes/:serviceQuoteId/items/:itemId",
    "DELETE /service-quotes/:serviceQuoteId/items/:itemId",
  ]),
  ...area({
    area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.manage", "users.read"],
    evidence: "tests/b-usuarios-por-patio-db.test.ts",
  }, [
    "GET /users",
    "GET /users/:userId",
    "PATCH /users/:userId",
    "GET /users/:userId/permission-grants",
    "GET /users/:userId/screen-access",
    "POST /users/:userId/permission-grants",
    "DELETE /users/:userId/permission-grants/:grantId",
  ]),
  // B-USUARIOS-POR-PATIO F2 — criar e dar acesso já separam por pátio: o alcance pedido é conferido pela própria rota
  // (`assertMayGrantCreationScopes` + a conferência da linha gravada no store), então a área deixa de ser FECHADA.
  ...area({
    area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.manage"],
    evidence: "tests/b-usuarios-criar-com-patio-db.test.ts",
  }, [
    "POST /users",
    "POST /users/access-grants",
  ]),
  // B-USUARIO-TROCA-EMAIL (conserto n5): pedir e cancelar a troca administrada de e-mail são irmãs da
  // administração de usuários — o gestor de um só pátio usa dentro do alcance dele (a rota confere alcance e
  // hierarquia e responde 404 fora dele); nenhum papel ganha poder novo (mesmo users.manage das irmãs).
  ...area({
    area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.manage"],
    evidence: "tests/b-usuarios-por-patio-db.test.ts",
  }, [
    "POST /users/:userId/email-change",
    "DELETE /users/:userId/email-change",
  ]),
  { method: "GET", pattern: "/users/personal-data-status", area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.read"], evidence: "tests/b-cad-pessoal-gestor-leitura-db.test.ts" },
  { method: "PATCH", pattern: "/users/:userId/personal-data", area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.manage"], evidence: "tests/b-cad-pessoal-gestor-auditoria-db.test.ts" },
  ...area({
    area: "usuarios", class: "SEPARA", owner: null,
    reach: ["users.read", "field_dispatch:create"],
    evidence: "tests/b-usuarios-criar-com-patio-db.test.ts",
  }, [
    "GET /users/options",
  ]),
  ...area({
    area: "senhas-sessoes-e-trilha", class: "SEPARA", owner: null,
    reach: ["audit.read", "sessions:read", "sessions:revoke", "users.manage"],
    evidence: "tests/b-usuarios-por-patio-db.test.ts",
  }, [
    "POST /auth/users/:userId/reset-password",
    "POST /auth/users/:userId/reset-second-factor",
    "GET /sessions",
    "GET /sessions/access-history",
    "POST /sessions/:id/revoke",
    "GET /audit-events",
  ]),
  ...area({
    area: "escrita-de-filial", class: "SEPARA", owner: null,
    reach: ["branches:create", "branches:update"],
    evidence: "tests/b-seg-filial-escrita-db.test.ts",
  }, [
    "POST /branches",
    "PATCH /branches/:branchId",
    "POST /branches/:branchId/logo",
    "DELETE /branches/:branchId/logo",
  ]),
  ...area({
    area: "importacao-do-antigo", class: "FECHADA", owner: "B-SEG-RECORTE-PATIO F13",
    reach: [
      "legacy_import:hold_resolve", "legacy_import:media_upload", "legacy_import:read",
      "legacy_import:run", "platform:legacy-import:run",
      "legacy_import:read_holds", "legacy_import:read_reconciliation", "legacy_import:write",
      "screen:tenant.legacyRollback",
    ],
    evidence: null,
  }, [
    "GET /legacy-import/issues",
    "POST /legacy-import/issues/:issueId/resolve",
    "POST /legacy-import/holds/:issueId/complete",
    "GET /legacy-import/user-reactivations",
    "GET /legacy-import/user-reactivations/:reconciliationId",
    "POST /legacy-import/user-reactivations/:reconciliationId/approve",
    "POST /legacy-import/user-reactivations/:reconciliationId/resend-invitation",
    "GET /legacy-import/user-reactivation-acceptance/:batchId",
    "POST /legacy-import/run",
    "GET /legacy-import/batches/:batchId/reconciliation",
    "POST /legacy-import/batches/:batchId/reconciliation/m10",
    "GET /legacy-import/batches/:batchId/rollback/:rollbackId",
    "GET /legacy-import/rollback/current",
    "POST /legacy-import/batches/:batchId/rollback/requests",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/approvals",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/authorize-legacy-reopen",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/confirm-legacy-reopen",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/finalize-before-open",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/freeze-after-open",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/capture-after-open",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/events/:eventId/confirm-reentry",
    "POST /legacy-import/batches/:batchId/rollback/:rollbackId/finalize-after-open",
    "POST /legacy-import/media-uploads",
    "GET /legacy-import/media-uploads/:uploadId",
    "POST /legacy-import/media-uploads/:uploadId/abort",
    "POST /legacy-import/media-uploads/:uploadId/complete",
    "POST /legacy-import/media-uploads/:uploadId/parts/:partNumber/presign",
  ]),
  ...area({
    area: "classificacao-fiscal", class: "FECHADA", owner: "B-SEG-RECORTE-PATIO F03",
    reach: ["fiscal_config:manage"],
    evidence: null,
  }, [
    "POST /fiscal/service-classifications",
  ]),
  // A conexão e a credencial são da empresa inteira; a transação também exige autoridade de organização.
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "FECHADA", owner: "B-PROV-F1",
    reach: ["provider_connections:manage", "provider_connections:read"],
    evidence: null,
  }, [
    "GET /provider-connections",
    "POST /provider-connections",
    "PUT /provider-connections/:connectionId/credentials",
  ]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "FECHADA", owner: "B-PROV-F3b2",
    reach: ["provider_connections:read"], evidence: null,
  }, ["GET /provider-change-confirmers"]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "FECHADA", owner: "B-PROV-F3b2",
    reach: ["provider_connections:manage"], evidence: null,
  }, [
    "POST /provider-change-confirmers",
    "POST /provider-change-confirmers/:confirmerId/revoke",
  ]),
  // As mudanças da conexão também exigem autoridade sobre a organização inteira.
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "FECHADA", owner: "B-PROV-F2",
    reach: ["provider_connections:manage"],
    evidence: null,
  }, [
    "POST /provider-connections/:connectionId/webhook-key",
    "POST /provider-connections/:connectionId/activate",
    "POST /provider-connections/:connectionId/default",
    "POST /provider-connections/:connectionId/retire",
  ]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "SEPARA", owner: null,
    reach: ["provider_connections:read", "provider_connections:manage"],
    evidence: "tests/b-prov-f3-assignments-db.test.ts",
  }, ["GET /provider-assignments"]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "SEPARA", owner: null,
    reach: ["provider_connections:manage"], evidence: "tests/b-prov-f3-assignments-db.test.ts",
  }, [
    "POST /provider-assignments",
    "POST /provider-assignments/end",
  ]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "SEPARA", owner: null,
    reach: ["provider_connections:read", "provider_connections:manage"],
    evidence: "tests/b-prov-f3b-change-requests-db.test.ts",
  }, ["GET /provider-change-requests"]),
  ...area({
    area: "provedores-de-pagamento-e-nota", class: "SEPARA", owner: null,
    reach: ["provider_connections:manage"], evidence: "tests/b-prov-f3b-change-requests-db.test.ts",
  }, [
    "POST /provider-change-requests",
    "POST /provider-change-requests/:requestId/cancel",
    "POST /provider-change-requests/:requestId/confirm",
  ]),
  ...area({
    area: "criar-e-anular-apresentacao", class: "SEPARA", owner: null,
    reach: ["impound:transition", "presentation:read", "presentation:void", "release:process"],
    evidence: "tests/b-deploy-trava-area-db.test.ts",
  }, [
    "POST /impound-processes/:processId/presentations",
    "POST /impound-processes/:processId/presentations/:presentationId/void",
  ]),
  ...area({
    area: "gravar-reboque-e-guincheiro", class: "FECHADA", owner: "B-SEG-RECORTE-PATIO F10a/F10b",
    reach: ["provider_vehicles:create", "tow_drivers:create", "tow_drivers:update"],
    evidence: null,
  }, [
    "POST /provider-vehicles",
    "POST /tow-drivers",
    "PATCH /tow-drivers/:driverId",
    "POST /tow-drivers/from-user",
  ]),

  // ---- DA_ORGANIZACAO: o dado é da empresa ou da própria pessoa; não há pátio nele ----
  ...area({
    area: "clientes-e-pessoas", class: "DA_ORGANIZACAO", owner: null,
    reach: [
      "customers:create", "customers:read", "customers:update", "impound:read", "parties:bank_account_manage",
      "parties:create", "parties:external_lookup", "parties:merge", "parties:read", "parties:read_personal",
      "parties:screen_authorized_transporters", "parties:update", "parties:update_address",
    ],
    evidence: null,
  }, [
    "GET /customers",
    "POST /customers",
    "GET /customers/:customerId",
    "PATCH /customers/:customerId",
    "GET /parties",
    "POST /parties",
    "GET /parties/:partyId",
    "PATCH /parties/:partyId",
    "PATCH /parties/:partyId/address",
    "GET /parties/:partyId/personal-data",
    "GET /parties/:partyId/bank-accounts",
    "POST /parties/:partyId/bank-accounts",
    "POST /parties/bank-accounts/:accountId/confirm",
    "GET /parties/bank-accounts/:accountId/events",
    "POST /parties/:partyId/unmerge",
    "GET /parties/merges",
    "POST /parties/merges",
    "GET /parties/duplicates",
    "POST /parties/similar",
    "GET /parties/registry",
    "GET /parties/registry/preferences",
    "PUT /parties/registry/preferences",
    "POST /parties/registry/search",
    "GET /parties/process-filters/preferences",
    "PUT /parties/process-filters/preferences",
    "GET /parties/authorized-transporters",
    "POST /parties/authorized-transporters",
    "GET /parties/external-lookups/me",
  ]),
  ...area({
    area: "cadastros-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: ANY_SIGNED_IN,
    evidence: null,
  }, [
    "GET /branches",
    "GET /branches/:branchId",
    "GET /branches/:branchId/logo",
    "GET /branches/logo-by-yard/:yardId",
    "GET /vehicle-types",
    "POST /vehicle-types",
    "GET /vehicle-types/:vehicleTypeId",
    "PATCH /vehicle-types/:vehicleTypeId",
    "GET /document-types",
    "POST /document-types",
    "GET /document-types/:documentTypeId",
    "PATCH /document-types/:documentTypeId",
    "GET /service-catalog",
    "POST /service-catalog",
    "GET /service-catalog/:serviceId",
    "PATCH /service-catalog/:serviceId",
    "GET /tags",
    "POST /tags",
    "GET /tags/:tagId",
    "PATCH /tags/:tagId",
    "GET /holidays",
    "POST /holidays",
    "GET /holidays/:holidayId",
    "PATCH /holidays/:holidayId",
    "GET /pois",
    "POST /pois",
    "GET /pois/:poiId",
    "PATCH /pois/:poiId",
    "GET /geographic-codes",
    "POST /geographic-codes",
    "GET /geographic-codes/:codeId",
    "PATCH /geographic-codes/:codeId",
    "GET /financial-institutions",
    "GET /financial-institutions/:financialInstitutionId",
    "GET /expense-categories",
    "GET /expense-policies",
    "POST /expense-policies",
    "PATCH /expense-policies/:policyId",
    "GET /faq",
    "POST /faq",
    "GET /faq/:faqId",
    "PATCH /faq/:faqId",
    "GET /reference-documents",
    "GET /reference-documents/:documentId",
    "GET /roles",
    "GET /roles/:role",
    "GET /tenants",
    "GET /tenants/:tenantId",
    "GET /tenant-settings",
    "GET /tenant-settings/:key",
    "PUT /tenant-settings/:key",
    "GET /billing/subscription",
    "GET /billing/subscription/additional-services",
    "POST /billing/subscription/additional-service-requests",
    "GET /reports/scopes",
    "GET /tenant/checklist-components",
    "GET /tenant/checklists",
    "POST /tenant/checklists",
    "GET /tenant/checklists/:checklistId",
    "PATCH /tenant/checklists/:checklistId",
    "DELETE /tenant/checklists/:checklistId",
    "POST /tenant/checklists/:checklistId/publish",
    "GET /tenant/checklists/templates",
  ]),
  ...area({
    area: "cadastros-do-patio-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: ["authority_units:read", "screen:patios.authorityUnitYards", "screen:registry.authorityUnits"], evidence: null,
  }, [
    "GET /authority-units",
    "GET /authority-units/:unitId",
  ]),
  ...area({
    area: "cadastros-do-patio-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: ["authority_units:create", "screen:patios.authorityUnitYards", "screen:registry.authorityUnits"], evidence: null,
  }, [
    "POST /authority-units",
  ]),
  ...area({
    area: "cadastros-do-patio-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: [
      "authority_credentials:manage", "authority_units:create", "authority_units:read",
      "authority_units:update", "impound:read", "impound:update", "jurisdiction:create", "jurisdiction:read",
      "jurisdiction:update", "platform:vehicle-identity-unmerge:manage", "vehicle_identity:merge",
    ],
    evidence: null,
  }, [
    "GET /jurisdiction-defaults",
    "GET /jurisdiction-profiles",
    "POST /jurisdiction-profiles",
    "GET /jurisdiction-profiles/:profileId",
    "PATCH /jurisdiction-profiles/:profileId",
    "PATCH /authority-units/:unitId",
    "GET /external-consultation-credentials",
    "GET /letter-cadastros/auctioneers/:id/portal-access",
    "POST /letter-cadastros/auctioneers/:id/portal-access",
    "POST /letter-cadastros/auctioneers/:id/portal-access/revoke",
    "POST /external-consultation-credentials",
    "POST /external-consultation-credentials/:credentialId/revoke",
    "GET /authority-credentials",
    "POST /authority-credentials",
    "POST /authority-credentials/:credentialId/access-link",
    "POST /authority-credentials/:credentialId/photo-upload",
    "POST /authority-credentials/:credentialId/reactivate",
    "POST /authority-credentials/:credentialId/revoke",
    "POST /authority-credentials/:credentialId/rotate-password",
    "POST /authority-credentials/:credentialId/suspend",
    "GET /letter-cadastros/auctioneers",
    "GET /letter-cadastros/auctioneers/branches",
    "POST /letter-cadastros/auctioneers",
    "PATCH /letter-cadastros/auctioneers/:id",
    "DELETE /letter-cadastros/auctioneers/:id",
    "PUT /letter-cadastros/auctioneers/assignments/by-edict",
    "GET /vehicle-identities",
    "POST /vehicle-identities",
    "GET /vehicle-identities/:identityId",
    "PATCH /vehicle-identities/:identityId",
    "POST /vehicle-identities/:identityId/unmerge-admin",
    "POST /vehicle-identities/:targetId/merge",
  ]),
  ...area({
    area: "cadastros-do-patio-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: ["authority_units:read", "screen:patios.authorityUnitYards", "screen:registry.authorityUnits"], evidence: null,
  }, [
    "GET /authority-units/:unitId/yards",
  ]),
  ...area({
    area: "cadastros-do-patio-da-organizacao", class: "DA_ORGANIZACAO", owner: null,
    reach: ["authority_units:update", "screen:patios.authorityUnitYards", "screen:registry.authorityUnits"], evidence: null,
  }, [
    "PUT /authority-units/:unitId/yards",
  ]),
  ...area({
    area: "signatarios-por-filial", class: "SEPARA", owner: null,
    reach: ["authority_credentials:manage"], evidence: "tests/b-seg-anexo-posse-db.test.ts",
  }, [
    "GET /letter-cadastros/signatories",
    "POST /letter-cadastros/signatories",
    "PATCH /letter-cadastros/signatories/:id",
    "DELETE /letter-cadastros/signatories/:id",
  ]),
  ...area({
    area: "selos-da-autoridade-por-filial", class: "SEPARA", owner: null,
    reach: ["impound:read"], evidence: "tests/b-seg-anexo-posse-db.test.ts",
  }, ["GET /letter-cadastros/authority-seals"]),
  ...area({
    area: "selos-da-autoridade-por-filial", class: "SEPARA", owner: null,
    reach: ["impound:update"], evidence: "tests/b-seg-anexo-posse-db.test.ts",
  }, [
    "POST /letter-cadastros/authority-seals",
    "PATCH /letter-cadastros/authority-seals/:id",
    "DELETE /letter-cadastros/authority-seals/:id",
  ]),
  ...area({
    area: "proprios-avisos", class: "DA_ORGANIZACAO", owner: null,
    reach: ["notifications:create", "notifications:read", "notifications:update"],
    evidence: null,
  }, [
    "GET /notifications",
    "GET /notifications/unread-count",
    "POST /notifications/read-all",
    "POST /notifications/:notificationId/read",
    "POST /notifications/:notificationId/archive",
    "GET /notifications/scheduled",
    "POST /notifications/scheduled",
    "GET /notifications/scheduled/:scheduledNotificationId",
    "DELETE /notifications/scheduled/:scheduledNotificationId",
    "GET /notifications/scheduled/central",
    "DELETE /notifications/scheduled/central/:scheduledNotificationId",
  ]),
  ...area({
    area: "proprias-comissoes", class: "DA_ORGANIZACAO", owner: null,
    reach: ["commissions:read_own"],
    evidence: null,
  }, [
    "GET /commissions/calculations/mine",
    "GET /commissions/mine/overview",
    "GET /commissions/rates/mine",
    "GET /commissions/statements/my-summary",
  ]),
  // A escolha de viatura usa a mesma listagem do cadastro; abre por qualquer leitura da Frota que escolhe viatura.
  ...area({
    area: "viaturas-por-patio-de-base", class: "SEPARA", owner: null,
    reach: [
      "vehicles:read", "fuel_logs:read", "maintenance_orders:read", "purchase_orders:read", "purchase_quotes:read",
      "fines:read", "insurance_policies:read", "damages:read",
    ],
    evidence: "tests/b-cad-vehicle-base-yard-db.test.ts",
  }, [
    "GET /vehicles/options",
  ]),
  ...area({
    area: "viaturas-por-patio-de-base", class: "SEPARA", owner: null,
    reach: ["screen:registry.vehicles", "vehicles:create", "vehicles:read", "vehicles:update"],
    evidence: "tests/b-cad-vehicle-base-yard-db.test.ts",
  }, [
    "GET /vehicles",
    "POST /vehicles",
    "GET /vehicles/:vehicleId",
    "PATCH /vehicles/:vehicleId",
  ]),
  ...area({
    area: "oficina-por-patio", class: "SEPARA", owner: null,
    reach: ["maintenance_orders:update", "maintenance_orders:workshop", "screen:fleet.maintenance"],
    evidence: "tests/b-frota-compras-db.test.ts",
  }, [
    "POST /maintenance-orders/:maintenanceOrderId/workshop",
  ]),
  ...area({
    area: "manutencao-por-patio", class: "SEPARA", owner: null,
    reach: ["maintenance_orders:create", "maintenance_orders:read", "maintenance_orders:update", "screen:fleet.maintenance"],
    evidence: "tests/b-cad-vehicle-base-yard-db.test.ts",
  }, [
    "GET /maintenance-orders",
    "POST /maintenance-orders",
    "GET /maintenance-orders/odometer-suggestion",
    "GET /maintenance-orders/:maintenanceOrderId",
    "PATCH /maintenance-orders/:maintenanceOrderId",
    "GET /maintenance-orders/:maintenanceOrderId/items",
    "POST /maintenance-orders/:maintenanceOrderId/items",
    "PATCH /maintenance-orders/:maintenanceOrderId/items/:itemId",
    "DELETE /maintenance-orders/:maintenanceOrderId/items/:itemId",
  ]),
  ...area({
    area: "multas-por-patio", class: "SEPARA", owner: null,
    reach: ["fines:create", "fines:read", "fines:update", "screen:fleet.fines"],
    evidence: "tests/b-cad-vehicle-base-yard-db.test.ts",
  }, [
    "GET /fines",
    "POST /fines",
    "GET /fines/:fineId",
    "PATCH /fines/:fineId",
  ]),
  ...area({
    area: "avarias-por-patio", class: "SEPARA", owner: null,
    reach: ["damages:approve_discount", "damages:create", "damages:read", "damages:update", "screen:fleet.damages"],
    evidence: "tests/b-cad-vehicle-base-yard-db.test.ts",
  }, [
    "GET /damages",
    "POST /damages",
    "GET /damages/:damageId",
    "PATCH /damages/:damageId",
    "GET /damages/:damageId/attachments",
    "POST /damages/:damageId/attachments",
    "DELETE /damages/:damageId/attachments/:attachmentId",
    "GET /damages/:damageId/attachments/:attachmentId/download",
    "POST /damages/:damageId/discount-decision",
  ]),
  ...area({
    area: "consumo-da-frota-por-patio", class: "SEPARA", owner: null,
    reach: ["fuel_logs:read", "screen:fleet.fuel"],
    evidence: "tests/b-frota-interligada-f1-db.test.ts",
  }, [
    "GET /fuel-logs/fleet-consumption",
  ]),
  ...area({
    area: "abastecimentos-por-patio", class: "SEPARA", owner: null,
    reach: ["fuel_logs:read", "fuel_logs:update", "screen:fleet.fuel"],
    evidence: "tests/b-frota-interligada-f3-db.test.ts",
  }, [
    "GET /fuel-logs",
    "GET /fuel-logs/summary",
    "GET /fuel-logs/:fuelLogId",
    "PATCH /fuel-logs/:fuelLogId",
  ]),
  ...area({
    area: "frota", class: "DA_ORGANIZACAO", owner: null,
    reach: [
      "fuel_logs:create", "insurance_policies:create", "insurance_policies:read", "insurance_policies:update",
      "notifications:update", "screen:fleet.fuel", "screen:fleet.insurance",
    ],
    evidence: null,
  }, [
    "POST /fuel-logs",
    "POST /notifications/fleet-alerts/run",
  ]),
  ...area({
    area: "telemetria", class: "DA_ORGANIZACAO", owner: null,
    reach: ANY_SIGNED_IN,
    evidence: null,
  }, [
    "GET /telemetry/access",
    "GET /telemetry/devices",
    "GET /telemetry/refusals",
    "POST /mobile/telemetry",
    "POST /mobile/field-locations",
  ]),
  ...area({
    area: "rastreamento-por-alcance", class: "SEPARA", owner: null,
    reach: ["telemetry:read", "screen:telemetry.rastreamento"],
    evidence: "tests/d01-frotarast-db.test.ts",
  }, [
    "GET /telemetry/track",
    "GET /telemetry/vehicle-track",
    "GET /telemetry/vehicle-options",
  ]),
  ...area({
    area: "quilometragem-por-alcance", class: "SEPARA", owner: null,
    reach: ["telemetry:read", "screen:telemetry.quilometragem"],
    evidence: "tests/d01-frotarast-db.test.ts",
  }, [
    "GET /telemetry/km",
  ]),

  // ---- SEPARA (B-SEG-OS-PATIO): ler e mexer na OS e no despacho, e os números delas ----
  ...area({
    area: "ordens-de-servico", class: "SEPARA", owner: null,
    reach: ["work_orders:read"],
    evidence: "tests/b-seg-os-patio-db.test.ts",
  }, [
    "GET /work-orders",
    "GET /work-orders/:workOrderId",
    "GET /work-orders/:workOrderId/fleet-cost",
    "GET /work-orders/:workOrderId/timeline",
    "GET /work-orders/:workOrderId/audit-logs",
    "GET /work-orders/:workOrderId/route",
    "GET /work-orders/:workOrderId/map-start-points",
    "GET /work-orders/:workOrderId/attachments",
    "GET /work-orders/:workOrderId/attachments/:attachmentId/download",
    "GET /work-orders/:workOrderId/evidences",
    "GET /work-orders/:workOrderId/evidences/:evidenceId/download",
    "GET /work-orders/:workOrderId/comments",
  ]),
  ...area({
    area: "despacho-e-mapa", class: "SEPARA", owner: null,
    reach: ["field_dispatch:read", "field_location:read"],
    evidence: "tests/b-seg-os-patio-db.test.ts",
  }, [
    "GET /operations/dispatches",
    "GET /operations/dispatches/:dispatchId",
    "GET /operations/dispatches/:dispatchId/timeline",
    "GET /operations/field-events/stream",
  ]),
  ...area({
    area: "despacho-e-mapa", class: "SEPARA", owner: null,
    reach: ["field_dispatch:create", "work_orders:read"],
    evidence: "tests/b-seg-os-patio-numeros-db.test.ts",
  }, [
    "GET /operations/technician-performance",
    "GET /operations/work-orders-timeseries",
  ]),
  ...area({
    area: "ordens-de-servico", class: "SEPARA", owner: null,
    reach: [
      "field_dispatch:create", "work_orders:assign", "work_orders:cancel", "work_orders:comment", "work_orders:create",
      "work_orders:mileage_correct", "work_orders:status", "work_orders:update",
    ],
    evidence: "tests/b-seg-os-patio-escrita-db.test.ts",
  }, [
    "PATCH /work-orders/:workOrderId",
    "POST /work-orders/:workOrderId/assign",
    "POST /work-orders/:workOrderId/cancel",
    "POST /work-orders/:workOrderId/duplicate",
    "PATCH /work-orders/:workOrderId/status",
    "PATCH /work-orders/:workOrderId/mileage",
    "PATCH /work-orders/:workOrderId/checklists",
    "POST /work-orders/:workOrderId/geocode",
    "POST /work-orders/:workOrderId/geocode-destination",
    "POST /work-orders/:workOrderId/attachments",
    "DELETE /work-orders/:workOrderId/attachments/:attachmentId",
    "POST /work-orders/:workOrderId/comments",
    "PATCH /work-orders/:workOrderId/comments/:commentId",
    "DELETE /work-orders/:workOrderId/comments/:commentId",
    "POST /work-orders/:workOrderId/comments/:commentId/tags/:tagId",
    "DELETE /work-orders/:workOrderId/comments/:commentId/tags/:tagId",
  ]),
  ...area({
    area: "despacho-e-mapa", class: "SEPARA", owner: null,
    reach: [
      "field_dispatch:cancel", "field_dispatch:create", "field_dispatch:reassign", "field_dispatch:update",
    ],
    evidence: "tests/b-seg-os-patio-escrita-db.test.ts",
  }, [
    "POST /operations/dispatches",
    "PATCH /operations/dispatches/:dispatchId/reassign",
    "PATCH /operations/dispatches/:dispatchId/status",
  ]),
  ...area({
    area: "vistorias", class: "SEPARA", owner: null,
    reach: ["checklist_runs:read"],
    evidence: "tests/b-seg-os-patio-vistoria-db.test.ts",
  }, [
    "GET /mobile/checklist-runs",
  ]),
  // Painel de vistorias: contadores, gráfico, lista e a linha aberta recortam os pátios da pessoa na mesma consulta.
  ...area({
    area: "painel-de-vistorias", class: "SEPARA", owner: null,
    reach: ["checklist_runs:read"],
    evidence: "tests/checklist-overview-db.test.ts",
  }, [
    "GET /checklist-runs/overview",
    "GET /checklist-runs/:runId/overview",
    "GET /checklist-runs/:runId/print",
  ]),
  // As OS do painel e as aprovações com OS. As contagens de cadastro e a aprovação sem OS são da organização.
  ...area({
    area: "painel-e-aprovacoes", class: "SEPARA", owner: null,
    reach: ["dashboard:read", "work_orders:approve", "work_orders:read"],
    evidence: "tests/b-seg-os-patio-numeros-db.test.ts",
  }, [
    "GET /dashboard/summary",
    "GET /approvals/pending",
    "GET /approvals/:approvalId",
    "POST /approvals/:approvalId/approve",
    "POST /approvals/:approvalId/reject",
  ]),

  // ---- ABERTA: entra e PODE ver a mais; trancar pararia o pátio. A conferência dos acessos cobra cada uma até separar ----
  ...area({
    area: "ordens-de-servico", class: "ABERTA", owner: "B-SEG-OS-PATIO",
    reach: [
      "field_dispatch:create", "field_location:send", "work_orders:assign", "work_orders:cancel",
      "work_orders:comment", "work_orders:create", "work_orders:mileage_correct", "work_orders:read",
      "work_orders:status", "work_orders:update",
    ],
    evidence: null,
  }, [
    "POST /work-orders",
    "POST /mobile/sync/work-order-actions",
    "POST /mobile/sync/evidence-actions",
    "POST /mobile/evidence-uploads",
  ]),
  ...area({
    area: "despacho-e-mapa", class: "ABERTA", owner: "B-SEG-OS-PATIO",
    reach: [
      "field_dispatch:cancel", "field_dispatch:create", "field_dispatch:read", "field_dispatch:reassign",
      "field_dispatch:update", "field_location:history", "field_location:read", "screen:telemetry.rastreamento", "work_orders:read", "work_orders:create", "work_orders:assign",
    ],
    evidence: null,
  }, [
    "GET /operations/field-events/health",
    "POST /operations/map/routes",
    "GET /field-locations/history",
    "GET /field-locations/latest",
    "GET /operations/vehicle-positions",
    "GET /operations/vehicle-assignments",
    "PUT /operations/vehicle-assignments/:vehicleId",
    "DELETE /operations/vehicle-assignments/:vehicleId",
    "GET /operations/vehicle-assignments/:vehicleId/history",
    "PATCH /operations/dispatches/:dispatchId/vehicle",
    "POST /mobile/sync/dispatch-actions",
  ]),
  ...area({
    area: "vistorias", class: "ABERTA", owner: "B-SEG-RECORTE-PATIO F12",
    reach: [
      "checklist_runs:acknowledge", "checklist_runs:complete", "checklist_runs:create", "checklist_runs:execute_collection_exception",
      "checklist_runs:read",
      "checklist_runs:reopen", "checklist_runs:update", "impound:yard_checklist_create",
      "impound:yard_exit_checklist_execute",
    ],
    evidence: null,
  }, [
    "POST /mobile/checklist-runs",
    "PATCH /mobile/checklist-runs/:runId",
    "POST /mobile/checklist-runs/:runId/acknowledgement",
    "POST /mobile/checklist-runs/:runId/attachments",
    "GET /mobile/checklist-runs/:runId/attachments/:attachmentId/download",
    "GET /mobile/checklist-runs/:runId/comparison",
    "POST /mobile/checklist-runs/:runId/complete",
    "POST /mobile/checklist-runs/:runId/divergence",
    "POST /mobile/checklist-runs/:runId/markers",
    "POST /mobile/checklist-runs/:runId/reopen",
    "GET /mobile/checklists/available",
    "GET /mobile/checklists/:checklistId/render",
    "POST /mobile/sync/checklist-actions",
  ]),
  // D-DONO-3012-APP-EVIDENCIA-CIENCIA-ESTOQUE-IMPRESSO: só a assinatura da ciência; a execução mantém seu escopo.
  { method: "POST", pattern: "/mobile/checklist-runs/:runId/acknowledgement-signature", area: "vistorias", class: "SEPARA", owner: null,
    reach: ["checklist_runs:acknowledge", "checklist_runs:execute_collection_exception", "impound:yard_exit_checklist_execute"],
    reachAlternatives: [["checklist_runs:acknowledge"], ["checklist_runs:execute_collection_exception"], ["impound:yard_exit_checklist_execute"]],
    evidence: "tests/app-acknowledgement-signature-db.test.ts" },
  // A justificativa usa a guarda de escrita da execução, que confere a custódia ou a OS vinculada.
  { method: "POST", pattern: "/mobile/checklist-runs/:runId/collection-justification", area: "vistorias", class: "SEPARA", owner: null,
    reach: ["checklist_runs:update", "checklist_runs:execute_collection_exception"],
    // A guarda HTTP aceita update; o serviço exige a chave de exceção para gravar.
    reachAlternatives: [["checklist_runs:execute_collection_exception"]], evidence: "tests/o6r07c-b-scope-db.test.ts" },
  attachmentArea("GET", "/attachments"),
  attachmentArea("POST", "/attachments"),
  attachmentArea("DELETE", "/attachments/:attachmentId"),
  attachmentArea("GET", "/attachments/:attachmentId/download"),
  ...area({
    area: "reboques-e-guincheiros", class: "ABERTA", owner: "B-SEG-RECORTE-PATIO F10a/F10b",
    reach: ["provider_vehicles:read", "tow_drivers:read"],
    evidence: null,
  }, [
    "GET /provider-vehicles",
    "GET /provider-vehicles/:vehicleId",
    "GET /tow-drivers",
    "GET /tow-drivers/:driverId",
  ]),
  ...area({
    area: "validade-do-reboque-na-saida", class: "ABERTA", owner: "B-SEG-RECORTE-PATIO F10a",
    reach: ["provider_vehicles:update"],
    evidence: null,
  }, [
    "PATCH /provider-vehicles/:vehicleId",
  ]),
  ...area({
    area: "despesas-de-outra-pessoa", class: "ABERTA", owner: "B-SEG-USUARIO-ALVO (B)",
    reach: [
      "expense_receipt:attach", "expense_report:create", "expense_report:read", "expense_report:read_own",
      "expense_report:submit", "expense_report:update", "expense_sync:write",
    ],
    evidence: null,
  }, [
    "GET /expense-reports",
    "POST /expense-reports",
    "GET /expense-reports/:reportId",
    "PATCH /expense-reports/:reportId",
    "POST /expense-reports/:reportId/items",
    "GET /expense-reports/:reportId/items/:itemId/receipt",
    "POST /expense-reports/:reportId/items/:itemId/receipt",
    "GET /expense-reports/:reportId/items/:itemId/receipt/file",
    "POST /expense-reports/:reportId/submit",
    "POST /mobile/sync/expense-actions",
  ]),
  ...area({
    area: "aprovacao-de-despesas", class: "SEPARA", owner: null,
    reach: ["expense_report:approve_manager", "expense_report:read"], evidence: "tests/b-frota-interligada-f1-db.test.ts",
  }, [
    "POST /expense-reports/:reportId/manager-approval",
  ]),
  ...area({
    area: "avaliacao-financeira-de-despesas", class: "SEPARA", owner: null,
    reach: ["expense_report:approve_finance", "expense_report:read", "expense_report:reject", "expense_report:return"], evidence: "tests/b-frota-interligada-f1-db.test.ts",
  }, [
    "POST /expense-reports/:reportId/finance-approval",
    "POST /expense-reports/:reportId/rejection",
    "POST /expense-reports/:reportId/return",
  ]),
  // Quem liquida a remuneração recebe só a lista de escolha (nome e situação).
  ...area({
    area: "outras-pessoas", class: "ABERTA", owner: "B-SEG-USUARIO-ALVO (B)",
    reach: ["commissions:settle", "operator_profiles:read"],
    evidence: null,
  }, [
    "GET /operator-profiles",
  ]),
  ...area({
    area: "outras-pessoas", class: "ABERTA", owner: "B-SEG-USUARIO-ALVO (B)",
    reach: [
      "late_entry:grant", "operator_profiles:create", "operator_profiles:read", "operator_profiles:update",
      "tenant_settings:update",
    ],
    evidence: null,
  }, [
    "POST /operator-profiles",
    "GET /operator-profiles/:profileId",
    "PATCH /operator-profiles/:profileId",
    "POST /impound-late-entry-grants",
    "GET /parties/external-lookups/limits",
    "PUT /parties/external-lookups/limits/:userId",
  ]),
  ...area({
    area: "pessoa-juridica-do-patio", class: "ABERTA", owner: "B-SEG-RECORTE-PATIO",
    reach: ["organization_legal:manage"],
    evidence: null,
  }, [
    "GET /parties/legal-entities/organization",
    "PUT /parties/legal-entities/organization/:partyId",
    "GET /parties/legal-entities/branches/:targetId",
    "PUT /parties/legal-entities/branches/:targetId/:partyId",
    "GET /parties/legal-entities/yards/:targetId",
    "PUT /parties/legal-entities/yards/:targetId/:partyId",
  ]),
  // Decisão do dono (D-DONO-2212-RODADA-12, item 4): quem é de um pátio vê a QUANTIDADE, que é da empresa inteira (o estoque
  // não separa por pátio), sem custo nem preço. O serviço recusa preço no cadastro e todo movimento que não seja a entrada
  // de compra. Ranking por valor, custódia, estorno, curva ABC e as gravações da contagem seguem trancados, acima.
  ...area({
    area: "estoque-quantidade", class: "ABERTA", owner: "B-SEG-ORCAMENTO-ESTOQUE-PATIO",
    reach: [
      "cycle_counts:read", "inventory_items:create", "inventory_items:read", "inventory_items:update",
      "stock_movements:create", "stock_movements:read",
    ],
    evidence: "tests/b-seg-orcamento-estoque-patio-db.test.ts",
  }, [
    "GET /inventory-items",
    "POST /inventory-items",
    "GET /inventory-items/:itemId",
    "PATCH /inventory-items/:itemId",
    "GET /stock-movements",
    "POST /stock-movements",
    "GET /stock-movements/:movementId",
    "GET /cycle-counts",
    "GET /cycle-counts/:cycleCountId",
  ]),
  ...area({
    area: "material-do-tecnico", class: "ABERTA", owner: "B-SEG-ORCAMENTO-ESTOQUE-PATIO",
    reach: ["inventory.read", "work_orders:update"],
    evidence: null,
  }, [
    "GET /mobile/technician/stock",
    "POST /mobile/sync/inventory-actions",
  ]),
];

function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

type CompiledArea = { readonly line: YardArea; readonly parts: readonly string[]; readonly prefix: boolean };

const COMPILED: readonly CompiledArea[] = YARD_AREAS.map((line) => {
  const parts = segmentsOf(line.pattern);
  const prefix = parts.at(-1) === "**";
  return { line, parts: prefix ? parts.slice(0, -1) : parts, prefix };
});

function matches(candidate: CompiledArea, method: string, segments: readonly string[]): boolean {
  if (candidate.line.method !== "*" && candidate.line.method !== method) return false;
  if (candidate.prefix ? segments.length < candidate.parts.length : segments.length !== candidate.parts.length) return false;
  return candidate.parts.every((part, index) => part.startsWith(":") || part.toLowerCase() === segments[index]);
}

// O mais longo vence; no mesmo tamanho, o primeiro segmento em que um é literal e o outro é parâmetro decide.
function isMoreSpecific(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return left.length > right.length;
  for (const [index, part] of left.entries()) {
    const leftIsParam = part.startsWith(":");
    if (leftIsParam !== right[index]!.startsWith(":")) return !leftIsParam;
  }
  return false;
}

// `path` é o caminho completo (`/api/v1/...`) ou relativo a `/api/v1`. Maiúscula, barra final e barra repetida não mudam
// a classe; o texto não é decodificado, porque o roteador também não decodifica para casar. HEAD = GET.
export function classifyYardArea(method: string, path: string): YardArea {
  const upper = method.trim().toUpperCase();
  const verb = upper === "HEAD" ? "GET" : upper;
  const segments = segmentsOf(normalizeRoutePath(path));
  if (segments[0] === "api" && segments[1] === "v1") segments.splice(0, 2);

  let best: YardArea | undefined;
  let bestParts: readonly string[] = [];
  for (const candidate of COMPILED) {
    if (!matches(candidate, verb, segments)) continue;
    if (best && !isMoreSpecific(candidate.parts, bestParts)) continue;
    best = candidate.line;
    bestParts = candidate.parts;
  }
  return best ?? UNKNOWN_AREA_CLOSED;
}
